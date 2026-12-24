import test from 'node:test'
import assert from 'node:assert/strict'
import {chooseLayout,assessPlacement,placementSpace} from '../core/eda/auto-board/layout-candidates.js'
import {dualRowPlan} from '../core/eda/auto-board/placement.js'
import {checkLayout} from '../core/eda/auto-board/measure.js'
import {routeBoard} from '../core/eda/auto-board/router.js'
import {requirements} from '../core/eda/auto-board/circuit-ir.js'
import {retryOutline} from '../core/eda/auto-board/index.js'
import {shortlist,rankPassed} from '../core/eda/auto-board/comparison.js'
import {reviewEvidence} from '../core/eda/auto-board/review-evidence.js'

test('bypass evidence identifies the actual pad, threshold and rejected alternative',()=>{
  const pad={pin:'U2.1',ref:'C2',net:'5V',mm:3.953}
  const result=reviewEvidence({review:{bypass:[pad,{...pad,mm:null}]},
    placement:{candidates:[{strategy:'bypass',rejected:'时钟连线估长增加'}]}})
  assert.equal(result.checks[0].actual,3.953)
  assert.equal(result.checks[0].target,'U2.1')
  assert.equal(result.checks[0].status,'review')
  assert.equal(result.checks[0].trial[0].reason,'时钟连线估长增加')
  assert.equal(result.checks[1].status,'unknown')
})

test('candidate budgets and gate selection are shared, duplicate layouts are not retries',()=>{
  for(let n=0;n<=5;n++){
    const q=shortlist(Array.from({length:n},(_,i)=>({pos:[i]})).flatMap(x=>[x,x]),'bound')
    const ids=[]
    while(q.pending){
      const job=q.next()
      ids.push(job.id)
      q.retry(job,{})
    }
    assert.equal(new Set(ids).size,Math.min(n,3))
    assert.equal(ids.length,n?Math.min(n,3)+3:0)
  }
  const good={id:'L2',cost:50,passed:true,readback:true,erc:0,drcCount:0,ratlineCount:0,opens:0}
  assert.deepEqual(rankPassed([{...good,erc:1},{...good,opens:1},{...good,passed:false},good,{...good,readback:false}]),[good])
  const {original,design}=circuit()
  for(const policy of ['balanced','quality','compact','compare']){
    let ranked
    const layout=chooseLayout(original,design,0,{},{policy,onRanked:rows=>ranked=rows})
    assert.equal(ranked[0],layout)
    assert.ok(layout.placementSummary.rounds<=2)
    assert.ok(ranked.length<=(policy==='compare'?3:1))
    for(const row of ranked)assert.deepEqual(row.pos.U1,layout.pos.U1)
  }
})


const pad = (number,x,y) => ({
  num:String(number),layerId:1,centerX:x/0.0254,centerY:y/0.0254,
  defaultPad:{padType:'RECT',width:0.65/0.0254,height:0.8/0.0254}
})

function circuit() {
  const parts = [
    {ref:'U1',x:0,y:0,fixed:true,rotation:0,
      pins:{1:'GND',2:'SENSE',3:'IN',4:'3V3',5:'TX',6:'CTRL',7:'3V3',8:'GND'},
      pinNames:{1:'VSS',4:'VDD_1',7:'VDD_2',8:'VSS'}},
    {ref:'C1',x:5,y:4,near:'U1',nearPin:'4',pins:{1:'3V3',2:'GND'}},
    {ref:'C2',x:-5,y:4,near:'U1',nearPin:'7',pins:{1:'3V3',2:'GND'}},
    {ref:'R1',x:5,y:-3,pins:{1:'SENSE',2:'GND'}},
    {ref:'R2',x:-4,y:4,pins:{1:'IN',2:'SENSE'}},
    {ref:'J1',x:12,y:3,pins:{1:'TX',2:'CTRL'},edge:'right',keepRotation:true,rotation:90},
    {ref:'J2',x:-12,y:-3,pins:{1:'IN',2:'GND'},edge:'left',keepRotation:true,rotation:90}
  ]
  const pads = {U1:[-3,-1,1,3].map((x,i)=>pad(i+1,x,-2))
    .concat([3,1,-1,-3].map((x,i)=>pad(i+5,x,2)))}
  for (const c of parts.slice(1)) pads[c.ref]=[pad(1,-0.8,0),pad(2,0.8,0)]
  return {original:{pads},design:{parts,width:34,height:26,fixedSize:true}}
}

