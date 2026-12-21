import assert from 'node:assert/strict'
import test from 'node:test'
import fs from 'node:fs'
import path from 'node:path'
import { prepareDesign } from '../core/eda/auto-board/index.js'
import { safeCleanup } from '../core/runtime/project-store.js'
import { placeBoard } from '../core/eda/auto-board/placement.js'
import { drivePlacement } from '../core/eda/auto-board/drive-placement.js'
import { routeBoard } from '../core/eda/auto-board/router.js'
import { checkLayout } from '../core/eda/auto-board/measure.js'
import { tidyRoutes, layoutReview, widenDrivePaths } from '../core/eda/auto-board/layout-review.js'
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

test('motor widening respects a blocked channel, a locked track and a paired line',()=>{
  const line=(net,y)=>({net,a:[-3,y],b:[3,y],width:.15,layer:1})
  const model={width:14,height:12,pads:{},vias:[],paths:[
    line('OUT',0),line('logic',.31),line('SUPPLY',2),{...line('LOCK',3),locked:true},line('BUS',-3)],
    driveNets:['OUT','SUPPLY','LOCK','BUS'],diffPairs:[{pos:'BUS',neg:'BUS_N'}]}
  const before=structuredClone(model)
  assert.deepEqual(widenDrivePaths(model).map(p=>p.net),['SUPPLY'])
  assert.equal(model.paths[2].width,.6)
  assert.deepEqual(checkLayout(model).errors,[])
  assert.deepEqual(model.paths.map(p=>({...p,width:.15})),before.paths)
  assert.deepEqual(widenDrivePaths({...before,branches:[{}]}),[])
})

test('driver candidate follows the four output nets, leaves source and locks intact',()=>{
  const map=values=>Object.fromEntries(values.map((v,i)=>[i+1,v]))
  const pads={},parts=[]
  function add(ref,device,pins,names,edge){
    parts.push({ref,device,role:device,footprint:edge?'HDR-TH_4P':'SSOP-24',x:0,y:0,rotation:0,autoCoord:true,
      autoRotation:true,pins:map(pins),pinNames:map(names),edge})
    pads[ref]=edge?pins.map((_,i)=>({...makeXh2PinPads()[0],num:String(i+1),centerX:mil((i-1.5)*2.54)})):
      pins.map((_,i)=>makeSmd2Pin(i+1,(i%12-5.5)*.65,i<12?-3:3,.4,1.2))
  }
  const out=['M1','M2','M3','M4'],control=['A','B','C','D'],bank=['S1','S2','S3','S4']
  const gap=Array(8).fill('')
  add('U7','TB6612FNG',[...out,...gap,...control,...gap],['AO1','AO2','BO2','BO1',...gap,...control,...gap])
  add('U3','Processor',[...bank,...gap,...control,...gap],[...bank,...gap,...control,...gap])
  add('J4','HDR',out,out,'right')
  add('J3','HDR',bank,bank,'bottom')
  const design={width:60,height:50,layers:4,parts}
  const previous=structuredClone(design)
  const layout=drivePlacement({pads},design)
  assert.deepEqual(layout.driveNets,out)
  assert.equal(layout.pos.U7[2],90)
  assert.ok(layout.pos.U7[0]>layout.pos.U3[0])
  assert.deepEqual(design,previous)
  parts[0].keepRotation=true
  assert.equal(drivePlacement({pads},design),undefined)
  parts[0].keepRotation=false
  parts[1].locked=true
  assert.equal(drivePlacement({pads},design),undefined)
})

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

test('sparse boards balance input, IC and LED without stretching the timing circuit', async () => {
  const { raw, design } = ne555Fixture()
  const large = { ...design, width: 72, height: 48, fixedSize: true }
  const layout = placeBoard(raw, large)
  assert.deepEqual([layout.width, layout.height], [72, 48])
  assert.deepEqual(layout.pos.U1.slice(0, 2), [0, 0])
  assert.ok(layout.pos.J1[0] < -28 && layout.pos.D1[0] > 24)
  assert.equal(layout.pos.R3[1], layout.pos.D1[1])
  assert.ok(Math.abs(layout.pos.R1[0]) < 8)
  const pos = layout.pads['C1.1'], vcc = layout.pads['U1.8']
  assert.ok(Math.hypot(pos.x - vcc.x, pos.y - vcc.y) < 3)
  await routeBoard(layout)
  const geometry = checkLayout(layout)
  assert.deepEqual(geometry.errors, [])
  const { aesthetics } = layoutReview(layout, large, geometry)
  assert.ok(aesthetics.centroidOffsetMm < 3)
  assert.ok(aesthetics.boardUtilization > 0.35)
  const compact = placeBoard(raw, { ...large, fixedSize: false })
  assert.ok(compact.width < 72 && compact.height < 48)
})

