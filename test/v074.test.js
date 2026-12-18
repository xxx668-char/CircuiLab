import test from 'node:test'
import assert from 'node:assert/strict'
import {designArgs} from '../scripts/circuilab.mjs'
import {requirements,verifyRequest} from '../core/eda/auto-board/circuit-ir.js'
import {routePolicy} from '../core/eda/auto-board/router.js'
import {dualRowPlan} from '../core/eda/auto-board/placement.js'
import {checkDip40Pads,inspectDip40Board} from '../core/eda/auto-board/package-fit.js'
import {runEngineeringTask} from '../server/engineering.js'
import {parseEpcb2} from '../core/eda/board-loader.js'

const request=requirements('画一块DIP40引脚的STM32F103C8T6最小系统板')
const mcuPinNames=[
  'VBAT','PC13-TAMPER-RTC','PC14-OSC32_IN','PC15-OSC32_OUT','PD0-OSC_IN','PD1-OSC_OUT','NRST','VSSA','VDDA','PA0-WKUP','PA1','PA2',
  'PA3','PA4','PA5','PA6','PA7','PB0','PB1','PB2','PB10','PB11','VSS_1','VDD_1',
  'PB12','PB13','PB14','PB15','PA8','PA9','PA10','PA11','PA12','PA13','VSS_2','VDD_2',
  'PA14','PA15','PB3','PB4','PB5','PB6','PB7','BOOT0','PB8','PB9','VSS_3','VDD_3'
]
const catalogue=[{part:'mcu',name:'STM32F103C8T6',footprint:'LQFP-48(7x7)',
  pins:mcuPinNames.map((pinName,i)=>({pinNumber:String(i+1),pinName}))},{part:'C50981',pins:[]}]
const header=(ref,n=20)=>({ref,part:'C50981',footprint:'HDR-TH_20P-P2.54-V-M-1',
  pins:Object.fromEntries(Array.from({length:n},(_,i)=>[i+1,'']))})
const design=(...headers)=>({width:56,height:21,parts:[{ref:'U1',part:'mcu',footprint:'LQFP-48',device:'STM32F103C8T6',pins:Object.fromEntries(mcuPinNames.map((_,i)=>[i+1,'']))},...headers]})
test('DIP40 on a blank MCU design catches both failed connector arrangements before drawing',()=>{
  assert.equal(request.dip40,true)
  assert.ok(!requirements('DIP400 STM32F103C8T6').dip40)
  assert.ok(!requirements('DIP40 8051').dip40)
  for(const d of [design({...header('J1',40),footprint:'HDR-SMD_40P'}),design(...[1,2,3,4].map(i=>header('J'+i,10))),
    design(header('J1'),{...header('J2'),locked:true})])assert.throws(()=>verifyRequest(d,catalogue,request),/DIP40/)
  const d=design(header('J1'),header('J2'))
  verifyRequest(d,catalogue,request)
  assert.deepEqual(dualRowPlan(d).parts.map(p=>p.y),[undefined,-7.62,7.62])
  assert.deepEqual(dualRowPlan(d).rows,['J1','J2'])
})
test('DIP40 changes route costs across retries without relaxing reserved clearance',()=>{
  assert.equal(new Set([0,1,2,3].map(i=>routePolicy({dualRow:true},i).via)).size,4)
  assert.equal(routePolicy({dualRow:true,diffPairs:[{}]},0).via,7)
  assert.equal(routePolicy({dualRow:true,onlyNet:'PB11'},0).via,7)
})
test('AI CLI can only create independent designs using saved profile IDs',()=>{
  const rows=[{provider:'deepseek',id:'ds',active:false,apiKey:'private'},{provider:'agy',id:'a',active:true}]
  const cmd=['--provider','deepseek','--layers','2','--show','--prompt','new']
  const opts=designArgs(cmd,rows)
  assert.equal(opts.profileId,'ds')
  assert.equal(opts.continueInWorkspace,false)
  assert.equal(opts.showOnCanvas,true)
  assert.equal(opts.roleRouting.fallbackProfileId,'')
  assert.ok(!JSON.stringify(opts).includes('private'))
  for(const extra of [['--workspace','x'],['--apiKey','x'],['--layers','3'],['--provider','unknown']])
    assert.throws(()=>designArgs([...cmd,...extra],rows))
})

import {prepareDesign} from '../core/eda/auto-board/index.js'
import {safeCleanup} from '../core/runtime/project-store.js'
import fs from 'node:fs'
import path from 'node:path'