test('placement compares real pad geometry, deduplicates previews and preserves locks and nets',()=>{
  const input = circuit(), before = structuredClone(input)
  const {original,design} = input
  const seen = new Set()
  const layout = chooseLayout(original,design,0,{},{
    onCandidate(board,caption) {
      assert.match(caption,/布局候选/)
      const key = JSON.stringify(board.pos)
      assert.equal(seen.has(key),false)
      seen.add(key)
      assert.deepEqual([board.width,board.height],[34,26])
      assert.deepEqual(board.pos.U1,[0,0,0])
      assert.equal(board.pos.J1[2],90)
      assert.equal(board.footprints.J1.edge,'right')
      assert.equal(board.footprints.J2.edge,'left')
      for (const pad of Object.values(board.pads))
        assert.equal(pad.net,design.parts.find(c=>c.ref===pad.ref).pins[pad.num])
      assert.deepEqual(board.paths,[])
      assert.ok(checkLayout(board).errors.every(row=>row[0]==='open'))
    }
  })
  const {selected,candidates} = layout.placementSummary
  assert.ok(seen.size>=2)
  assert.ok(seen.has(JSON.stringify(layout.pos)))
  assert.equal(seen.size,candidates.filter(c=>c.metrics).length)
  const best = candidates.find(c=>c.strategy===selected)
  assert.ok(best.score<candidates[0].score)
  assert.ok(best.metrics.crossings<candidates[0].metrics.crossings)
  assert.ok(best.metrics.criticalMm>0 && best.metrics.criticalMm<=candidates[0].metrics.criticalMm)
  assert.ok(best.metrics.returnMm>0)
  assert.deepEqual(input,before)
  assert.deepEqual(chooseLayout(original,design).pos,layout.pos)
  assert.deepEqual(chooseLayout(original,design).placementSummary,layout.placementSummary)
})

test('signal-connected peripheral blocks compete on their pin layout instead of a shared rail',()=>{
  const {original,design} = circuit()
  Object.assign(design.parts.find(c=>c.ref==='R2'),{ref:'U2',autoCoord:true})
  original.pads.U2 = original.pads.R2
  delete original.pads.R2
  const board = chooseLayout(original,design)
  const {selected,candidates} = board.placementSummary
  assert.equal(selected,'channels')
  assert.ok(candidates[2].metrics.wireEstimateMm<candidates[0].metrics.wireEstimateMm)
  assert.ok(board.pos.U2[1]<board.pos.U1[1])
})

test('invalid geometry and lock conflicts are not converted to a low placement score',()=>{
  const {original,design} = circuit()
  const board = chooseLayout(original,design)
  board.pads['C1.1'].x=board.width/2
  assert.throws(()=>assessPlacement(board,design),/布局预检失败/)
  Object.assign(design.parts[1],{x:0,y:0,locked:true})
  assert.throws(()=>chooseLayout(original,design),/锁定位置/)
  const rows = ['J1','J2'].map(ref=>({ref,footprint:'HDR-TH',keepRotation:true,rotation:0,
    pins:Object.fromEntries(Array.from({length:20},(_,i)=>[i+1,'']))}))
  const module = {name:'DIP40',width:54,height:20,parts:rows}
  assert.throws(()=>dualRowPlan(module),/锁定方向/)
  rows[1].rotation=180
  rows.push({ref:'U1',footprint:'LQFP-48',device:'STM32F103',rotation:90,keepRotation:true})
  assert.equal(dualRowPlan(module).parts[2].rotation,90)
})

test('aborting from a live placement preview prevents selection or a later preview',()=>{
  const {original,design} = circuit()
  const controller = new AbortController()
  let calls = 0
  assert.throws(()=>chooseLayout(original, design,0,{},{
    signal:controller.signal,onCandidate(){calls++; controller.abort()}
  }),{name:'AbortError'})
  assert.equal(calls,1)
})

