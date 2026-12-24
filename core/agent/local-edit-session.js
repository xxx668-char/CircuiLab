import fs from 'node:fs'
import path from 'node:path'
import {randomUUID} from 'node:crypto'
import {openHeadlessSession,invokeSession,closeSession,edaStatus} from '../eda/jlc-bridge.js'
import {withFreshFills} from '../eda/modular-edit.js'
import {safeCleanup,atomicWrite,redact,workspaceFile} from '../runtime/project-store.js'
import {applyComponentMove,applyCopper,applyScopedPatch,applyScopedReroute,sha256} from '../eda/modular-edit.js'
import {parseBoardText} from '../eda/board-loader.js'
import {diffBoards} from '../eda/revision-diff.js'
import {checkBoardInvariants,sumNetTrackLengthMm} from '../eda/invariants.js'
import {snapshot} from '../eda/revision-proof.js'
import {checkPcbArtifact} from './pcb-gate.js'
import {digestPlan} from './contracts.js'

const TOKEN_TTL_MS = 15 * 60 * 1000
const sessions = new Map()

function pruneSessions(now = Date.now()) {
  for (const [token, s] of sessions.entries()) {
    if (s.expiresAt <= now) sessions.delete(token)
  }
}

export class LocalEditError extends Error {
  constructor(code, message, status = 400, extra = {}) {
    super(message)
    this.code = code
    this.status = status
    Object.assign(this, extra)
  }
}

function powerNetsOf(board, affectedNets) {
  const regex = /^(GND|VCC|VDD|VBUS|VIN|3V3|3\.3V|5V|\+\d)/i
  const fromAffected = affectedNets.filter(n => regex.test(n))
  if (fromAffected.length) return fromAffected
  return [...new Set((board.tracks ?? []).map(t => t.net).filter(n => n && regex.test(n)))]
}

async function applyPlanSteps(source, plan, scope, signal) {
  const steps = Array.isArray(plan) ? plan : plan ? [plan] : []
  if (!steps.length) throw new LocalEditError('INVALID_PLAN', '请提供至少一条局部改板操作')
  let text = source.text
  let board = source.board
  let changed = 0
  const allowedMoveRefs = new Set()
  const affectedNets = new Set()
  const tempDir = null
  for (const step of steps) {
    signal?.throwIfAborted()
    const opts = {scope, signal, name: source.name, expectedHash: sha256(text)}
    let patch
    if (step.op === 'move_component' || (step.op === 'move' && step.ref)) {
      if (!step.ref) throw new LocalEditError('INVALID_PLAN', '移动操作缺少位号 ref')
      allowedMoveRefs.add(step.ref)
      for (const p of board.pads ?? []) if (p.ref === step.ref && p.net) affectedNets.add(p.net)
      patch = await applyComponentMove(text, {
        ref: step.ref,
        dxMm: Number(step.dxMm ?? 0),
        dyMm: Number(step.dyMm ?? 0),
        rotateDeg: Number(step.rotateDeg ?? 0)
      }, {...opts, follow: step.follow === true, workspaceDir: tempDir || undefined})
    } else if (step.op === 'set_width' && step.net) {
      affectedNets.add(step.net)
      patch = await applyScopedPatch(text, {net: step.net, widthMm: Number(step.widthMm ?? step.width_mm)}, opts)
    } else if (step.op === 'reroute_net' && step.net) {
      affectedNets.add(step.net)
      patch = await applyScopedReroute(text, {net: step.net, widthMm: step.widthMm ?? step.width_mm, layer: step.layer}, opts)
    } else if (step.op === 'copper' && step.copper) {
      if (step.copper.net) affectedNets.add(step.copper.net)
      patch = await applyCopper(text, step.copper, opts)
    } else {
      throw new LocalEditError('INVALID_PLAN', `不支持的局部改板操作：${step.op || 'unknown'}`)
    }
    text = patch.text
    changed += patch.changed ?? 0
    board = parseBoardText(text, source.name)
  }
  return {text, board, changed, allowedMoveRefs: [...allowedMoveRefs], affectedNets: [...affectedNets]}
}

function summarizeLockedBoundaries(board, scope, allowedMoveRefs) {
  const extCount = (board.pads ?? []).filter(p => /^[JHP]\d+/i.test(p.ref || '')).length
  return {
    outline: `${board.width} × ${board.height} mm（板框顶点锁定）`,
    layers: [...(board.layers ?? [])],
    fullNetlist: `${new Set((board.pads ?? []).map(p => `${p.ref}.${p.num}`)).size} 个焊盘网络映射锁定`,
    externalContacts: `${extCount} 个外部触点位置/编号/网络锁定`,
    outOfScope: scope?.refs?.length || scope?.nets?.length || scope?.bboxMm
      ? '作用域外器件坐标与铜箔锁定'
      : `除 [${allowedMoveRefs.join(', ') || '目标操作'}] 外其余器件坐标锁定`,
    rules: '禁止为通过检查擅自放宽间距、线宽、孔径或孔环规则'
  }
}

