import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { synthesizeAltium } from '../core/eda/auto-board/altium.js'
import { synthesizeKicad, localCatalog } from '../core/eda/auto-board/kicad.js'
import { planSchematicTopology, renderSchematicSvg } from '../core/eda/auto-board/schematic-layout.js'
import { designBoardOnJlc } from '../core/eda/auto-board/index.js'
import { parseBoardText, parseAltiumAsciiPcb } from '../core/eda/board-loader.js'
import { mergeSteps } from '../core/runtime/task-scheduler.js'
import { buildCliArgs, normalizeProbeModel } from '../core/llm/cli-client.js'
import { safeCleanup } from '../core/runtime/project-store.js'

function ne555Design() {
  const sop8Pads = []
  for (let i = 0; i < 4; i++) sop8Pads.push({ num: String(i + 1), x: (i - 1.5) * 1.27, y: -2.7, w: 0.6, h: 1.55 })
  for (let i = 0; i < 4; i++) sop8Pads.push({ num: String(i + 5), x: (1.5 - i) * 1.27, y: 2.7, w: 0.6, h: 1.55 })
  const xh2Pads = [-1.27, 1.27].map((x, i) => ({ num: String(i + 1), x, y: 0, w: 1.75, h: 1.75, drill: 0.9, plated: true }))
  const parts = [
    { ref: 'J1', part: 'J1', value: 'XH2.54-2P', role: '5V电源输入', footprint: 'CONN-TH_XH2.54-2P', pads: xh2Pads, x: -9, y: 0, rotation: 0,
      pins: { '1': '5V', '2': 'GND' }, pinNames: { '1': '1', '2': '2' } },
    { ref: 'U1', part: 'U1', value: 'NE555DR', role: '定时器', footprint: 'SOP-8_L5.0-W4.0-P1.27-LS6.0-BL', pads: sop8Pads, x: 0, y: 0, rotation: 0,
      pins: { '1': 'GND', '2': 'TIMING', '3': 'OUT', '4': '5V', '5': 'CONT', '6': 'TIMING', '7': 'DISCH', '8': '5V' },
      pinNames: { '1': 'GND', '2': 'TRIG', '3': 'OUT', '4': 'RESET', '5': 'CONT', '6': 'THRES', '7': 'DISCH', '8': 'VCC' } },
    { ref: 'C1', part: 'C1', value: '100nF', role: '去耦', footprint: 'C0603', x: -3, y: 4, rotation: 0,
      pins: { '1': '5V', '2': 'GND' }, pinNames: { '1': '1', '2': '2' } },
    { ref: 'C4', part: 'C4', value: '10uF', role: '储能', footprint: 'C0805', x: -6, y: 4, rotation: 0,
      pins: { '1': '5V', '2': 'GND' }, pinNames: { '1': '1', '2': '2' } },
    { ref: 'R1', part: 'R1', value: '10k', role: '上拉电阻', footprint: 'R0603', x: 5, y: 0, rotation: 0,
      pins: { '1': '5V', '2': 'DISCH' }, pinNames: { '1': '1', '2': '2' } },
    { ref: 'R2', part: 'R2', value: '68k', role: '定时电阻', footprint: 'R0805', x: 8, y: 0, rotation: 0,
      pins: { '1': 'DISCH', '2': 'TIMING' }, pinNames: { '1': '1', '2': '2' } },
    { ref: 'C3', part: 'C3', value: '10uF', role: '定时电容', footprint: 'C0805', x: 8, y: 5, rotation: 0,
      pins: { '1': 'TIMING', '2': 'GND' }, pinNames: { '1': '1', '2': '2' } },
    { ref: 'R3', part: 'R3', value: '330R', role: '限流电阻', footprint: 'R0805', x: -3, y: -5, rotation: 0,
      pins: { '1': 'OUT', '2': 'LED_A' }, pinNames: { '1': '1', '2': '2' } },
    { ref: 'D1', part: 'D1', value: 'LED_RED', role: '指示LED', footprint: 'LED0603-RD_RED', x: 2, y: -5, rotation: 0,
      pins: { '1': 'GND', '2': 'LED_A' }, pinNames: { '1': 'K', '2': 'A' } },
  ]
  const catalog = localCatalog(parts)
  const design = {
    name: 'NE555_V08_TEST',
    width: 36,
    height: 24,
    layers: 2,
    parts: parts.map((p) => ({ ...p, device: p.value })),
  }
  return { design, catalog, parts }
}