function boardWithPorts(){
  const {original,design}=circuit()
  for(const p of design.parts.filter(c=>c.edge))Object.assign(p,{autoCoord:true,y:-12})
  for(const [ref,net,edge] of [['J3','IN','bottom'],['J4','SENSE','top'],['SW1','CTRL','bottom']]){
    design.parts.push({ref,edge,x:3,y:-20,autoCoord:true,rotation:0,pins:{1:net,2:'GND'}})
    original.pads[ref]=[pad(1,-1.27,0),pad(2,1.27,0)]
  }
  return {original,design}
}

test('automatic USB-C contact row faces the board interior on every edge and candidate',()=>{
  for(const edge of ['left','right','top','bottom']){
    const connector={ref:'J1',edge,x:0,y:0,autoCoord:true,autoRotation:true,device:'USB-C',rotation:0,
      pins:{1:'CC1',2:'CC2',3:'GND',4:'GND'},pinNames:{1:'CC1',2:'CC2',3:'EH',4:'EH'}}
    const original={pads:{J1:[pad(1,-1,-2),pad(2,1,-2),pad(3,-4,2),pad(4,4,2)]}}
    const design={parts:[connector],width:32,height:30,autoFitBoard:true}
    let count=0
    chooseLayout(original,design,0,{},{policy:'compare',onCandidate:layout=>{
      const coord=['left','right'].includes(edge)?'x':'y'
      const inward=['left','bottom'].includes(edge)?1:-1
      assert.ok((layout.pads['J1.1'][coord]-layout.pads['J1.3'][coord])*inward>3.9,edge)
      count++
    }})
    assert.ok(count>0)
    connector.keepRotation=true
    assert.equal(chooseLayout(original,design,0,{},{strategy:'balanced'}).pos.J1[2],0)
  }
})

test('maximum empty rectangle excludes mounting holes, slots and keepouts',()=>{
  const board={width:20,height:10}
  assert.equal(placementSpace(board).largestEmptyRatio,1)
  assert.equal(placementSpace({...board,holes:[[0,0]]}).largestEmptyRatio,0.31)
  assert.equal(placementSpace({...board,footprintHoles:[{kind:'disc',x:0,y:0,r:1}]}).largestEmptyRatio,0.45)
  assert.equal(placementSpace({...board,keepouts:[{x0:-2.5,x1:2.5,y0:-5,y1:5}]}).largestEmptyRatio,0.375)
  const footprints={A:{box:{x:0,y:0,w:6,h:2}}}
  assert.deepEqual(placementSpace({...board,footprints}),{largestEmptyRatio:0.4,balanceRatio:1})
})

test('auto edge tangents use available space independently of schematic row order and restore deterministically',()=>{
  const {original,design}=boardWithPorts()
  const baseline=chooseLayout(original,design,0,{},{strategy:'balanced'})
  const zones=chooseLayout(original,design,0,{},{strategy:'zones'})
  const initial=baseline.placementSummary.candidates[0].metrics
  const metrics=zones.placementSummary.candidates[0].metrics
  assert.ok(metrics.largestEmptyRatio<initial.largestEmptyRatio)
  assert.ok(metrics.balanceRatio>initial.balanceRatio)
  assert.deepEqual([zones.width,zones.height],[design.width,design.height])
  for(const p of design.parts.filter(p=>p.edge)){
    assert.equal(zones.footprints[p.ref].edge,p.edge)
    p.y=20
  }
  const restored=chooseLayout(original,design,0,{},{strategy:'zones'})
  assert.deepEqual(restored.pos,zones.pos)
  assert.equal(restored.placementSummary.candidates.length,1)
  for(const strategy of ['invalid','adaptive','compact'])
    assert.throws(()=>chooseLayout(original,design,0,{},{strategy}),/无法恢复/)
})