export async function previewLocalEdit({
  projectId,
  workspace,
  revision,
  source,
  plan,
  scope = {},
  externalRefs = null,
  rules = null,
  expectedImprovement = null,
  withEdaLock=fn=>fn(),
  signal
}) {
  pruneSessions()
  if (!source?.text || !source?.board) throw new LocalEditError('BOARD_REQUIRED', '缺少可编辑的原修订板图')
  const liveText = source.file && fs.existsSync(source.file) ? fs.readFileSync(source.file, 'utf8') : source.text
  const sourceSha256 = sha256(liveText)
  if (source.sha256 && sourceSha256 !== source.sha256) {
    throw new LocalEditError('SOURCE_CHANGED_REPREVIEW_REQUIRED', '源文件已变化，请重新读取原修订', 409)
  }

  const applied = await applyPlanSteps({...source, text: liveText}, plan, scope, signal)
  if(applied.board.pours?.length&&source.board.proof?.project&&/\.epcb2$/i.test(source.name)&&
      plan.some(p=>p.follow===true&&p.op==='move_component')&&edaStatus().available){
    applied.text=await withEdaLock(()=>refillPreview(workspace,source.board.proof.project,applied.text,signal),signal)
    applied.board=parseBoardText(applied.text,source.name)
  }
  const effectiveScope = scope?.refs?.length || scope?.nets?.length || scope?.bboxMm
    ? scope
    : {refs: applied.allowedMoveRefs}
  const invariants = checkBoardInvariants(source.board, applied.board, {
    scope: effectiveScope,
    externalRefs,
    rulesBefore: rules,
    rulesAfter: rules,
    allowedMoveRefs: applied.allowedMoveRefs
  })
  const diff = diffBoards(source.board, applied.board)
  for (const t of [...diff.addedTracks, ...diff.removedTracks, ...diff.changedTracks.map(c => c.to)]) {
    if (t.net) applied.affectedNets.push(t.net)
  }
  const affectedNets = [...new Set(applied.affectedNets)]
  const pwrNets = powerNetsOf(source.board, affectedNets)
  const powerBeforeMm = sumNetTrackLengthMm(source.board, pwrNets)
  const powerAfterMm = sumNetTrackLengthMm(applied.board, pwrNets)
  const candidateSha256 = sha256(applied.text)
  const scopeDigest = digestPlan(effectiveScope)
  const planDigest = digestPlan(plan)
  const previewId = 'prev-' + randomUUID().slice(0, 12)
  const approvalToken = 'tok-' + randomUUID()
  const expiresAt = Date.now() + TOKEN_TTL_MS

  const movedComponents = diff.movedComponents.map(m => ({
    ref: m.ref,
    from: m.from,
    to: m.to,
    dxMm: m.dxMm,
    dyMm: m.dyMm,
    dAngle: m.dAngle
  }))
  const improvement = expectedImprovement || {
    powerNets: pwrNets,
    powerLengthBeforeMm: powerBeforeMm,
    powerLengthAfterMm: powerAfterMm,
    powerLengthDeltaMm: Number((powerAfterMm - powerBeforeMm).toFixed(3)),
    viaCountBefore: (source.board.vias ?? []).length,
    viaCountAfter: (applied.board.vias ?? []).length
  }

  sessions.set(approvalToken, {
    previewId,
    approvalToken,
    projectId,
    workspace,
    revision,
    sourceFile: source.file,
    sourceName: source.name,
    sourceSha256,
    sourceBoard: source.board,
    scope: effectiveScope,
    scopeDigest,
    planDigest,
    externalRefs,
    rules,
    allowedMoveRefs: applied.allowedMoveRefs,
    candidateText: applied.text,
    candidateBoard: applied.board,
    candidateSha256,
    diff,
    invariants,
    improvement,
    expiresAt,
    consumed: false
  })

  return {
    previewId,
    approvalToken,
    projectId,
    revision,
    sourceSha256,
    candidateSha256,
    scopeDigest,
    planDigest,
    expiresAt: new Date(expiresAt).toISOString(),
    movedComponents,
    affectedNets,
    expectedImprovement: improvement,
    lockedBoundaries: summarizeLockedBoundaries(source.board, effectiveScope, applied.allowedMoveRefs),
    invariants,
    diff: diff.summary,
    changed: applied.changed
  }
}

