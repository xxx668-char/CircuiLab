import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import {createTaskScheduler} from '../core/runtime/task-scheduler.js'
import {safeCleanup} from '../core/runtime/project-store.js'
import {retryCatalogRead} from '../core/eda/jlc-bridge.js'
test('catalog retries truncated JSON and timeout only within a fixed budget',async()=>{
  const wait=async()=>{}
  const errors=['Unexpected end of JSON input','REQUEST_TIMEOUT']
  assert.equal(await retryCatalogRead(async i=>{if(i<2)throw Error(errors[i]);return 42},{wait}),42)
  let n=0
  await assert.rejects(retryCatalogRead(()=>{n++;throw Error('DEVICE_NOT_FOUND')},{wait}),/DEVICE_NOT_FOUND/)
  assert.equal(n,1)
  n=0
  await assert.rejects(retryCatalogRead(()=>{n++;throw Error('REQUEST_TIMEOUT')},{wait}))
  assert.equal(n,3)
  const ctrl=new AbortController()
  await assert.rejects(retryCatalogRead(()=>{ctrl.abort();throw Error('REQUEST_TIMEOUT')},{signal:ctrl.signal,wait}),{name:'AbortError'})
})
function scheduler(t){
  fs.mkdirSync('tmp',{recursive:true})
  const dataDir=fs.mkdtempSync(path.resolve('tmp/interrupt-'))
  t.after(()=>safeCleanup(dataDir))
  return createTaskScheduler({dataDir,maxConcurrent:1})
}
for(const action of ['continue','cancel','steer'])test('design checkpoint releases slot and can '+action,{timeout:3500},async t=>{
  const tasks=scheduler(t),paused=Promise.withResolvers(),ready=Promise.withResolvers(),gate=Promise.withResolvers()
  let count=0
  const {id,done,workspaceDir}=tasks.start({mode:'design',canSteer:action==='steer'},async ctx=>{
    count++
    if(count===1){
      fs.mkdirSync(path.join(ctx.revisionDir,'board'))
      ready.resolve()
      await gate.promise
      await ctx.checkpoint('已布局')
    }
    if(action==='steer')assert.equal(ctx.note,'增加指示灯')
    return {summary:'ok'}
  })
  tasks.subscribe(id,event=>{if(event.type==='paused')paused.resolve()})
  await ready.promise
  assert.equal(tasks.pause(id),true)
  assert.equal(tasks.pause(id),false)
  gate.resolve()
  await paused.promise
  assert.equal(tasks.get(id).status,'paused')
  assert.equal(tasks.isBusy(workspaceDir),true)
  const other=tasks.start({mode:'read'},async()=>({summary:'ok'}))
  assert.equal((await other.done).status,'completed')
  assert.equal(tasks.pause(other.id),false)
  if(action==='cancel')tasks.cancel(id)
  else{
    if(action==='continue')assert.throws(()=>tasks.approve(id,{note:'x'}))
    assert.ok(tasks.approve(id,{note:action==='steer'?'增加指示灯':''}))
    assert.equal(tasks.approve(id),false)
  }
  assert.equal((await done).status,action==='cancel'?'cancelled':'completed')
  assert.equal(count,action==='steer'?2:1)
  assert.equal(tasks.isBusy(workspaceDir),false)
  if(action==='steer')assert.ok(fs.readdirSync(path.join(workspaceDir,'revisions','rev-001')).some(f=>f.startsWith('draft-')))
})

import {tidyRoutes,layoutReview} from '../core/eda/auto-board/layout-review.js'
function circuit(){
  const line=(a,b)=>({a,b,net:'SIG',width:0.2,layer:1})
  return {width:25,height:20,pads:{},vias:[],paths:[line([0,0],[1,1]),line([1,1],[2,1]),line([2,1],[3,0])]}
}
test('route cleanup removes a dogleg without changing the terminals',()=>{
  const model=circuit()
  assert.deepEqual(tidyRoutes(model),{removed:2,savedMm:0.828})
  assert.deepEqual(model.paths[0].a,[0,0])
  assert.deepEqual(model.paths[0].b,[3,0])
})
test('width transitions, branches, matched pairs, locked tracks, pads and via anchors stay intact',()=>{
  for(const mutate of [
    m=>m.paths[1].width=0.24,
    m=>m.paths[1].locked=true,
    m=>m.paths[1].layer=2,
    m=>m.paths.push({...m.paths[0],a:[1,1],b:[1,2]}),
    m=>m.diffPairs=[{pos:'SIG',neg:'SIG_N'}],
    m=>m.pads.x={ref:'J1',id:'J1.1',x:1.5,y:0,w:0.3,h:0.3,net:'OTHER'},
    m=>m.vias=[{net:'SIG',diam:0.5,x:1,y:1}],
  ]){
    const model=circuit()
    mutate(model)
    const original=structuredClone(model)
    assert.equal(tidyRoutes(model).removed,0)
    assert.deepEqual(model,original)
  }
})
test('bypass hints require a ground connection and separate missing library data',()=>{
  const layout=circuit()
  layout.pads={'U1.1':{id:'U1.1',net:'VDD',x:0,y:0},a:{ref:'C1',x:1,y:0,net:'VDD'},
    b:{ref:'C2',x:3,y:4,net:'VDD'},g:{ref:'C2',net:'GND'}}
  const review=layoutReview(layout,{parts:[{ref:'U1',pinNames:{1:'VDD'}}]},{clearanceMm:100},[{heightMm:1},{has3DModel:true}])
  assert.equal(review.bypass[0].ref,'C2')
  assert.equal(review.bypass[0].mm,5)
  assert.equal(review.warnings.length,1)
  assert.equal(review.knownHeights,1)
  assert.equal(review.modelLinks,1)
  assert.equal(review.minGapMm,null)
})

import {partEvidence} from '../core/eda/auto-board/part-evidence.js'
test('PDF index requires exact manufacturer part and reports missing pad numbers',()=>{
  const [row]=partEvidence([{ref:'U1',manufacturerPart:'STM32F103C8T6',pins:[{pinNumber:1},{pinNumber:2}],previewPads:[{num:'1'}]}],
    [{name:'family.pdf',textExtracted:true,detectedParts:['STM32']},
    {name:'scan.pdf',textExtracted:false,detectedParts:['STM32F103C8T6']},
    {name:'sheet.pdf',sha256:'abc',textExtracted:true,detectedParts:['stm32f103c8t6']}])
  assert.deepEqual(row.documents,[{name:'sheet.pdf',sha256:'abc'}])
  assert.deepEqual(row.missing,['2'])
})
test('interrupted planning is recovered as text, with secrets removed and no job replay',async t=>{
  const dataDir=fs.mkdtempSync(path.resolve('tmp/restart-'))
  t.after(()=>safeCleanup(dataDir))
  const tasks=createTaskScheduler({dataDir})
  const {id,done}=tasks.start({mode:'design',canSteer:true,request:'LED test-credential'},async()=>({summary:'ok'}),['test-credential'])
  const restart=createTaskScheduler({dataDir})
  const row=restart.get(id)
  assert.match(row.retryPrompt,/LED/)
  assert.doesNotMatch(JSON.stringify(row),/test-credential/)
  assert.equal(row.status,'failed')
  assert.equal(restart.isBusy(row.workspaceDir),false)
  assert.equal(restart.approve(id),false)
  assert.equal((await done).status,'completed')
  assert.equal(createTaskScheduler({dataDir}).get(id).retryPrompt,undefined)
})