test('bypass assignments use distinct power pins even when all initial hints coincide', () => {
  const { raw, design } = lqfpHeaderFixture()
  const caps = ['C2', 'C3', 'C4']
  const pins = ['24', '36', '48']
  design.parts = design.parts.filter(p => p.ref === 'U1' || caps.includes(p.ref))
  design.width = 40
  design.height = 30
  for (const [i,ref] of caps.entries()) {
    Object.assign(design.parts.find(p => p.ref === ref),
      { x: -6, y: 4, near: 'U1', nearPin: pins[i], role: '100 nF' })
  }
  const { pads } = placeBoard(raw, design)
  for (const [i,ref] of caps.entries()) {
    const power = pads['U1.' + pins[i]]
    const bypass = pads[ref + '.1']
    assert.equal(bypass.net, power.net)
    assert.ok(Math.hypot(power.x - bypass.x, power.y - bypass.y) < 3, ref)
  }
})

test('model plans correct invalid bypass hints and retain requested dimensions and orientation', async t => {
  const {design} = ne555Fixture()
  fs.mkdirSync('tmp', {recursive:true})
  const workspace = fs.mkdtempSync(path.resolve('tmp/placement-model-'))
  t.after(() => safeCleanup(workspace))
  const catalog = design.parts.map(c => ({
    part: c.part, name: c.device, footprint: c.footprint,
    pins: Object.entries(c.pinNames).map(([pinNumber,pinName]) => ({pinNumber,pinName})),
  }))
  const parts = design.parts.map(({ref,part,role,pins}) => ({ref,part,role,pins}))
  Object.assign(parts.find(c => c.ref === 'J1'), {rotation:90,autoRotation:false})
  const bypass = parts.find(c => c.ref === 'C1')
  Object.assign(bypass, {near:'U1',nearPin:3})
  const corrected = structuredClone(parts)
  corrected.find(c => c.ref === 'C1').nearPin = 8
  const replies = [{queries:['NE555']}, {design:{parts}}, {design:{parts:corrected}}]
  const prompts = []
  const {design:plan} = await prepareDesign({
    workspace, target:'jlc', prompt:'画一块 72毫米 × 48毫米 的闪烁灯板',
    lookup:async () => catalog, client:async ({prompt}) => {
      prompts.push(prompt)
      return replies.shift()
    },
  })
  assert.equal(prompts.length, 2)
  assert.deepEqual([plan.width, plan.height, plan.fixedSize], [72, 48, true])
  assert.equal(Number(plan.parts.find(c => c.ref === 'C1').nearPin), 8)
  assert.equal(plan.parts.find(c => c.ref === 'J1').autoRotation, false)
})

test('fixed poses survive resizing and the layout cannot displace a locked part', () => {
  const {raw, design} = ne555Fixture()
  const cap = design.parts.find(p => p.ref === 'C1')
  const jack = design.parts.find(p => p.ref === 'J1')
  Object.assign(cap, {locked:true, near:'U1', nearPin:8, x:12.1, y:-8, rotation:90, autoCoord:false})
  Object.assign(jack, {fixed:true, x:-9.2, y:4.3, rotation:0, autoCoord:false})
  for (const attempt of [0, 1]) {
    const layout = placeBoard(raw, design, attempt)
    assert.deepEqual(layout.pos.C1, [12.1,-8,90])
    assert.deepEqual(layout.pos.J1, [-9.2,4.3,0])
  }
  Object.assign(cap, {x:jack.x, y:jack.y})
  assert.throws(() => placeBoard(raw, design), /锁定位置/)
})

test('multiple IC stages follow their signal ports, ignoring shared rails', async () => {
  const { raw, design } = ne555Fixture()
  const ic = design.parts.find(p => p.ref === 'U1')
  const port = design.parts.find(p => p.ref === 'J1')
  design.parts = [
    { ...ic, pins:{1:'GND', 2:'A', 3:'B', 4:'', 5:'', 6:'', 7:'', 8:'5V'} },
    { ...ic, ref:'U2', pins:{1:'GND', 2:'IN', 3:'A', 4:'', 5:'', 6:'', 7:'', 8:'5V'} },
    { ...ic, ref:'U3', pins:{1:'GND', 2:'B', 3:'OUT', 4:'', 5:'', 6:'', 7:'', 8:'5V'} },
    { ...port, edge:'left', pins:{1:'IN', 2:'GND'} },
    { ...port, ref:'J2', edge:'right', pins:{1:'OUT', 2:'GND'} },
  ]
  raw.pads.U2 = makeSop8Pads()
  raw.pads.U3 = makeSop8Pads()
  raw.pads.J2 = makeXh2PinPads()
  const layout = placeBoard(raw, {...design, width:80, height:40, fixedSize:true})
  assert.ok(layout.pos.U2[0] < -15 && layout.pos.U3[0] > 15)
  assert.equal(layout.pos.U1[0], 0)
  await routeBoard(layout)
  assert.deepEqual(checkLayout(layout).errors, [])
})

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