test('identical catalogue requests are deduplicated and the model must produce connections',async t=>{
  const workspace=fs.mkdtempSync(path.resolve('tmp/dip-test-'))
  t.after(()=>safeCleanup(workspace))
  const calls=[],events=[]
  await assert.rejects(prepareDesign({workspace,prompt:'DIP40 STM32F103C8T6',
    lookup:async queries=>{calls.push(queries);return structuredClone(catalogue)},client:async()=>({queries:['C50981']}),
    emit:(type,data)=>events.push(data.steps?.[0]?.label)}),/未生成接线/)
  assert.equal(calls.length,1)
  assert.ok(calls[0].includes('2.54-1*20P直针'))
  assert.ok(events.some(s=>s.includes('逐脚分配')))
})

import {sheetLayout} from '../core/eda/auto-board/sheet.js'

test('sheet grows with real symbol sizes, keeps nets intact and separates functional blocks',()=>{
  const symbol=(part,w,n)=>({part,bounds:{minX:-w,maxX:w,minY:-n*2.5,maxY:n*2.5},
    pins:Array.from({length:n},(_,i)=>({pinNumber:String(i+1),side:i%2?'right':'left',x:i%2?w:-w,y:n===2?0:Math.floor(i/2)*10-n*2.5}))})
  const library=[symbol('cpu',90,48),symbol('passive',20,2),symbol('connector',40,20)]
  const parts=[1,3,5,3,2].flatMap((count,g)=>Array.from({length:count},(_,i)=>{
    const {part,pins}=library[g===0?0:g===4?2:1]
    return {ref:'X'+g+i,group:'Block'+g,part,role:'dev',pins:Object.fromEntries(pins.map((p,j)=>[p.pinNumber,'N'+g+i+j]))}
  }))
  const small=sheetLayout({parts:parts.slice(0,1)},library)
  const {width,height,cells,sections}=sheetLayout({parts},library)
  assert.ok(width>height && width*height>small.width*small.height)
  assert.equal(cells.length,14)
  assert.equal(sections.length,5)
  for(const c of cells)assert.deepEqual(Object.fromEntries(c.pins.map(p=>[p.pinNumber,p.net])),parts.find(p=>p.ref===c.ref).pins)
  for(const [i,a] of sections.entries()){
    assert.ok(a.x>=0&&a.y>=0&&a.x+a.w<=width&&a.y+a.h<=height)
    for(const b of sections.slice(i+1))assert.ok(a.x+a.w<=b.x||b.x+b.w<=a.x||a.y+a.h<=b.y||b.y+b.h<=a.y)
  }
})

test('exact STM32 package, pin identity and alternate functions are checked independently',()=>{
  const valid=()=>design(header('J1'),header('J2'))
  const changed=structuredClone(catalogue)
  changed[0].footprint='DIP-48'
  assert.throws(()=>verifyRequest(valid(),changed,request),/LQFP-48/)
  const swapped=structuredClone(catalogue)
  swapped[0].pins[33].pinName='PA14'
  assert.throws(()=>verifyRequest(valid(),swapped,request),/U1\.34.*PA13/)
  const d=valid()
  d.parts[0].pins[37]='SWDIO'
  assert.throws(()=>verifyRequest(d,catalogue,request),/U1\.37.*SWDIO.*U1\.34/)
  assert.deepEqual(valid().parts.map(p=>p.ref),['U1','J1','J2'])
  assert.ok(requirements('STM32F103C8T6 双排直插40针').dip40)
  assert.throws(()=>verifyRequest(valid(),catalogue,requirements('STM32F103C8T6 DIP40 排距 20.32 mm')),/15\.24.*20\.32/)
})

function fittedBoard(){
  const d=design(header('J1'),header('J2'))
  verifyRequest(d,catalogue,request)
  const sides=[
    i=>[-4.25,2.75-i*.5],
    i=>[-2.75+i*.5,-4.25],
    i=>[4.25,-2.75+i*.5],
    i=>[2.75-i*.5,4.25],
  ]
  const pads=sides.flatMap((coords,k)=>Array.from({length:12},(_,i)=>{
    const [x,y]=coords(i),num=k*12+i+1
    return {ref:'U1',num,x,y,w:.27,h:1.5,drill:0,layer:'TOP',net:num===34?'SWDIO':''}
  }))
  for(const [side,ref] of d.moduleFit.rows.entries()){
    for(let i=0;i<20;i++)pads.push({ref,num:i+1,x:(side?-1:1)*(i-9.5)*2.54,y:side?-7.62:7.62,
      w:1.8,h:1.8,drill:1.2,plated:true,layer:'ALL',net:side===0&&i===0?'SWDIO':''})
  }
  // Convert the above vendor-style model (+Y up) to the board view (+Y down).
  // The header coordinates already use board-view Y.
  for(const p of pads.slice(0,48))p.y=-p.y
  return {...d,board:{pads,components:d.parts.map(p=>({ref:p.ref,value:p.device,footprint:p.footprint,part:p.part}))}}
}