export async function confirmLocalEdit({
  projectId,
  workspace,
  source,
  approvalToken,
  revision,
  revisionDir,
  rulesAfter = null,
  withEdaLock = fn => fn(),
  verifyNative,
  signal
}) {
  pruneSessions()
  const session = sessions.get(approvalToken)
  if (!session) {
    throw new LocalEditError('APPROVAL_TOKEN_INVALID', '预览确认凭证无效或已过期，请重新预览差异', 409)
  }
  if (session.consumed) {
    throw new LocalEditError('APPROVAL_TOKEN_CONSUMED', '该预览确认已使用，请重新预览差异', 409)
  }
  if (session.projectId !== projectId || (revision !== undefined && revision < session.revision)) {
    throw new LocalEditError('APPROVAL_SCOPE_MISMATCH', '工程或修订与预览不匹配，请重新预览差异', 409)
  }
  if(source?.board?.revision!==undefined&&source.board.revision!==session.revision){
    throw new LocalEditError('SOURCE_CHANGED_REPREVIEW_REQUIRED','原修订已更新，请重新预览差异',409)
  }

  // Re-verify live source file SHA-256 BEFORE consuming or writing anything.
  const liveBytes = source.file && fs.existsSync(source.file) ? fs.readFileSync(source.file) : Buffer.from(source.text, 'utf8')
  const liveSha = sha256(liveBytes)
  if (liveSha !== session.sourceSha256) {
    throw new LocalEditError('SOURCE_CHANGED_REPREVIEW_REQUIRED', '确认后源文件已变化，必须重新预览差异', 409, {
      expectedHash: session.sourceSha256,
      actualHash: liveSha
    })
  }

  // Atomically mark consumed so concurrent confirm clicks cannot create two revisions.
  session.consumed = true

  const ext = path.extname(session.sourceName || '.epcb2')
  const candidateName = 'revision' + ext
  const archiveAttempt = (reason, code, violations = [], verification = null) => {
    const attemptId = 'fail-' + Date.now() + '-' + randomUUID().slice(0, 6)
    const archiveDir = workspaceFile(workspace, 'revisions', 'rev-' + String(revision ?? session.revision + 1).padStart(3, '0'), 'failed-candidates', attemptId)
    fs.mkdirSync(archiveDir, {recursive: true})
    const candFile = path.join(archiveDir, candidateName)
    atomicWrite(candFile, session.candidateText)
    const report = redact({
      schema: 'circuilab.local-edit-failure.v1',
      code,
      reason,
      sourceRevision: session.revision,
      sourceSha256: session.sourceSha256,
      candidateSha256: session.candidateSha256,
      violations,
      verification: verification ?? {
        native: {status: 'failed', erc: 'not_run', drcCount: null, ratlineCount: null, edaVersion: 'unknown', checkedAt: new Date().toISOString()},
        manufacturing: {status: 'not_run', checkedAt: null},
        hardware: {status: 'not_run', checkedAt: null}
      },
      createdAt: new Date().toISOString()
    })
    atomicWrite(path.join(archiveDir, 'failure-report.json'), JSON.stringify(report, null, 2))
    return {accepted: false, code, reason, failedArchiveDir: archiveDir, candidateSha256: session.candidateSha256, violations, verification: report.verification}
  }

  const effectiveRulesAfter = rulesAfter ?? session.rules
  const invariants = checkBoardInvariants(session.sourceBoard, session.candidateBoard, {
    scope: session.scope,
    externalRefs: session.externalRefs,
    rulesBefore: session.rules,
    rulesAfter: effectiveRulesAfter,
    allowedMoveRefs: session.allowedMoveRefs
  })
  if (!invariants.ok) {
    return archiveAttempt('结构不变量校验未通过，已保留原版并单独留档失败候选', 'INVARIANT_VIOLATION', invariants.violations)
  }

  // Run format + geometry + native ERC/DRC/ratline gate on isolated candidate copy.
  const gate = await checkPcbArtifact({
    source: {
      name: session.sourceName,
      text: session.candidateText,
      sha256: session.candidateSha256,
      board: {...session.candidateBoard, proof: session.sourceBoard.proof, revision: session.revision}
    },
    workspace,
    revisionDir,
    scope: session.scope,
    design: null,
    signal,
    withEdaLock,
    verifyNative
  })

  const nativePass = gate.checks.every(c => c.status === 'passed')
  const nativeMeta = gate.native ?? {}
  if (!nativePass) {
    const verification = {
      native: {
        status: gate.checks.find(c => c.id === 'native')?.status === 'unavailable' ? 'not_run' : 'failed',
        erc: nativeMeta.erc ?? (nativeMeta.ercPassed === true ? 'passed' : 'not_run'),
        drcCount: nativeMeta.drcCount ?? null,
        ratlineCount: nativeMeta.ratlineCount ?? null,
        edaVersion: nativeMeta.edaVersion || 'unknown',
        checkedAt: new Date().toISOString()
      },
      manufacturing: {status: 'not_run', checkedAt: null},
      hardware: {status: 'not_run', checkedAt: null}
    }
    return archiveAttempt('候选未通过工程门禁，已保留原版并单独留档', 'GATE_CHECK_FAILED', gate.violations, verification)
  }

  // Final race check: source file must still be untouched before publishing formal revision.
  const postCheckBytes = source.file && fs.existsSync(source.file) ? fs.readFileSync(source.file) : Buffer.from(source.text, 'utf8')
  if (sha256(postCheckBytes) !== session.sourceSha256) {
    return archiveAttempt('写入前检测到原修订变化，拒绝发布候选', 'SOURCE_CHANGED_REPREVIEW_REQUIRED', [{code: 'SOURCE_CHANGED', target: 'SOURCE', detail: '源文件哈希不一致'}])
  }

  const outFile = workspaceFile(workspace, revisionDir, candidateName)
  atomicWrite(outFile, session.candidateText)
  const writtenSha = sha256(fs.readFileSync(outFile))
  const check = {
    passed: true,
    erc: nativeMeta.erc ?? (nativeMeta.ercPassed === true ? 'passed' : 'not_run'),
    ercErrorCount:nativeMeta.ercErrorCount,
    ercWarningCount:nativeMeta.ercWarningCount,
    drcCount: nativeMeta.drcCount ?? 0,
    ratlineCount: nativeMeta.ratlineCount ?? 0,
    pcbHash: writtenSha,
    edaVersion: nativeMeta.edaVersion || 'unknown',
    checkedAt: new Date().toISOString(),
    manufacturing: {status: 'not_run', checkedAt: null},
    hardware: {status: 'not_run', checkedAt: null}
  }
  const proof = snapshot(workspace, revisionDir, outFile, {
    parent: {revision: session.revision, proof: session.sourceBoard.proof},
    check
  })
  const revId = path.basename(revisionDir)
  const meta = {
    source: 'local-edit',
    summary: `局部改板 · ${session.diff.movedComponents.map(m => m.ref).join(', ') || '铜箔调整'} · 电源铜路 ${session.improvement.powerLengthBeforeMm}→${session.improvement.powerLengthAfterMm} mm`,
    fromRevision: session.revision,
    sha256: writtenSha,
    previewId: session.previewId,
    timestamp: new Date().toISOString()
  }
  atomicWrite(workspaceFile(workspace, revisionDir, 'revision.json'), JSON.stringify(redact(meta), null, 2))
  return {
    accepted: true,
    revision,
    revisionId: revId,
    candidateSha256: writtenSha,
    artifact: {file: outFile, sha256: writtenSha, before: session.sourceSha256},
    diff: session.diff,
    expectedImprovement: session.improvement,
    invariants,
    verification: proof.verification,
    proof
  }
}