test('automatic board fitting preserves the requested dimensions and respects rotation locks',()=>{
  const {original,design}=boardWithPorts()
  Object.assign(design,{autoFitBoard:true,fixedSize:false})
  design.parts[0].fixed=false
  for(const p of design.parts)p.autoCoord=true
  for(const strategy of ['compact','adaptive']){
    const layout=chooseLayout(original,design,0,{},{strategy})
    assert.ok(layout.width>=design.width && layout.height>=design.height)
    assert.equal(layout.pos.J1[2],90)
    assert.equal(layout.pos.J2[2],90)
    assert.ok(checkLayout(layout).errors.every(e=>e[0]==='open'))
  }
  design.mountingHoles=true
  assert.throws(()=>chooseLayout(original,design,0,{},{strategy:'adaptive'}),/无法恢复/)
})

function sparseBoard(count){
 const {original,design}=circuit()
 Object.assign(design,{width:120,height:80,autoFitBoard:true,fixedSize:false})
 if(count===1){
   design.parts=design.parts.filter(c=>c.ref!=='J2')
   delete original.pads.J2
 }
 for(const c of design.parts)Object.assign(c,{autoCoord:true,fixed:false})
 return {original,design}
}

test('board constraints distinguish footprints, mounting space and an explicit board size',()=>{
  for(const s of ['LQFP-48(7x7mm)','7 × 7 mm 封装','保留禁布区 15x12mm','晶振 3.2 x 2.5 mm']){
    assert.equal(requirements(s).fixedSize,undefined)
  }
  const {width,height,fixedSize}=requirements('用 7x7mm 封装主控，保留 8×9mm 的开窗，板框 32 × 24 mm')
  assert.deepEqual([width,height,fixedSize],[32,24,true])
})

test('edge trimming preserves rotations, pad anchors, deterministic restore, and fallback room',async()=>{
  const {original,design}=sparseBoard(2)
  Object.assign(design,{width:34,height:26})
  const base=chooseLayout(original,design,0,{},{strategy:'balanced'})
  const fresh=()=>chooseLayout(original,design,0,{},{strategy:'fit-balanced'})
  const fit=fresh()
  assert.ok(fit.cuts.length>0)
  assert.ok(fit.width*fit.height<base.width*base.height)
  for(const [id,p] of Object.entries(base.pads)){
    const q=fit.pads[id]
    assert.deepEqual([q.w,q.h,q.net,q.num],[p.w,p.h,p.net,p.num])
    assert.ok(Math.abs(q.anchorY-p.anchorY-(q.y-p.y))<1e-6)
    if(['J1','J2'].includes(p.ref))assert.ok(Math.abs(fit.width/2-Math.abs(q.x)-base.width/2+Math.abs(p.x))<1e-6)
  }
  assert.deepEqual(fit.pos,fresh().pos)
  fit.placementSummary.candidates.push(...base.placementSummary.candidates)
  assert.deepEqual(retryOutline(design,fit),{width:base.width,height:base.height})
  assert.equal(retryOutline({...design,fixedSize:true},fit),undefined)
  await routeBoard(fit)
  assert.deepEqual(checkLayout(fit).errors,[])
  design.keepouts=[{x0:2,x1:4,y0:6,y1:10}]
  assert.throws(fresh,/无法恢复/)
})

test('a design without explicit edge ports can compact an excessive suggested outline',()=>{
  const {original,design}=sparseBoard(1)
  for(const c of design.parts)delete c.edge
  const b=chooseLayout(original,design)
  assert.ok(b.width*b.height<design.width*design.height/3)
  assert.ok(b.placementSummary.candidates.some(c=>c.strategy==='sparse'))
  assert.ok(assessPlacement(b,design).score>0)
})

