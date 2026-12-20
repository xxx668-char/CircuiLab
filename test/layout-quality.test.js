import assert from 'node:assert/strict'
import test from 'node:test'
import { placeBoard } from '../core/eda/auto-board/placement.js'
import { routeBoard } from '../core/eda/auto-board/router.js'
import { checkLayout } from '../core/eda/auto-board/measure.js'
import { tidyRoutes, layoutReview } from '../core/eda/auto-board/layout-review.js'
import { estimateComponent3D } from '../core/eda/enclosure-3d.js'

const mil = (mmVal) => +(mmVal / 0.0254).toFixed(3)

function makeSmd2Pin(num, xMm, yMm, wMm = 0.9, hMm = 0.95) {
  return {
    num: String(num),
    layerId: 1,
    centerX: mil(xMm),
    centerY: mil(yMm),
    defaultPad: { padType: 'RECT', width: mil(wMm), height: mil(hMm) },
  }
}

function makeSop8Pads() {
  const pads = []
  for (let i = 0; i < 4; i++) {
    const xMm = (i - 1.5) * 1.27
    pads.push({
      num: String(i + 1),
      layerId: 1,
      centerX: mil(xMm),
      centerY: mil(-2.7),
      defaultPad: { padType: 'RECT', width: mil(0.6), height: mil(1.55) },
    })
  }
  for (let i = 0; i < 4; i++) {
    const xMm = (1.5 - i) * 1.27
    pads.push({
      num: String(i + 5),
      layerId: 1,
      centerX: mil(xMm),
      centerY: mil(2.7),
      defaultPad: { padType: 'RECT', width: mil(0.6), height: mil(1.55) },
    })
  }
  return pads
}

function makeXh2PinPads() {
  return [-1.27, 1.27].map((xMm, i) => ({
    num: String(i + 1),
    layerId: 12,
    plated: true,
    centerX: mil(xMm),
    centerY: 0,
    hole: { holeType: 'ROUND', width: mil(0.9), height: mil(0.9) },
    defaultPad: { padType: 'ELLIPSE', width: mil(1.75), height: mil(1.75) },
  }))
}