export function clearPreviewSessions() {
  sessions.clear()
}


// Refill an independent preview before sealing the approval token. The final
// DRC still reopens a fresh copy and verifies these exact bytes.
async function refillPreview(workspace,project,text,signal){
  const parent=workspaceFile(workspace,project)
  const dir=fs.mkdtempSync(path.join(workspace,'refill-'))
  try{
    const copy=path.join(dir,'board')
    fs.cpSync(parent,copy,{recursive:true,filter:f=>!fs.lstatSync(f).isSymbolicLink()})
    const file=path.join(copy,'pcb','PCB1.epcb2')
    atomicWrite(file,text)
    const session=await openHeadlessSession(path.join(copy,'Circuit.eprj3'),{dataDir:dir,signal})
    try{
      if(!session.headless||session.pcbs?.length!==1)throw Error('需要后台单板工程')
      const ok=await invokeSession(session.sessionId,`
        const id=__CLI__.args.id
        const tab=await eda.dmt_EditorControl.openDocument(id)
        if(!tab||!await eda.dmt_EditorControl.waitForDocumentReady(tab,25000)||(await eda.dmt_SelectControl.getCurrentDocumentInfo())?.uuid!==id)throw Error('PCB 未就绪')
        const fills=await eda.pcb_PrimitivePour.rebuildAllCopperRegions()
        return Boolean(fills.length&&await eda.pcb_Document.save())
      `,{id:session.pcbs[0].uuid},{signal})
      if(!ok)throw Error('局部移动后重铺铜失败')
    }finally{await closeSession(session.sessionId)}
    return withFreshFills(text,fs.readFileSync(file,'utf8'))
  }finally{safeCleanup(dir)}
}