test('oversized one- and two-port boards shrink without scaling pads, drifting edge locks or degrading bypasses',async()=>{
  for(const count of [1,2]){
    const {original,design}=sparseBoard(count)
    const repair={widenBoard:false}
    const board=chooseLayout(original,design,0,repair)
    assert.equal(board.placementSummary.selected,'sparse')
    const base=chooseLayout(original,design,0,repair,{strategy:'balanced'})
    const fresh=chooseLayout(original,design,0,repair,{strategy:'sparse'})
    assert.deepEqual(board.pos,fresh.pos)
    assert.ok(board.width<base.width && board.height<=base.height)
    const before=assessPlacement(base,design)
    const after=assessPlacement(board,design)
    assert.ok(after.metrics.largestEmptyRatio<before.metrics.largestEmptyRatio)
    assert.ok(after.metrics.balanceRatio>before.metrics.balanceRatio)
    for(const [id,d] of before.pins) assert.ok(after.pins.get(id)<=d)
    for(const c of design.parts.filter(c=>c.edge)){
      assert.equal(board.footprints[c.ref].edge,c.edge)
      assert.equal(board.pos[c.ref][2],c.rotation)
    }
    for(const [id,p] of Object.entries(base.pads)) {
      const q=board.pads[id]
      assert.deepEqual([p.w,p.h,p.net,p.num],[q.w,q.h,q.net,q.num])
    }
    await routeBoard(board)
    const geometry=checkLayout(board)
    assert.deepEqual(geometry.errors,[])
    assert.equal(geometry.opens,0)
  }
})

test('fixed outlines, mechanical constraints, absolute coordinates and retries reject sparse fitting',()=>{
  for(const override of [{fixedSize:true},{mountingHoles:true},{holes:[[0,8]]},
    {keepouts:[{x0:3,x1:7,y0:1,y1:5}]},{dip40:true},{moduleFit:{rows:[]}},
    {locked:true},{fixed:true},{autoCoord:false}]){
    const {original,design}=sparseBoard(2)
    if('locked' in override || 'fixed' in override || 'autoCoord' in override)
      Object.assign(design.parts[0],override,{autoCoord:false})
    else Object.assign(design,override)
    assert.throws(()=>chooseLayout(original,design,0,{},{strategy:'sparse'}),/无法恢复/)
    if(!override.dip40&&!override.moduleFit){
      const board=chooseLayout(original,design,0,{widenBoard:false})
      assert.deepEqual([board.width,board.height],[120,80])
      assert.ok(!board.placementSummary.candidates.some(c=>c.strategy==='sparse'))
    }
  }
  const {original,design}=sparseBoard(1)
  assert.throws(()=>chooseLayout(original,design,1,{},{strategy:'sparse'}),/无法恢复/)
  assert.throws(()=>chooseLayout(original,design,0,{repairAvoid:[{x:5,y:5}]},{strategy:'sparse'}),/无法恢复/)
})

test('multiple ports on an oversized suggestion cannot hide a large contiguous void',async()=>{
  const {original,design}=boardWithPorts()
  Object.assign(design,{width:120,height:80,autoFitBoard:true,fixedSize:false})
  for(const c of design.parts)Object.assign(c,{autoCoord:true,fixed:false})
  const board=chooseLayout(original,design,0,{widenBoard:false})
  const {selected,candidates}=board.placementSummary
  assert.equal(selected,'sparse')
  const m=candidates.find(row=>row.strategy===selected).metrics
  assert.ok(m.largestEmptyRatio<candidates[0].metrics.largestEmptyRatio)
  assert.ok(m.wireEstimateMm<candidates[0].metrics.wireEstimateMm)
  assert.ok(candidates.every(row=>!row.metrics||row.metrics.boardUtilization<=1))
  assert.ok(m.width<design.width&&m.height<design.height)
  await routeBoard(board)
  const g=checkLayout(board)
  assert.deepEqual([g.errors,g.opens],[[],0])
})

test('收紧一半的方案可重复恢复，保留端口与焊盘尺寸，不改变锁定板框',()=>{
  const {original,design}=sparseBoard(2)
  Object.assign(design,{width:34,height:26})
  const trial=strategy=>chooseLayout(original,design,0,{},{strategy})
  const a=trial('balanced'),b=trial('half-balanced'),c=trial('fit-balanced')
  assert.ok(a.width*a.height>b.width*b.height&&b.width*b.height>c.width*c.height)
  assert.deepEqual(b.pos,trial('half-balanced').pos)
  for(const [id,p] of Object.entries(b.pads)){
    const orig=a.pads[id]
    assert.deepEqual([p.w,p.h,p.net,p.num],[orig.w,orig.h,orig.net,orig.num])
  }
  design.fixedSize=true
  assert.throws(()=>trial('half-balanced'),/无法恢复/)
})