function ne555Fixture() {
  const parts = [
    {
      ref: 'J1', part: 'C9900011425', role: '5V电源输入接口(XH2.54-2P)',
      device: 'XH2.54-2PIN', footprint: 'CONN-TH_XH2.54-2P',
      x: -9, y: 5, rotation: 0, autoCoord: true, autoRotation: true,
      pins: { '1': '5V', '2': 'GND' }, pinNames: { '1': '1', '2': '2' },
    },
    {
      ref: 'U1', part: 'C695838', role: 'NE555DR', device: 'NE555DR',
      footprint: 'SOP-8_L5.0-W4.0-P1.27-LS6.0-BL',
      x: 9, y: 5, rotation: 0, autoCoord: true, autoRotation: false,
      pins: { '1': 'GND', '2': 'TIMING', '3': 'NE555_OUT', '4': '5V', '5': 'NE555_CONT', '6': 'TIMING', '7': 'NE555_DISCH', '8': '5V' },
      pinNames: { '1': 'GND', '2': 'TRIG', '3': 'OUT', '4': 'RESET', '5': 'CONT', '6': 'THRES', '7': 'DISCH', '8': 'VCC' },
    },
    {
      ref: 'C4', part: 'C15850', role: '5V电源输入储能去耦电容', device: 'CL21A106',
      footprint: 'C0805', x: -3, y: 5, rotation: 0, autoCoord: true, autoRotation: true,
      pins: { '1': '5V', '2': 'GND' }, pinNames: { '1': '1', '2': '2' },
    },
    {
      ref: 'C1', part: 'C14663', role: '去耦电容', device: 'CC0603',
      footprint: 'C0603', x: 3, y: 5, rotation: 0, autoCoord: true, autoRotation: true,
      pins: { '1': '5V', '2': 'GND' }, pinNames: { '1': '1', '2': '2' },
    },
    {
      ref: 'C2', part: 'C2178004', role: '控制电压退耦', device: 'C0805',
      footprint: 'C0805', x: -9, y: 0, rotation: 0, autoCoord: true, autoRotation: true,
      pins: { '1': 'NE555_CONT', '2': 'GND' }, pinNames: { '1': '1', '2': '2' },
    },
    {
      ref: 'C3', part: 'C15850', role: '定时电容', device: 'CL21A106',
      footprint: 'C0805', x: 9, y: 0, rotation: 0, autoCoord: true, autoRotation: true,
      pins: { '1': 'TIMING', '2': 'GND' }, pinNames: { '1': '1', '2': '2' },
    },
    {
      ref: 'R1', part: 'C25804', role: '上拉电阻', device: '0603WAF1002',
      footprint: 'R0603', x: -3, y: 0, rotation: 0, autoCoord: true, autoRotation: true,
      pins: { '1': '5V', '2': 'NE555_DISCH' }, pinNames: { '1': '1', '2': '2' },
    },
    {
      ref: 'R2', part: 'C325825', role: '充放电电阻', device: 'RMC080568K',
      footprint: 'R0805', x: 3, y: 0, rotation: 0, autoCoord: true, autoRotation: true,
      pins: { '1': 'NE555_DISCH', '2': 'TIMING' }, pinNames: { '1': '1', '2': '2' },
    },
    {
      ref: 'R3', part: 'C385915', role: 'LED限流电阻', device: 'SYLE0805',
      footprint: 'R0805', x: -9, y: -5, rotation: 0, autoCoord: true, autoRotation: true,
      pins: { '1': 'NE555_OUT', '2': 'LED_A' }, pinNames: { '1': '1', '2': '2' },
    },
    {
      ref: 'D1', part: 'C965799', role: '红色闪烁指示LED', device: 'LED0603-RD_RED',
      footprint: 'LED0603-RD_RED', x: -3, y: -5, rotation: 0, autoCoord: true, autoRotation: true,
      pins: { '1': 'GND', '2': 'LED_A' }, pinNames: { '1': 'K', '2': 'A' },
    },
  ]
  const raw = {
    pads: {
      J1: makeXh2PinPads(),
      U1: makeSop8Pads(),
      C1: [makeSmd2Pin(1, -0.75, 0, 0.8, 0.85), makeSmd2Pin(2, 0.75, 0, 0.8, 0.85)],
      C2: [makeSmd2Pin(1, -0.95, 0, 1.0, 1.25), makeSmd2Pin(2, 0.95, 0, 1.0, 1.25)],
      C3: [makeSmd2Pin(1, -0.95, 0, 1.0, 1.25), makeSmd2Pin(2, 0.95, 0, 1.0, 1.25)],
      C4: [makeSmd2Pin(1, -0.95, 0, 1.0, 1.25), makeSmd2Pin(2, 0.95, 0, 1.0, 1.25)],
      R1: [makeSmd2Pin(1, -0.75, 0, 0.8, 0.85), makeSmd2Pin(2, 0.75, 0, 0.8, 0.85)],
      R2: [makeSmd2Pin(1, -0.95, 0, 1.0, 1.25), makeSmd2Pin(2, 0.95, 0, 1.0, 1.25)],
      R3: [makeSmd2Pin(1, -0.95, 0, 1.0, 1.25), makeSmd2Pin(2, 0.95, 0, 1.0, 1.25)],
      D1: [makeSmd2Pin(1, -0.75, 0, 0.8, 0.85), makeSmd2Pin(2, 0.75, 0, 0.8, 0.85)],
    },
  }
  return { design: { name: 'NE555', width: 36, height: 24, layers: 2, autoFitBoard: true, parts }, raw }
}

