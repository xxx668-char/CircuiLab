import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import {checkBoardInvariants, sumNetTrackLengthMm} from '../core/eda/invariants.js'
import {verifyProofBinding} from '../core/eda/revision-proof.js'
import {clearPreviewSessions, confirmLocalEdit, previewLocalEdit} from '../core/agent/local-edit-session.js'
import {parseBoardText} from '../core/eda/board-loader.js'
import {sha256} from '../core/eda/modular-edit.js'
import {safeCleanup} from '../core/runtime/project-store.js'
import {startServer} from '../server/index.js'

// Build a P2-spec synthetic KiCad board: 70x24 mm, 2-layer, 44 external contacts,
// 44 nets, 74 vias, C4 bypassing 3V3/GND with an initially long 48.6 mm 3V3 copper route.
function buildP2Board({c4X = 60, c4Y = 18, routeLen = 48.6} = {}) {
  const nets = Array.from({length: 44}, (_, i) => i === 0 ? '3V3' : i === 1 ? 'GND' : `SIG_${i}`)
  const netDefs = nets.map((n, i) => `(net ${i + 1} "${n}")`).join(' ')
  const headerPads = (startPin, count) => Array.from({length: count}, (_, i) =>
    `(pad "${startPin + i}" thru_hole circle (at ${(-26.67 + i * 2.54).toFixed(3)} 0) (size 1.6 1.6) (drill 1.0) (layers "*.Cu") (net ${i + (startPin === 1 ? 1 : 23)}))`
  ).join('\n')
  // 22 pins on J1 + 22 pins on J2 = 44 external contacts across 44 nets
  const j1 = `(footprint "HDR-1x22" (at 32.67 3) (layer "F.Cu") (property "Reference" "J1") ${headerPads(1, 22)})`
  const j2 = `(footprint "HDR-1x22" (at 32.67 21) (layer "F.Cu") (property "Reference" "J2") ${headerPads(1, 22)})`
  const u1 = `(footprint "LQFP-48" (at 18 12) (layer "F.Cu") (property "Reference" "U1")
    (pad "1" smd rect (at -4 0) (size 0.8 0.5) (layers "F.Cu") (net 1))
    (pad "2" smd rect (at -4 1) (size 0.8 0.5) (layers "F.Cu") (net 2)))`
  const c4 = `(footprint "C_0603" (at ${c4X} ${c4Y}) (layer "F.Cu") (property "Reference" "C4")
    (pad "1" smd rect (at -0.8 0) (size 0.8 0.9) (layers "F.Cu") (net 1))
    (pad "2" smd rect (at 0.8 0) (size 0.8 0.9) (layers "F.Cu") (net 2)))`
  const vias = Array.from({length: 74}, (_, i) =>
    `(via (at ${(4 + (i % 37) * 1.7).toFixed(3)} ${(i < 37 ? 6.0 : 18.0).toFixed(3)}) (size 0.65) (drill 0.3) (net 2))`
  ).join('\n')
  // Power track for 3V3 initially equals 48.6 mm
  const pwrTrack = `(segment (start 14 10) (end ${(14 + routeLen).toFixed(3)} 10) (width 0.25) (layer "F.Cu") (net 1))`
  return `(kicad_pcb (layers (0 "F.Cu" signal) (31 "B.Cu" signal)) ${netDefs}
    (gr_rect (start 0 0) (end 70 24) (layer "Edge.Cuts"))
    ${j1} ${j2} ${u1} ${c4} ${vias} ${pwrTrack})`
}

function setupTemp(t) {
  fs.mkdirSync('tmp', {recursive: true})
  const dir = fs.mkdtempSync(path.resolve('tmp/p0-c4-'))
  t.after(() => { clearPreviewSessions(); safeCleanup(dir) })
  return dir
}

