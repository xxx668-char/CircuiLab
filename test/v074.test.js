import test from 'node:test'
import assert from 'node:assert/strict'
import {designArgs} from '../scripts/circuilab.mjs'
import {requirements,verifyRequest} from '../core/eda/auto-board/circuit-ir.js'
import {routePolicy} from '../core/eda/auto-board/router.js'
import {dualRowPlan} from '../core/eda/auto-board/placement.js'

const request=requirements('画一块DIP40引脚的STM32F103C8T6最小系统板')
const catalogue=[{part:'mcu',name:'STM32F103C8T6',pins:[]},{part:'C50981',pins:[]}]
const header=(ref,n=20)=>({ref,part:'C50981',footprint:'HDR-TH_20P-P2.54-V-M-1',
  pins:Object.fromEntries(Array.from({length:n},(_,i)=>[i+1,'']))})
const design=(...headers)=>({width:56,height:21,parts:[{ref:'U1',part:'mcu',footprint:'LQFP-48',device:'STM32F103C8T6'},...headers]})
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
    lookup:async queries=>{calls.push(queries);return catalogue},client:async()=>({queries:['C50981']}),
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