test('NE555 auto-layout places J1 on edge, keeps safe margins, centers parts and routes cleanly', async () => {
  const { design, raw } = ne555Fixture()
  const layout = placeBoard(raw, design, 0)
  assert.equal(layout.footprints.J1.isEdgeConnector, true)
  assert.ok(['left', 'right', 'top', 'bottom'].includes(layout.footprints.J1.edge))
  const j1Pads = Object.values(layout.pads).filter((p) => p.ref === 'J1')
  assert.equal(j1Pads.length, 2)
  if (layout.footprints.J1.edge === 'left' || layout.footprints.J1.edge === 'right') {
    assert.ok(Math.abs(j1Pads[0].x - j1Pads[1].x) < 0.05, 'J1 pins should run parallel to vertical edge')
  } else {
    assert.ok(Math.abs(j1Pads[0].y - j1Pads[1].y) < 0.05, 'J1 pins should run parallel to horizontal edge')
  }
  await routeBoard(layout, { attempt: 0 })
  tidyRoutes(layout)
  const geometry = checkLayout(layout)
  assert.deepEqual(geometry.errors, [])
  const review = layoutReview(layout, design, geometry, [])
  const a = review.aesthetics
  assert.ok(a.minEdgeClearanceMm >= 1.5, 'minEdgeClearanceMm=' + a.minEdgeClearanceMm)
  assert.ok(a.centroidOffsetMm <= 3.0, 'centroidOffsetMm=' + a.centroidOffsetMm)
  assert.equal(a.underBodyCrossings, 0, 'underBodyCrossings=' + a.underBodyCrossings)
  assert.ok(a.score >= 80, 'score=' + a.score + ' issues=' + a.issues.join(';'))
})

function lqfpHeaderFixture() {
  const design = { name: 'LQFP-48 breakout', width: 20, height: 64, layers: 2, autoFitBoard: true, parts: [] }
  const raw = { pads: {}, foot: {} }
  const numbered = values => Object.fromEntries(values.map((value, i) => [i + 1, value]))
  const add = (ref, footprint, nets, pads, rotation = 0, body) => {
    const i = design.parts.length
    design.parts.push({
      ref, footprint, x: 6 * (i % 4) - 9, y: 5 - 5 * Math.floor(i / 4), rotation, pins: numbered(nets),
    })
    raw.pads[ref] = pads
    if (body) {
      const [x, y] = body.map(dimension => mil(dimension / 2))
      raw.foot[ref] = [[{ type: 'POLY' }, { layerId: 48, path: [-x, -y, 'L', -x, y, x, y, x, -y, -x, -y] }]]
    }
  }
  const mcuNets = [
    '3V3 PC13 PC14 PC15 OSC_IN OSC_OUT NRST GND 3V3 PA0 PA1 PA2',
    'PA3 PA4 PA5 PA6 PA7 PB0 PB1 PB2_BOOT1 PB10 PB11 GND 3V3',
    'PB12 PB13 PB14 PB15 PA8 PA9 PA10 PA11 PA12 SWDIO GND 3V3',
    'SWCLK PA15 PB3 PB4 PB5 PB6 PB7 BOOT0 PB8 PB9 GND 3V3',
  ].join(' ').split(' ')
  const mcuPads = mcuNets.map((_, i) => {
    const u = (i % 12 - 5.5) * 0.5
    const [x, y, w, h] = [[u, -4.25, 0.27, 1.5], [4.25, u, 1.5, 0.27],
      [-u, 4.25, 0.27, 1.5], [-4.25, -u, 1.5, 0.27]][Math.floor(i / 12)]
    return makeSmd2Pin(i + 1, x, y, w, h)
  })
  add('U1', 'LQFP-48', mcuNets, mcuPads, 90)
  design.parts[0].pinNames = { 1: 'VBAT', 9: 'VDDA', 24: 'VDD_1', 36: 'VDD_2', 48: 'VDD_3' }

  const twoPads = (offset, w, h) => [makeSmd2Pin(2, offset, 0, w, h), makeSmd2Pin(1, -offset, 0, w, h)]
  add('C1', 'C0805', ['3V3', 'GND'], twoPads(1, 1.41, 1.35), 90)
  for (let i = 2; i <= 7; i++) {
    add('C' + i, 'C0603', ['3V3', 'GND'], twoPads(0.7, 0.8, 0.9), i === 4 || i === 6 ? 90 : 0)
  }
  add('Y1', 'SMD-3225', ['OSC_IN', 'GND', 'OSC_OUT', 'GND'],
    [[-1.1, -0.85], [1.1, -0.85], [1.1, 0.85], [-1.1, 0.85]].map(([x, y], i) =>
      makeSmd2Pin(i + 1, x, y, 1.4, 1.2)))
  for (const [i, net] of ['OSC_IN', 'OSC_OUT', 'NRST'].entries()) {
    add('C' + (i + 8), 'C0603', [net, 'GND'], twoPads(0.7, 0.8, 0.9))
  }
  const resistor = () => twoPads(0.7534, 0.8064, 0.864)
  add('R1', 'R0603', ['3V3', 'NRST'], resistor(), 90)
  add('SW1', 'SW-SMD', ['NRST', 'GND'],
    [makeSmd2Pin(1, -2.035, 0, 1.53, 1.36), makeSmd2Pin(2, 2.035, 0, 1.53, 1.36)], 0, [4, 2.9])
  add('R2', 'R0603', ['BOOT0', 'GND'], resistor(), 90)
  add('R3', 'R0603', ['PB2_BOOT1', 'GND'], resistor(), 90)

  const headers = [
    '3V3 GND SWDIO SWCLK', 'PA15 PB3 PB4 PB5', 'PB6 PB7 BOOT0 PB8', 'PB9 GND 3V3 PC13',
    'PC14 PC15 NRST PA0', 'PA1 PA2 NRST GND', 'GND PA12 PA11 PA10', 'PA9 PA8 PB15 PB14',
    'PB13 PB12 PB11 PB10', 'PB2_BOOT1 PB1 PB0 PA7', 'PA6 PA5 PA4 PA3', '3V3 GND 3V3 GND',
    '3V3 GND SWDIO SWCLK',
  ]
  for (const [i, nets] of headers.entries()) {
    const pads = Array.from({ length: 4 }, (_, pin) => ({
      ...makeSmd2Pin(pin + 1, (pin - 1.5) * 2.54, 0, 1.75, 1.75),
      layerId: 12, plated: true,
      defaultPad: { padType: 'ELLIPSE', width: mil(1.75), height: mil(1.75) },
      hole: { holeType: 'ROUND', width: mil(1.1), height: mil(1.1) },
    }))
    add('J' + (i + 1), 'HDR-TH_4P-P2.54', nets.split(' '), pads, i === 12 ? 90 : 0, [10.5, 2.5])
  }
  return { design, raw }
}

