import test from 'node:test'
import assert from 'node:assert/strict'
import {planPcb,reviewPcb,candidateMetrics} from '../core/agent/pcb-planner.js'
import {compareOrders,quoteKey} from '../core/agent/hand-cost.js'
import {createSkillRegistry} from '../core/ecosystem/skills.js'
import {sourceLedger,guidanceFor} from '../core/ecosystem/pcb-knowledge.js'
import path from 'node:path'

function fixture(){
  const design={layers:4,parts:[
    {ref:'U1',device:'TB6612FNG',part:'C1',footprint:'SSOP',pins:{1:'LEFT',2:'BAT',3:'GND'},pinNames:{1:'AO1',2:'VM1',3:'PGND1'}},
    ...['R1','R2'].map(ref=>({ref,part:'C2',pins:{1:'LEFT',2:'GND'}}))]}
  const plan=planPcb(design,'input')
  const board={components:design.parts.map(p=>({...p,layer:'TOP',footprintLabel:p.footprint||'0603'})),
    pads:design.parts.flatMap(p=>Object.entries(p.pins).map(([num,net])=>({num,ref:p.ref,net,w:1,h:1,x:+num,y:2,drill:num==='3'?1:0}))),
    tracks:[.3,.18,.18].map((width,i)=>({index:i,layer:'TOP',net:'BAT',width,x1:i,y1:0,x2:i+1,y2:0})),
    vias:[{net:'BAT',drill:.3}]}
  const report={schHash:'s',pcbHash:'p',readback:true,ercErrorCount:0,drcCount:0,ratlineCount:0,geometry:{opens:0,review:{bypass:[]}}}
  const layout={width:40,height:30,footprints:{}}
  const review=reviewPcb(plan,design,layout,board,report,board)
  return {plan,design,board,report,layout,review}
}
test('design planning includes traceable guidance and respects skill switch',()=>{
  const registry=createSkillRegistry({builtinDir:path.resolve('skills'),projectsRoot:path.resolve('tmp'),dataDir:path.resolve('tmp')})
  const {knowledge}=registry.match({design:true,prompt:'STM32 控制器'})
  assert.ok(knowledge.matched.includes('pcb-layout-review'))
  assert.ok(sourceLedger(knowledge).some(r=>r.id==='LOOP'&&r.url.startsWith('https://wiki.lceda.cn/')))
  assert.ok(guidanceFor(knowledge,'manufacture').lines.some(l=>l.includes('BATCH')))
  assert.ok(!registry.match({prompt:'普通问题'}).knowledge.matched.includes('pcb-layout-review'))
})
test('pin-based feed, separate narrow segments, hand assembly and footprint conflicts',()=>{
  const {review,plan,design,layout,board,report}=fixture()
  assert.equal(review.nativeOk,true)
  assert.equal(review.work.smd,6)
  assert.equal(review.work.through,1)
  assert.equal(review.work.bom.length,2)
  assert.equal(review.routes.find(r=>r.net==='BAT').narrowTotalMm,2)
  assert.equal(candidateMetrics(review).minFeedMm,.18)
  assert.equal(review.process.copperOz,null)
  const source=structuredClone(board)
  source.components[0].footprintLabel='QFN'
  assert.deepEqual(reviewPcb(plan,design,layout,board,report,source).work.missing,['U1'])
})
function priced(){
  const {review}=fixture()
  const rows=[{...review,id:'L1',binding:'a',access:[{gapMm:1}]},{...review,id:'L2',binding:'b',access:[{gapMm:2}]}]
  const opts={date:'2026-12-21',process:'4L fixture',batch:5,motors:Array(2).fill({voltage:5,rated:1,stall:2}),parts:{C1:{stock:5},C2:{stock:1,spare:2,moq:12,pack:5,unit:.125}},
    fixed:{shipping:10,modules:0,consumables:1,tax:0},boards:{L1:20,L2:20},
    approval:Object.fromEntries(rows.map(r=>[r.id,{binding:r.binding,evidence:'fixture',items:r.pending.map(()=>true)}]))}
  opts.key=quoteKey(rows,opts)
  return {rows,opts}
}
test('5 boards aggregate BOM, stock, spare, MOQ, package rounding, shipping once and hand access tie',()=>{
  const {rows,opts}=priced()
  const {ranking,rows:[a]}=compareOrders(rows,opts)
  assert.equal(a.lines[0].buy,0)
  assert.equal(a.lines[1].usage,10)
  assert.equal(a.lines[1].buy,15)
  assert.equal(a.lines[1].left,4)
  assert.equal(a.totalFen,3288)
  assert.deepEqual(ranking,['L2','L1'])
  opts.boards.L1=18
  assert.deepEqual(compareOrders(rows,opts).ranking,['L1','L2'])
})
test('refuse ranking on unknowns, stale or mixed designs, unverified boards and unreviewed constraints',()=>{
  for(const change of [
    (r,o)=>delete o.parts.C2.unit,(r,o)=>delete o.parts.C1.stock,(r,o)=>delete o.fixed.tax,
    (r,o)=>o.approval.L1.items.pop(),(r,o)=>o.approval.L2.evidence='',r=>r[1].nativeOk=false,r=>r[1].schHash='different',
    r=>r[1].work.missing.push('U1'),r=>r[1].work={...r[1].work,bom:[{...r[1].work.bom[0],footprint:'different'}]}
  ]){
    const {rows,opts}=priced()
    change(rows,opts)
    assert.deepEqual(compareOrders(rows,opts).ranking,[])
  }
  const {rows,opts}=priced()
  for(const patch of [{batch:10},{process:'changed'},{date:'2026-12-22'},{batch:1.5},{batch:-1}])
    assert.throws(()=>compareOrders(rows,{...opts,...patch}))
  rows[1].binding='other'
  assert.throws(()=>compareOrders(rows,opts))
  assert.equal(compareOrders(rows,{batch:10}).rows[0].count,30)
  assert.equal(compareOrders(rows).rows[0].totalFen,null)
})
test('motor evidence is required even with fully priced BOM and all manual checks',()=>{
  const {rows,opts}=priced()
  opts.motors=[]
  opts.key=quoteKey(rows,opts)
  const result=compareOrders(rows,opts)
  assert.deepEqual(result.ranking,[])
  assert.ok(result.rows.every(r=>r.totalFen===3288&&!r.eligible))
  assert.throws(()=>compareOrders(rows,{...opts,motors:[{voltage:1,rated:2,stall:1}]}))
  assert.throws(()=>compareOrders(rows,{...opts,motors:[{voltage:1,rated:1,stall:2}]}))
})
test('stock covers the full order without a price and orders reject negative or fractional quantities',()=>{
  const {rows,opts}=priced()
  opts.parts.C2={stock:10}
  assert.equal(compareOrders(rows,opts).rows[0].totalFen,3100)
  for(const spec of [{stock:1.5},{stock:-1},{stock:0,moq:0},{stock:0,pack:-1},{unit:-1}]){
    opts.parts.C2=spec
    assert.throws(()=>compareOrders(rows,opts))
  }
})
import {budgetPolicy} from '../core/ecosystem/hand-budget.js'
test('skill budget uses only the declared block, never prompt amounts or disabled skills',()=>{
  const doc=(batch,totalCny)=>'说明 50 元\n```circuilab-budget\n'+JSON.stringify({batch,totalCny,currency:'CNY',assembly:'hand'})+'\n```'
  const base={id:'pcb-layout-review',builtin:true,content:doc(5,null)}
  const local={id:'pcb-hand-budget',builtin:false,content:doc(8,165.35)}
  assert.equal(budgetPolicy([base]).limitFen,null)
  assert.equal(budgetPolicy([base,local]).limitFen,16535)
  assert.equal(budgetPolicy([base,{...local,enabled:false}]).batch,5)
  assert.equal(budgetPolicy([{...base,enabled:false},local]),null)
  for(const content of [doc(-1,1),doc(1,-2),doc(5,0.231),doc(1,20)+'\n'+doc(2,10),'预算 100'])
    assert.ok(budgetPolicy([base,{...local,content}]).error)
})
test('budget sensitivity, unknowns and changed quantity are independent of technical eligibility',()=>{
  const {rows,opts}=priced()
  const budget={batch:5,limitFen:3288}
  opts.key=quoteKey(rows,opts,budget)
  const run=()=>compareOrders(rows,opts,budget).rows[0]
  assert.equal(run().budgetStatus,'within')
  assert.equal(run().balanceFen,0)
  delete opts.fixed.tax
  assert.equal(run().budgetStatus,'unknown')
  opts.fixed.shipping=50
  assert.equal(run().budgetStatus,'over')
  assert.equal(run().eligible,false)
  assert.throws(()=>compareOrders(rows,opts,{...budget,limitFen:4000}))
  assert.equal(compareOrders(rows,{batch:10},budget).rows[0].budgetStatus,'different-batch')
  assert.equal(compareOrders(rows,{},budget).rows[0].totalFen,null)
  assert.equal(compareOrders(rows,{},{error:'invalid'}).rows[0].budgetStatus,'invalid')
})