test('P0 C4 baseline: full invariants detect outline, layer, netlist, external contact, out-of-scope and rule violations', () => {
  const baseText = buildP2Board()
  const base = parseBoardText(baseText, 'p2.kicad_pcb')
  const same = parseBoardText(baseText, 'p2.kicad_pcb')
  assert.equal(base.width, 70)
  assert.equal(base.height, 24)
  assert.equal(base.vias.length, 74)
  assert.equal(sumNetTrackLengthMm(base, ['3V3']), 48.6)
  const okRes = checkBoardInvariants(base, same, {
    scope: {refs: ['C4']},
    allowedMoveRefs: ['C4'],
    rulesBefore: {minClearanceMm: 0.16, minTrackWidthMm: 0.15},
    rulesAfter: {minClearanceMm: 0.16, minTrackWidthMm: 0.15}
  })
  assert.equal(okRes.ok, true)
  assert.equal(okRes.summary.externalContactCount, 44)
  assert.equal(okRes.summary.viaCountBefore, 74)

  // Rule relaxation forbidden
  const relaxed = checkBoardInvariants(base, same, {
    rulesBefore: {minClearanceMm: 0.16},
    rulesAfter: {minClearanceMm: 0.12}
  })
  assert.equal(relaxed.ok, false)
  assert.ok(relaxed.violations.some(v => v.code === 'RULE_RELAXATION_FORBIDDEN'))

  // Outline change rejected
  const badOutline = structuredClone(same)
  badOutline.width = 72
  assert.ok(checkBoardInvariants(base, badOutline).violations.some(v => v.code === 'OUTLINE_CHANGED'))

  // Layer set change rejected
  const badLayers = structuredClone(same)
  badLayers.layers = ['TOP', 'BOTTOM', 'INNER_1', 'INNER_2']
  assert.ok(checkBoardInvariants(base, badLayers).violations.some(v => v.code === 'LAYER_SET_CHANGED'))

  // External contact move rejected even if counts stay identical
  const badExt = structuredClone(same)
  const j1Pad = badExt.pads.find(p => p.ref === 'J1' && p.num === '1')
  j1Pad.x += 0.5
  assert.ok(checkBoardInvariants(base, badExt).violations.some(v => v.code === 'EXTERNAL_CONTACT_CHANGED'))

  // Out-of-scope component moved rejected
  const badComp = structuredClone(same)
  const u1Comp = badComp.components.find(c => c.ref === 'U1')
  u1Comp.x += 1.0
  assert.ok(checkBoardInvariants(base, badComp, {scope: {refs: ['C4']}, allowedMoveRefs: ['C4']})
    .violations.some(v => v.code === 'OUT_OF_SCOPE_COMPONENT_MOVED'))

  // Netlist mapping change rejected
  const badNet = structuredClone(same)
  const c4Pad = badNet.pads.find(p => p.ref === 'C4' && p.num === '1')
  c4Pad.net = 'GND'
  assert.ok(checkBoardInvariants(base, badNet).violations.some(v => v.code === 'NETLIST_CHANGED'))
})

test('P0 preview -> confirm closed loop, source tamper 409, failed archive and report invalidation', async t => {
  const workspace = setupTemp(t)
  const revDir = path.join(workspace, 'revisions', 'rev-001')
  const file = path.join(workspace, 'p2.kicad_pcb')
  const text = buildP2Board({c4X: 52, c4Y: 14, routeLen: 48.6})
  fs.writeFileSync(file, text)
  const board = parseBoardText(text, 'p2.kicad_pcb')
  const source = {file, name: 'p2.kicad_pcb', text, board, sha256: sha256(text)}

  // 1. Preview C4 optimization without touching original file
  const preview = await previewLocalEdit({
    projectId: 'p2-c4',
    workspace,
    revision: 0,
    source,
    plan: [{op: 'move_component', ref: 'C4', dxMm: -28, dyMm: 0}],
    expectedImprovement: {powerNets: ['3V3'], powerLengthBeforeMm: 48.6, powerLengthAfterMm: 3.27, powerLengthDeltaMm: -45.33, viaCountBefore: 74, viaCountAfter: 74}
  })
  assert.equal(preview.movedComponents.length, 1)
  assert.equal(preview.movedComponents[0].ref, 'C4')
  assert.equal(preview.invariants.ok, true)
  assert.equal(sha256(fs.readFileSync(file)), source.sha256)
  assert.equal(preview.expectedImprovement.powerLengthBeforeMm, 48.6)
  assert.equal(preview.expectedImprovement.powerLengthAfterMm, 3.27)
  assert.equal(preview.expectedImprovement.viaCountAfter, 74)

  // 2. Source changed after preview -> rejected with 409 SOURCE_CHANGED_REPREVIEW_REQUIRED
  fs.appendFileSync(file, '\n')
  await assert.rejects(
    () => confirmLocalEdit({
      projectId: 'p2-c4', workspace, source, approvalToken: preview.approvalToken,
      revision: 1, revisionDir: revDir,
      verifyNative: async () => ({passed: true, erc: 'passed', drcCount: 0, ratlineCount: 0, edaVersion: '2.2.38'})
    }),
    err => err.code === 'SOURCE_CHANGED_REPREVIEW_REQUIRED' && err.status === 409
  )
  // Restore exact original bytes
  fs.writeFileSync(file, text)

  // 3. Failing native DRC archives candidate separately and leaves original untouched
  const previewFail = await previewLocalEdit({
    projectId: 'p2-c4', workspace, revision: 0, source,
    plan: [{op: 'move_component', ref: 'C4', dxMm: -28, dyMm: 0}]
  })
  const rejected = await confirmLocalEdit({
    projectId: 'p2-c4', workspace, source, approvalToken: previewFail.approvalToken,
    revision: 1, revisionDir: path.join(workspace, 'revisions', 'rev-001'),
    verifyNative: async () => ({passed: false, drcCount: 2, ratlineCount: 1, edaVersion: '2.2.38'})
  })
  assert.equal(rejected.accepted, false)
  assert.equal(rejected.code, 'GATE_CHECK_FAILED')
  assert.ok(fs.existsSync(path.join(rejected.failedArchiveDir, 'failure-report.json')))
  assert.equal(sha256(fs.readFileSync(file)), source.sha256)

  // 4. Successful confirm writes v2 proof with 3-state separation (native passed, manufacturing not_run)
  const previewOk = await previewLocalEdit({
    projectId: 'p2-c4', workspace, revision: 0, source,
    plan: [{op: 'move_component', ref: 'C4', dxMm: -28, dyMm: 0}]
  })
  const ok = await confirmLocalEdit({
    projectId: 'p2-c4', workspace, source, approvalToken: previewOk.approvalToken,
    revision: 1, revisionDir: path.join(workspace, 'revisions', 'rev-001'),
    verifyNative: async () => ({passed: true, erc: 'passed', drcCount: 0, ratlineCount: 0, edaVersion: '2.2.38'})
  })
  assert.equal(ok.accepted, true)
  assert.equal(ok.verification.native.status, 'passed')
  assert.equal(ok.verification.native.erc, 'passed')
  assert.equal(ok.verification.native.drcCount, 0)
  assert.equal(ok.verification.native.ratlineCount, 0)
  assert.equal(ok.verification.native.edaVersion, '2.2.38')
  assert.equal(ok.verification.manufacturing.status, 'not_run')
  assert.equal(ok.verification.hardware.status, 'not_run')

  // 5. Re-using consumed approval token rejected with 409
  await assert.rejects(
    () => confirmLocalEdit({projectId: 'p2-c4', workspace, source, approvalToken: previewOk.approvalToken, revision: 2, revisionDir: revDir}),
    err => err.code === 'APPROVAL_TOKEN_CONSUMED'
  )

  // 6. Modifying candidate invalidates bound proof report
  const validBind = verifyProofBinding(ok.proof, ok.candidateSha256)
  assert.equal(validBind.valid, true)
  assert.equal(validBind.status, 'passed')
  const tamperedBind = verifyProofBinding(ok.proof, '0'.repeat(64))
  assert.equal(tamperedBind.valid, false)
  assert.equal(tamperedBind.status, 'invalidated')
})

