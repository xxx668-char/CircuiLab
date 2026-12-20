import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import {checkBoardInvariants} from '../core/eda/invariants.js'
import {previewLocalEdit, confirmLocalEdit, clearPreviewSessions} from '../core/agent/local-edit-session.js'
import {partEvidence, summarizePartEvidence} from '../core/eda/auto-board/part-evidence.js'
import {routeBoard} from '../core/eda/auto-board/router.js'
import {parseBoardText} from '../core/eda/board-loader.js'
import {sha256} from '../core/eda/modular-edit.js'
import {safeCleanup} from '../core/runtime/project-store.js'

// Non-STM32 op-amp + USB-C power board layout to prove no STM32 hardcoding.
const opampBoardText = `(kicad_pcb (layers (0 "F.Cu" signal) (31 "B.Cu" signal))
  (net 1 "5V") (net 2 "GND") (net 3 "VREF") (net 4 "OUT")
  (gr_rect (start 0 0) (end 40 28) (layer "Edge.Cuts"))
  (footprint "TYPE-C" (at 6 14) (layer "F.Cu") (property "Reference" "J1")
    (pad "1" smd rect (at 0 -1) (size 1 0.8) (layers "F.Cu") (net 1))
    (pad "2" smd rect (at 0 1) (size 1 0.8) (layers "F.Cu") (net 2)))
  (footprint "SOT-23-5" (at 22 14) (layer "F.Cu") (property "Reference" "U1")
    (pad "1" smd rect (at -1 -1) (size 0.7 0.6) (layers "F.Cu") (net 1))
    (pad "2" smd rect (at -1 1) (size 0.7 0.6) (layers "F.Cu") (net 2))
    (pad "3" smd rect (at 1 -1) (size 0.7 0.6) (layers "F.Cu") (net 3))
    (pad "4" smd rect (at 1 1) (size 0.7 0.6) (layers "F.Cu") (net 4)))
  (footprint "C_0603" (at 33 20) (layer "F.Cu") (property "Reference" "C1")
    (pad "1" smd rect (at -0.8 0) (size 0.8 0.9) (layers "F.Cu") (net 3))
    (pad "2" smd rect (at 0.8 0) (size 0.8 0.9) (layers "F.Cu") (net 2)))
  (segment (start 23 13) (end 32.2 13) (width 0.2) (layer "F.Cu") (net 3)))`

test('P2 non-STM32 op-amp board passes P0 local-edit loop, P1 failure taxonomy and P2 evidence checks', async t => {
  fs.mkdirSync('tmp', {recursive: true})
  const dir = fs.mkdtempSync(path.resolve('tmp/p2-opamp-'))
  t.after(() => { clearPreviewSessions(); safeCleanup(dir) })
  const file = path.join(dir, 'opamp.kicad_pcb')
  fs.writeFileSync(file, opampBoardText)
  const board = parseBoardText(opampBoardText, 'opamp.kicad_pcb')
  const source = {file, name: 'opamp.kicad_pcb', text: opampBoardText, board, sha256: sha256(opampBoardText)}

  const preview = await previewLocalEdit({
    projectId: 'opamp-1', workspace: dir, revision: 0, source,
    plan: [{op: 'move_component', ref: 'C1', dxMm: -4, dyMm: -2}]
  })
  assert.equal(preview.invariants.ok, true)
  const res = await confirmLocalEdit({
    projectId: 'opamp-1', workspace: dir, source, approvalToken: preview.approvalToken,
    revision: 1, revisionDir: path.join(dir, 'revisions', 'rev-001'),
    verifyNative: async () => ({passed: true, erc: 'passed', drcCount: 0, ratlineCount: 0, edaVersion: 'kicad-test'})
  })
  assert.equal(res.accepted, true)
  assert.equal(checkBoardInvariants(board, parseBoardText(fs.readFileSync(res.artifact.file, 'utf8'), 'opamp.kicad_pcb'),
    {scope: {refs: ['C1']}, allowedMoveRefs: ['C1']}).ok, true)

  const evidenceRows = partEvidence([
    {ref: 'U1', part: 'C2062490', name: 'OPAMP', manufacturerPart: 'TLV9001IDBVR', footprint: 'SOT-23-5', pins: [{pinNumber: '1'}], previewPads: [{num: '1'}]},
    {ref: 'C1', part: 'C14663', name: '100nF', manufacturerPart: 'CC0603KRX7R9BB104', footprint: 'C0603', pins: [{pinNumber: '1'}, {pinNumber: '2'}], previewPads: [{num: '1'}, {num: '2'}]}
  ], [])
  assert.deepEqual(summarizePartEvidence(evidenceRows), {total: 2, verified: 0, unconfirmed: 2, conflict: 0})

  await assert.rejects(
    () => routeBoard({
      width: 24, height: 18, holes: [], footprintHoles: [], paths: [], vias: [], plane: false,
      pads: {
        'U1.3': {id: 'U1.3', ref: 'U1', num: '3', x: -6, y: 0, w: 0.7, h: 0.6, net: 'VREF', layer: 1, through: false, center: [-6, 0]},
        'C1.1': {id: 'C1.1', ref: 'C1', num: '1', x: 6, y: 0, w: 0.8, h: 0.9, net: 'VREF', layer: 1, through: false, center: [6, 0]}
      }
    }, {expandedLimit: 3}),
    err => err.diagnostics.failureCode === 'SEARCH_BUDGET_EXCEEDED' && err.diagnostics.isConfirmedRootCause === false
  )
})