test('LQFP-48 with thirteen four-pin headers routes all 41 nets within 30 seconds', async () => {
  const { design, raw } = lqfpHeaderFixture()
  assert.equal(design.parts.length, 29)
  const start = performance.now()
  const layout = placeBoard(raw, design)
  const routed = new Set()
  await routeBoard(layout, { onNet: async ({ net }) => routed.add(net) })
  const elapsed = performance.now() - start
  assert.ok(elapsed < 30_000, 'placement and routing took ' + Math.round(elapsed) + ' ms')
  const nets = new Set(Object.values(layout.pads).map(pad => pad.net).filter(Boolean))
  assert.equal(nets.size, 41)
  assert.deepEqual(routed, nets)
  const geometry = checkLayout(layout)
  assert.deepEqual(geometry.errors, [])
  assert.equal(geometry.opens, 0)
})

test('estimateComponent3D classifies SOIC, SOP, TSSOP, DIP packages and keeps generic U1 fallback', () => {
  for (const [footprint, expected] of [
    ['SOP-8_L5.0-W4.0-P1.27-LS6.0-BL', 'soic'],
    ['SOIC-16', 'soic'],
    ['TSSOP-20', 'soic'],
    ['DIP-8', 'dip'],
  ]) {
    assert.equal(estimateComponent3D({ ref: 'U1', footprint, w: 4, h: 5 }).kind, expected)
  }
  assert.equal(estimateComponent3D({ ref: 'U1' }).kind, 'ic')
})

test('tidyRoutes smooths tiny micro-jogs without violating clearance guards', () => {
  const seg = (a, b) => ({ a, b, net: 'SIG', width: 0.2, layer: 1 })
  const model = {
    width: 24,
    height: 20,
    pads: {},
    vias: [],
    paths: [seg([0, 0], [1, 0]), seg([1, 0], [1, 0.2]), seg([1, 0.2], [3, 2.2])],
  }
  const res = tidyRoutes(model)
  assert.ok(res.removed >= 1, 'expected at least 1 segment removed, got ' + JSON.stringify(res))
  assert.deepEqual(checkLayout(model).errors, [])
  assert.deepEqual(model.paths[0].a, [0, 0])
  assert.deepEqual(model.paths.at(-1).b, [3, 2.2])
})
