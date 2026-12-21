import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import {safeCleanup} from '../core/runtime/project-store.js'
import {caseKey,routingExperience,listLessons,revokeLesson} from '../core/eda/auto-board/experience.js'
import {rankPassed,explainChoice} from '../core/eda/auto-board/comparison.js'
import {checkLocks,lockPlacement} from '../core/eda/auto-board/placement-handoff.js'
import {nearbyRoute} from '../core/eda/auto-board/router.js'
import {placementDraft} from '../web/js/placement-draft.js'

const design={layers:2,parts:[{ref:'A',pins:{1:'private'}},{ref:'J',edge:'left'},{ref:'L',locked:true,x:3,y:0}]}
const editor={width:20,height:12,parts:design.parts.map((p,i)=>({...p,x:[0,-8,3][i],y:0,rotation:0})),
  pads:[{id:'A.1',ref:'A',x:1,y:0,w:1,h:2,net:'private'}]}
test('layout gestures use board axes and constrain an edge connector',()=>{
  const d=placementDraft(editor)
  d.down({x:0,y:0,px:20});d.move({x:.29,y:.04});d.end(false);d.lock(true)
  const [pad]=d.image.pads
  assert.deepEqual([pad.x,pad.y,pad.w,pad.h],[.25,1,2,1])
  d.down({x:-8,y:0,px:20});d.move({x:-5,y:1.1},true);d.end(false)
  const next=lockPlacement(design,editor,d.moves)
  assert.deepEqual(next.parts.map(c=>[c.x,c.y,c.rotation]),[[.25,0,90],[-8,1.1,0],[3,0,0]])
  assert.ok(next.parts.every(c=>c.fixed))
  assert.deepEqual(next.parts[0].pins,design.parts[0].pins)
  assert.throws(()=>checkLocks(next,{A:[0,0,90]}))
  assert.equal(design.parts[0].x,undefined)
})
test('reject entire placement with forged pins, wrong axis, duplicate, arbitrary rotation, locked or out-of-bounds ref',()=>{
  const a={ref:'A',x:1,y:2,rotation:90}
  for(const x of [a,{ref:'L'},{ref:'J',x:-7},{ref:'X'},{pins:{}},{rotation:60},{x:50},{x:NaN}]){
    const b={...a,...x}
    assert.throws(()=>lockPlacement(design,editor,x===a?[a,b]:[b]))
  }
})
test('a local reroute never selects a pair, clock, pad or protected copper',()=>{
  const names=['PA1','PA2','PA3','PA4','PA5','GND','VM','VBUS','PA6']
  const plan=names.map(net=>({net,paths:[{locked:net==='PA3',manual:net==='PA4'}],vias:[]}))
  const obstacle=names.map(net=>({net,kind:net==='PA5'?'pad':'track'}))
  assert.equal(nearbyRoute(plan,obstacle,new Set(['PA1']),n=>n==='PA2'),plan.at(-1))
})
function candidate(id,minMm,crossings,cost){
  return {id,attempt:0,strategy:id==='L1'?'compact':'channels',passed:true,readback:true,erc:0,drcCount:0,ratlineCount:0,opens:0,
    preflight:{missing:0},engineering:{rails:[{net:'private',minMm}],crossings},inputHash:'x',sha:'b'.repeat(64),cost,lengthMm:cost,viaCount:cost}
}
const a=candidate('L1',.18,0,30),b=candidate('L2',.22,3,50)
test('choose against a critical bottleneck even at higher cost and disclose tradeoffs',()=>{
  const rows=rankPassed([a,b,{...a,drcCount:1},{...b,readback:false}])
  assert.deepEqual(rows,[b,a])
  assert.match(explainChoice(b,rows),/0.18→0.22.*过孔 \+20/)
  assert.equal(rankPassed([b,{...a,engineering:{...b.engineering,crossings:1}}])[0].id,'L1')
})
test('experience requires comparative native evidence, expires, matches constraints and suspends after failure',t=>{
  fs.mkdirSync('tmp',{recursive:true})
  const dir=fs.mkdtempSync(path.resolve('tmp/learn-'))
  t.after(()=>safeCleanup(dir))
  const key=caseKey(design,editor)
  const rows=[a,b].map(r=>({placementSummary:{selected:r.strategy}}))
  const first=routingExperience(dir,key)
  first.record([a,{...b,erc:1}])
  assert.deepEqual(fs.readdirSync(dir),[])
  first.record([a,b])
  assert.doesNotMatch(fs.readFileSync(path.join(dir,'routing-experience.json'),'utf8'),/private|pins|coordinates/)
  const learned=routingExperience(dir,key)
  const [lesson]=listLessons(dir)
  assert.deepEqual(lesson.trials,['PASSED','PASSED'])
  assert.equal(revokeLesson(dir,{...lesson,time:lesson.time-1}),false)
  assert.equal(learned.order(rows)[0],rows[1])
  assert.equal(routingExperience(dir,key,false).order(rows)[0],rows[0])
  assert.equal(routingExperience(dir,key,true,Date.now()+31*86400000).order(rows)[0],rows[0])
  for(const other of [{...design,layers:4},{...design,parts:[{ref:'A',x:1,fixed:true}]}])
    assert.equal(routingExperience(dir,caseKey(other,editor)).order(rows)[0],rows[0])
  assert.notEqual(caseKey(design,{pads:[{...editor.pads[0],w:4}]}),key)
  learned.record([a,{...b,passed:false}])
  assert.equal(listLessons(dir)[0].state,'suspended')
  assert.ok(revokeLesson(dir,lesson))
  first.record([a,b])
  assert.equal(listLessons(dir)[0].state,'revoked')
  assert.deepEqual(learned.order(rows),rows)
  assert.equal(routingExperience(dir,key).order(rows)[0],rows[0])
})