test('physical board audit catches fake or rotated holes, row offsets, and mirrored MCU pads',()=>{
  const d=fittedBoard()
  const report=checkDip40Pads(d.moduleFit,d.board.pads)
  assert.equal(report.rowSpacingMm,15.24)
  assert.equal(report.mcuPitchMm,.5)
  assert.deepEqual(report.rows[0].pins[0].mcuPins,[{pad:34,signal:'PA13'}])
  assert.deepEqual(inspectDip40Board(d.board),report)
  for(const [change,message] of [
    [rows=>{rows[48].drill=0},/J1\.1.*金属化通孔/],
    [rows=>{rows[48].drill=.2},/J1\.1.*0\.2 mm.*1\.2 mm/],
    [rows=>{rows[48].plated=false},/J1\.1.*金属化通孔/],
    [rows=>{rows[48].slot=true},/J1\.1.*金属化通孔/],
    [rows=>{rows[49].x+=.2},/J1\.2.*脚距/],
    [rows=>{for(const p of rows.slice(68))p.y-=1},/排距/],
    [rows=>{for(const p of rows.slice(48))p.y=-p.y},/镜像/],
    [rows=>{for(const p of rows.slice(0,48))p.x=-p.x},/旋向/],
  ]){
    const pads=structuredClone(d.board.pads);change(pads)
    assert.throws(()=>checkDip40Pads(d.moduleFit,pads),message)
  }
})

test('read-only workbench reports a physical mismatch on an existing board',async()=>{
  const {board}=fittedBoard()
  const events=[],ctx={emit:(type,detail)=>events.push({type,detail})}
  const opts={mode:'read',prompt:'核对 STM32F103C8T6 DIP40 实物脚位'}
  const pass=await runEngineeringTask(ctx,{board},opts)
  assert.equal(pass.physicalFit.ok,true)
  board.pads[48].layer='TOP'
  const fail=await runEngineeringTask(ctx,{board},opts)
  assert.equal(fail.physicalFit.ok,false)
  assert.match(fail.summary,/J1\.1.*金属化通孔/)
  assert.ok(events.some(e=>e.detail.steps.some(s=>s.node==='physical')))
})

test('raw KiCad model response cannot bypass the DIP40 schematic and footprint checks',async()=>{
  await assert.rejects(prepareDesign({prompt:'STM32F103C8T6 DIP40',target:'kicad',
    client:async()=>({pcb:'arbitrary',schematic:'arbitrary'})}),/DIP40 需要结构化设计/)
})

test('native board reads actual supplier and manufacturer names from embedded device library',()=>{
  const row=(type,id,data)=>JSON.stringify({type,id})+'||'+JSON.stringify(data)+'|'
  const lines=[
    row('DOCHEAD','device',{docType:'DEVICE',uuid:'cpu-device'}),
    row('META','device-meta',{attributes:{'Manufacturer Part':'STM32F103C8T6','Supplier Part':'C8734'}}),
    row('DOCHEAD','pcb',{docType:'PCB',uuid:'test-board'}),
    row('POLY','outline',{layerId:11,path:[0,0,'L',1000,0,1000,-1000,0,-1000,0,0]}),
    row('ATTR','ref',{parentId:'cpu',key:'Designator',value:'U1'}),
    row('ATTR','dev',{parentId:'cpu',key:'Device',value:'cpu-device'}),
    row('ATTR','value',{parentId:'cpu',key:'Name',value:'={Manufacturer Part}'}),
    row('COMPONENT','cpu',{x:400,y:-500,layerId:1}),
  ]
  const [component]=parseEpcb2(lines.join('\n')).components
  assert.equal(component.ref,'U1')
  assert.equal(component.manufacturerPart,'STM32F103C8T6')
  assert.equal(component.part,'C8734')
})