test('P0 HTTP endpoints: preview -> confirm -> revision report invalidation on tamper', async t => {
  const dir = setupTemp(t)
  const projectsRoot = path.join(dir, 'projects')
  const {url, server} = await startServer({
    dataDir: dir, projectsRoot, headless: true,
    verifyNative: async () => ({passed: true, erc: 'passed', drcCount: 0, ratlineCount: 0, edaVersion: '2.2.38'})
  })
  t.after(() => { server.closeAllConnections(); server.close() })
  const opened = await (await fetch(url + '/api/boards/open', {
    method: 'POST', headers: {'content-type': 'application/json'},
    body: JSON.stringify({name: 'P2-C4.kicad_pcb', text: buildP2Board({c4X: 52, c4Y: 14})})
  })).json()
  const previewRes = await fetch(url + `/api/projects/${opened.projectId}/local-edit/preview`, {
    method: 'POST', headers: {'content-type': 'application/json'},
    body: JSON.stringify({plan: [{op: 'move_component', ref: 'C4', dxMm: -28, dyMm: 0}]})
  })
  assert.equal(previewRes.status, 200)
  const preview = await previewRes.json()
  assert.equal(preview.invariants.ok, true)

  const confirmRes = await fetch(url + `/api/projects/${opened.projectId}/local-edit/confirm`, {
    method: 'POST', headers: {'content-type': 'application/json'},
    body: JSON.stringify({approvalToken: preview.approvalToken})
  })
  assert.equal(confirmRes.status, 200)
  const confirmed = await confirmRes.json()
  assert.equal(confirmed.accepted, true)
  assert.equal(confirmed.verification.manufacturing.status, 'not_run')

  const rptOk = await (await fetch(url + `/api/projects/${opened.projectId}/revisions/${confirmed.revisionId}/report`)).json()
  assert.equal(rptOk.valid, true)
  assert.equal(rptOk.status, 'passed')

  // Tamper candidate file on disk -> report returns invalidated
  fs.appendFileSync(confirmed.artifact.file, '\n')
  const rptBad = await (await fetch(url + `/api/projects/${opened.projectId}/revisions/${confirmed.revisionId}/report`)).json()
  assert.equal(rptBad.valid, false)
  assert.equal(rptBad.status, 'invalidated')
})