test('Altium Designer synthesizeAltium exports valid ASCII PrjPcb/SchDoc/PcbDoc and round-trips through parseBoardText', async () => {
  const { design, catalog } = ne555Design()
  const out = await synthesizeAltium(design, catalog)
  assert.match(out.project, /\[Design\]/)
  assert.match(out.project, /Schematic1\.SchDoc/)
  assert.match(out.project, /PCB1\.PcbDoc/)
  assert.match(out.schematic, /RECORD=31\|HEADER=Protel for Windows - Schematic Capture Ascii File Version 5\.0/)
  assert.match(out.schematic, /\|RECORD=27\|/) // orthogonal wires
  assert.match(out.schematic, /\|RECORD=17\|/) // power/GND symbols
  assert.match(out.pcb, /RECORD=Board\|HEADER=Protel for Windows - PCB Design Ascii File Version 6\.0/)
  assert.deepEqual(out.geometry.errors, [])

  const parsed = parseBoardText(out.pcb, 'PCB1.PcbDoc')
  assert.equal(parsed.components.length, design.parts.length)
  assert.equal(parsed.tracks.length, out.layout.paths.length)
  assert.equal(parsed.vias.length, out.layout.vias.length)
  assert.equal(parsed.silkscreen.length, design.parts.length)
  assert.ok(parsed.outline.length >= 4)

  // Binary OLE .PcbDoc fails cleanly with ASCII export guidance
  assert.throws(() => parseAltiumAsciiPcb('\u0000\u00d0\u00cf\u0011\u00e0binary', 'old.PcbDoc'), /ASCII/)
})

test('KiCad synthesizeKicad and shared schematic planner emit real orthogonal wires, junctions and title block', async () => {
  const { design, catalog } = ne555Design()
  const topo = planSchematicTopology(design, catalog)
  assert.ok(topo.wires.length >= 10)
  assert.ok(topo.powerPorts.length >= 2)
  assert.ok(topo.junctions.length >= 1)
  const svg = renderSchematicSvg(topo, { formatLabel: 'KiCad' })
  assert.match(svg, /<line /)
  assert.match(svg, /<circle /)
  assert.match(svg, /Sheet 1 \/ 1/)
  assert.match(svg, /KiCad/)

  const kicad = await synthesizeKicad(design, catalog)
  assert.match(kicad.schematic, /\(wire \(pts/)
  assert.match(kicad.schematic, /\(global_label /)
  assert.deepEqual(kicad.geometry.errors, [])
})

test('designBoardOnJlc honors explicit target altium end-to-end', async (t) => {
  fs.mkdirSync('tmp', { recursive: true })
  const ws = fs.mkdtempSync(path.resolve('tmp/v08-altium-'))
  t.after(() => safeCleanup(ws))
  const { parts } = ne555Design()
  const res = await designBoardOnJlc({
    workspace: ws,
    target: 'altium',
    prompt: { name: 'AD_Test', width: 36, height: 24, layers: 2, parts },
  })
  assert.equal(res.backend, 'Altium Designer')
  assert.equal(res.artifact.length, 3)
  assert.ok(fs.existsSync(path.join(ws, 'board', 'PCB1.PcbDoc')))
  assert.ok(fs.existsSync(path.join(ws, 'board', 'Schematic1.SchDoc')))
  assert.ok(fs.existsSync(path.join(ws, 'board', 'Circuit.PrjPcb')))
  assert.equal(res.report.passed, true)
  assert.equal(res.report.available, false)
  assert.match(res.report.nativeDrcNote, /Altium Designer/)
})

test('mergeSteps preserves completed steps, maps repetitive board stages and tracks durations', () => {
  const t0 = 1000
  let steps = mergeSteps([], [
    { node: 'selection', label: '解析需求与选型', milestone: true, status: 'active' },
    { node: 'sheet', label: '绘制原理图与网络', milestone: true, status: 'pending' },
    { node: 'route', label: '自动布局与布线', milestone: true, status: 'pending' },
  ], t0)
  steps = mergeSteps(steps, [{ node: 'board_2', label: '连接 U1', status: 'done', summary: '8 引脚' }], t0 + 500)
  assert.equal(steps[0].status, 'done')
  assert.equal(steps[0].ms, 500)
  assert.equal(steps[1].status, 'active')
  assert.match(steps[1].summary, /连接 U1/)
  steps = mergeSteps(steps, [{ node: 'board_7', label: '布线 5V', status: 'done', summary: '12 段' }], t0 + 1800)
  assert.equal(steps[1].status, 'done')
  assert.equal(steps[1].ms, 1300)
  assert.equal(steps[2].status, 'active')
})

test('cli-client optimizes probe models and removes hardcoded codex priority tier', () => {
  assert.equal(normalizeProbeModel('agy-cli', 'gemini-4-neon-high'), 'gemini-4-neon-low')
  assert.equal(normalizeProbeModel('agy-cli', 'claude-opus-5-5-xhigh'), 'claude-opus-5-5-low')
  const agyProbe = buildCliArgs({ id: 'agy-cli', model: 'gemini-4-neon-high', probe: true })
  assert.ok(agyProbe.includes('--model=gemini-4-neon-low'))
  assert.ok(agyProbe.includes('--disable-slash-commands'))
  const codexArgs = buildCliArgs({ id: 'codex-cli', model: 'gpt-6.2-sol', reasoningEffort: 'high', probe: false })
  assert.ok(!codexArgs.join(' ').includes('service_tier="priority"'))
  assert.ok(codexArgs.includes('--ignore-rules'))
  const codexProbe = buildCliArgs({ id: 'codex-cli', model: 'gpt-6.2-sol', reasoningEffort: 'high', probe: true })
  assert.ok(codexProbe.includes('model_reasoning_effort="low"'))
})
