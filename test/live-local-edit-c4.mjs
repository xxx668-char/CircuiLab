// Host-only live JLCEDA Pro test for P0 local-edit closed loop.
// Usage: node test/live-local-edit-c4.mjs [optional-path-to-.eprj3-dir]
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import {randomUUID} from 'node:crypto'
import {createWorkspace, safeCleanup} from '../core/runtime/project-store.js'
import {parseBoardText} from '../core/eda/board-loader.js'
import {sha256} from '../core/eda/modular-edit.js'
import {checkEdit, verifyProofBinding} from '../core/eda/revision-proof.js'
import {edaStatus} from '../core/eda/jlc-bridge.js'
import {clearPreviewSessions, confirmLocalEdit, previewLocalEdit} from '../core/agent/local-edit-session.js'

assert.ok(edaStatus().available, '需要本机嘉立创专业版 CLI')
const argDir = process.argv[2]
const fallbackBoardDir = path.resolve('tmp/dip40-final-native-vgX7yH/project/board')
const sourceProjectDir = argDir ? path.resolve(argDir) : fallbackBoardDir
assert.ok(fs.existsSync(path.join(sourceProjectDir, 'Circuit.eprj3')), `未找到原生工程: ${sourceProjectDir}`)

const root = path.resolve('tmp/verify-p0-live')
fs.mkdirSync(root, {recursive: true})
const work = fs.mkdtempSync(path.join(root, 'run-'))
try {
  for (const k of ['TEMP', 'TMP', 'TMPDIR']) process.env[k] = work
  const ws = createWorkspace(path.join(work, 'projects'), 'p0-live-c4', randomUUID())
  const boardCopy = path.join(ws, 'board')
  fs.cpSync(sourceProjectDir, boardCopy, {recursive: true})
  const pcbFile = path.join(boardCopy, 'pcb', 'PCB1.epcb2')
  const origBytes = fs.readFileSync(pcbFile)
  const origSha = sha256(origBytes)
  const text = origBytes.toString('utf8')
  const board = parseBoardText(text, 'PCB1.epcb2')
  // Pick C4 if present, else pick the first SMD capacitor/resistor for a tiny non-colliding check.
  const targetComp = board.components.find(c => c.ref === (process.argv[4]||'C4')) || !process.argv[4]&&board.components.find(c => /^[CR]\d+$/i.test(c.ref))
  assert.ok(targetComp, '未找到可用于局部改板的器件')

  const source = {file: pcbFile, name: 'PCB1.epcb2', text, board: {...board, revision: 0, proof: {project: 'board'}}, sha256: origSha}
  const dxMm=Number(process.argv[3]??0.1)
  assert.ok(Number.isFinite(dxMm)&&dxMm!==0)
  const preview = await previewLocalEdit({
    projectId: 'live-p0',
    workspace: ws,
    revision: 0,
    source,
    plan: [{op: 'move_component', ref: targetComp.ref, dxMm, dyMm: 0, follow:true}]
  })
  assert.equal(preview.invariants.ok, true)

  const revDir = path.join(ws, 'revisions', 'rev-001')
  const result = await confirmLocalEdit({
    projectId: 'live-p0',
    workspace: ws,
    source,
    approvalToken: preview.approvalToken,
    revision: 1,
    revisionDir: revDir,
    verifyNative: async args => {
      try{return await checkEdit({...args,signal:AbortSignal.timeout(120000)})}
      catch(error){if(error.native)console.log(JSON.stringify(error.native.sampleViolations).slice(0,700));throw error}
    }
  })
  assert.equal(sha256(fs.readFileSync(pcbFile)), origSha, '原修订文件必须零改动')
  assert.equal(result.accepted, true, `期望原生门禁通过，实际: ${JSON.stringify(result)}`)
  assert.equal(result.verification.native.status, 'passed')
  assert.equal(result.verification.native.drcCount, 0)
  assert.equal(result.verification.native.ratlineCount, 0)
  assert.equal(result.verification.manufacturing.status, 'not_run')
  assert.equal(result.verification.hardware.status, 'not_run')
  assert.ok(result.verification.native.edaVersion)

  const candidate=parseBoardText(fs.readFileSync(path.join(revDir,'revision.epcb2'),'utf8'),'revision.epcb2')
  const moved=candidate.components.find(c=>c.ref===targetComp.ref)
  assert.ok(Math.abs(moved.x-targetComp.x-dxMm)<0.001)
  assert.notEqual(result.candidateSha256,origSha)
  const geometry=items=>items.map(({index,...geometry})=>geometry)
  assert.deepEqual(geometry(candidate.vias),geometry(board.vias))
  const nets=new Set(board.pads.filter(p=>p.ref===targetComp.ref).map(p=>p.net))
  const outside=b=>geometry(b.tracks.filter(t=>!nets.has(t.net)))
  assert.deepEqual(outside(candidate),outside(board))
  // Tamper candidate check -> proof invalidated
  assert.equal(verifyProofBinding(result.proof, result.candidateSha256).valid, true)
  assert.equal(verifyProofBinding(result.proof, 'f'.repeat(64)).status, 'invalidated')
  console.log(JSON.stringify({
    ok: true,
    sourceProjectDir,
    targetRef: targetComp.ref,dxMm,unaffectedTracks:outside(board).length,
    edaVersion: result.verification.native.edaVersion,
    drcCount: result.verification.native.drcCount,
    ratlineCount: result.verification.native.ratlineCount,
    manufacturing: result.verification.manufacturing.status,
    hardware: result.verification.hardware.status,
    candidateSha256: result.candidateSha256
  }))
} finally {
  clearPreviewSessions()
  safeCleanup(work)
}
