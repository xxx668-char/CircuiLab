import test from 'node:test'
import assert from 'node:assert/strict'
import {routeBoard} from '../core/eda/auto-board/router.js'
import {intersectsCopper,zoneCheck,interiorLength} from '../core/eda/auto-board/route-zone.js'
import {planBranch,openEditor,verifyGuides} from '../core/eda/auto-board/routing-guidance.js'
import {tidyRoutes,widenPowerRoutes} from '../core/eda/auto-board/layout-review.js'
import {checkLayout} from '../core/eda/auto-board/measure.js'

const pad=(id,x,y,n='PA8')=>({id,ref:id.split('.')[0],x,y,w:1,h:1,net:n,layer:1})
const root=()=>({editor:{width:24,height:18,pads:{'U1.29':pad('U1.29',-8,0),'J1.1':pad('J1.1',8,0)}},
  routedPaths:[],routedVias:[],routedNets:[],remainingNets:['PA8']})
const choice={from:'U1.29',to:'J1.1',points:[[-8,0,1]],revision:'r1'}
const zone={x1:-1,x2:1,y1:2,y2:4}
const plan=(opts={},c=root())=>planBranch(c,'r1',{...choice,...opts})
const finish=async checkpoint=>{
  const board={...structuredClone(checkpoint.editor),paths:[],vias:[]}
  await routeBoard(board,{checkpoint})
  tidyRoutes(board);widenPowerRoutes(board)
  assert.deepEqual(checkLayout(board).errors,[])
  return board
}
test('takeover from a wire tip and a real bottom via preserves copper through cleanup',async()=>{
  for(const points of [[[-8,0,1],[-5,0,1]],[[-8,0,1],[-5,0,1],[-5,0,2]]]){
    const {next}=await plan({points})
    const result=await finish(next)
    assert.deepEqual(result.paths[0].b,[-5,0])
    assert.equal(result.paths[1].layer,points.at(-1)[2])
    assert.ok(result.paths.every(t=>t.locked))
    assert.equal(verifyGuides(result,next.branches)[0].manualVias,points.length-2)
    result.paths[0].width+=.01
    assert.throws(()=>verifyGuides(result,next.branches),/已确认/)
  }
})
test('fully hand-connected pair is not routed twice, third terminal remains live after restart',async()=>{
  const c=root()
  c.editor.pads['J2.1']=pad('J2.1',6,4)
  const {next}=await plan({points:[[-8,0,1],[8,0,1]]},c)
  assert.deepEqual(next.remainingNets,['PA8'])
  const e=openEditor(next,'r2')
  assert.ok(e.pads.find(p=>p.id===choice.from).unavailable)
  const result=await finish(JSON.parse(JSON.stringify(next)))
  assert.equal(result.paths.filter(t=>t.manual).length,1)
  assert.ok(result.paths.some(t=>!t.manual))
  assert.equal(verifyGuides(result,next.branches).length,1)
  const second=await planBranch(next,'r2',{revision:'r2',from:'J1.1',to:'J2.1',points:[[8,0,1],[8,2,1],[6,4,1]]})
  assert.deepEqual(second.next.remainingNets,[])
  const full=await finish(second.next)
  assert.equal(full.paths.length,3)
  assert.equal(verifyGuides(full,second.next.branches).length,2)
})
test('must routes through real interior even when both pads outside, including other layer',async()=>{
  for(const layer of [0,1,2]){
    const {next}=await plan({zone:{...zone,layer}})
    const b=await finish(next)
    const [g]=verifyGuides(b,next.branches)
    assert.ok(g.met&&g.insideMm>.05)
    if(layer===2)assert.equal(b.vias.length,2)
    const copy=new Map([...b.paths,...b.vias].map(p=>[p,p.a?{...p,layer:3}:p]))
    assert.throws(()=>verifyGuides(b,[{...g,zone:{...g.zone,layer:layer||1}}],copy),/未从/)
  }
})
test('blocked box stays mandatory by default, prefer can bypass with an explanation',async()=>{
  const c=root()
  c.editor.pads.wall={...pad('U2.1',0,3,'GND'),w:3,h:3,through:true}
  const before=structuredClone(c)
  await assert.rejects(plan({zone},c),e=>e.code==='GUIDE_BLOCKED'&&e.issue.x===0&&e.issue.y===3&&/U2.1/.test(e.message))
  assert.deepEqual(c,before)
  const {next,preview}=await plan({zone:{...zone,mode:'prefer'}},c)
  assert.ok(!preview.met&&preview.bypass.includes('U2.1'))
  await finish(next)
})
test('avoid accounts for full copper width and both faces of via and never relaxes',async()=>{
  const z={...zone,y1:-1,y2:1,mode:'avoid',layer:0}
  const {next}=await plan({zone:z})
  const b=await finish(next)
  assert.ok(b.paths.every(p=>!intersectsCopper(p,z)))
  assert.equal(intersectsCopper({a:[-2,1.09],b:[2,1.09],width:.2,layer:1},z),true)
  assert.equal(intersectsCopper({x:1.25,y:0,diam:.65},{...z,layer:2}),true)
  await assert.rejects(plan({zone:z,points:[[-8,0,1],[0,0,1]]}),/禁布/)
  await assert.rejects(plan({zone:{...z,y1:-9,y2:9}}),/安全通道|搜索/)
})
test('boundary contact, alternate layers, isolated vias, return stubs and other branches cannot satisfy must',async()=>{
  const z={...zone,mode:'must',layer:1}
  for(const p of [{a:[-3,2],b:[3,2],layer:1},{a:[-2,3],b:[2,-1],layer:1},{a:[-3,3],b:[3,3],layer:2}]){
    assert.equal(interiorLength(p,z),0)
    assert.throws(()=>zoneCheck({net:'N',paths:[p],zone:z,vias:[{x:0,y:3}]}),/未从/)
  }
  const c=root()
  c.routedPaths=[{net:'PA8',a:[-3,3],b:[3,3],layer:1,width:.2}]
  await assert.rejects(plan({zone:z,points:[[-8,0,1],[8,0,1]]},c),/未从/)
  await assert.rejects(plan({zone:z,points:[[-8,0,1],[0,0,1],[0,3,1],[0,0,1],[8,0,1]]}),/原路折返|回环/)
})
test('reject stale, forged IDs, net mismatch, diagonal jump, malformed zone, via in pad and short',async()=>{
  const c=root()
  c.editor.pads.wall=pad('Q1.1',0,0,'3V3')
  for(const opts of [{revision:'bad'},{to:'__proto__'},{to:'wall'},{net:'N'},{points:[[1,0,1]]},
    {points:[[-8,0,1],[-7,3,1]]},{zone:{...zone,mode:'ignore'}},{zone:{...zone,layer:3}},
    {points:[[-8,0,1],[-8,0,2]]},{points:[[-8,0,1],[8,0,1]]},
    {points:[[-8,0,1],[8,0,2]]},{points:[[-8,0,1],[NaN,0,1]]}])await assert.rejects(plan(opts,c))
  assert.equal(c.routedPaths.length,0)
})

test('a directly crossed automatic GPIO can take a detour, never a locked, paired or manual one',async()=>{
  const cp=root()
  Object.assign(cp.editor.pads,{A:pad('A',0,-4,'PB3'),B:pad('B',0,4,'PB3')})
  cp.routedNets=['PB3']
  cp.routedPaths=[{a:[0,-4],b:[0,4],layer:1,net:'PB3',width:.2}]
  const points=[[-8,0,1],[8,0,1]]
  await assert.rejects(plan({points},cp),e=>e.code==='GUIDE_CLEARANCE')
  cp.editor.movableSignals=['PB3']
  for(const flag of ['locked','manual']){
    const blocked=structuredClone(cp)
    blocked.routedPaths[0][flag]=true
    await assert.rejects(plan({points},blocked),e=>e.code==='GUIDE_CLEARANCE')
  }
  const before=structuredClone(cp)
  const {next,preview}=await plan({points},cp)
  assert.equal(preview.change.net,'PB3')
  assert.deepEqual(cp,before)
  const board=await finish(next)
  assert.equal(verifyGuides(board,next.branches)[0].manualLines,1)
  assert.ok(board.paths.filter(p=>p.net==='PB3').every(p=>p.width>=.2))
})
