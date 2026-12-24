import test from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import fs from 'node:fs'
import {randomUUID} from 'node:crypto'
import {startServer} from '../server/index.js'
import {safeCleanup} from '../core/runtime/project-store.js'
import {design} from '../engines/xunguang/cad/design.js'
import {interpret,defaults} from '../engines/xunguang/core/plan.js'
import {bind,proposeBinding,approveBinding,vehicleReport} from '../engines/xunguang/core/vehicle.js'
import {makeVersion,revise,version} from '../engines/xunguang/core/store.js'
import {qualifiedTraining,mission} from '../engines/xunguang/core/mission.js'
function example(){
 const components=['J1','J2'].map(ref=>({ref,layer:'TOP'}))
 const pads=components.flatMap(({ref},n)=>['3V3','GND','S1','S2','S3','S4','S5'].map((net,k)=>({
  ref,net,num:String(k+1),x:3.38+2.54*k,y:2.69+7.62*n,drill:1.1,plated:true
 })))
 return {projectId:'isolated',revision:0,sha256:'b'.repeat(64),
   board:{components,pads,width:22,height:13,outline:[[[0,0],[22,0],[22,13],[0,13],[0,0]]]}}
}
const blank=()=>({id:'car',name:'小车',versions:[makeVersion(defaults,null,[])],head:1})
test('carrier contacts require independent orientation, scale and a unique connected endpoint',()=>{
 const good=example(),i=bind(good)
 assert.equal(i.mapping.ok,true)
 assert.equal(i.protected,true)
 assert.equal(i.datum.contacts.length,14)
 const g=design({},i.datum)
 assert.equal(g.holes.filter(h=>h.part==='carrier').length,14)
 assert.equal(g.fabricationReady,false)
 const turned=example().board
 for(const pad of turned.pads)[pad.x,pad.y]=[13-pad.y,pad.x]
 turned.outline=turned.outline.map(poly=>poly.map(([x,y])=>[13-y,x]))
 Object.assign(turned,{width:13,height:22})
 assert.ok(bind({...good,board:turned}).carrier)
 for(const mutate of [
  b=>b.pads.pop(), b=>b.pads.push({...b.pads[4]}),
  b=>b.pads[0].net='VBAT',b=>b.pads[6].net='S1',
  b=>b.pads.forEach(p=>p.y=13-p.y), b=>b.pads.forEach(p=>p.x*=25.4),
  b=>b.components[1].layer='BOTTOM',b=>b.estimatedBounds=true,
  b=>b.pads[0].drill=0,b=>b.pads[11].x+=.4,b=>b.outline=[]
 ]){
  const s=example();mutate(s.board)
  assert.equal(bind(s).mapping.ok,false)
  assert.equal(bind(s).datum,null)
 }
})
test('fabricated identity is never advanced by a design revision, missing permissions or forged proof',()=>{
 const p=blank(),a=example(),b={...a,revision:1,sha256:'a'.repeat(64)}
 proposeBinding(p,a,'fabricated')
 assert.throws(()=>approveBinding(p,b),/变化/)
 assert.equal(p.head,1)
 approveBinding(p,a)
 const old=mission(p).token
 proposeBinding(p,b,'design')
 assert.notEqual(mission(p).token,old)
 approveBinding(p,b)
 assert.equal(vehicleReport(p).identity,false)
 assert.equal(vehicleReport(p).releaseForHardware,false)
 const v=version(p)
 v.steps={cad:{ok:true},training:{ok:true},full:{ok:true},build:{ok:true}}
 revise(p,{probeMm:60})
 assert.deepEqual(Object.keys(version(p).steps),['build'])
 assert.equal(version(p).integration.board.sha256,b.sha256)
 assert.equal(p.physical.sha256,a.sha256)
 assert.ok(mission(p).impact.some(x=>x.includes('线束')))
})
test('a successful process exit does not qualify incomplete, mismatched or off-speed training',()=>{
 const all={curves:15,junction:15,ring:15,gap:15,lights:15,mixed:15}
 const paired=m=>({native:m,mcu:{...m}})
 const r={protocol:'xg.optical-training.v2',perTrack:paired(all),mismatches:[],ok:true,qualified:true,total:180,passed:180,critical:0,matched:90,trainingElf:'b'.repeat(64),cadMatched:true,config:{speedMmS:250},suite:'full'}
 assert.ok(qualifiedTraining(r))
 const boundary={...all,curves:14,ring:14,gap:14,mixed:14}
 assert.ok(qualifiedTraining({...r,passed:172,perTrack:paired(boundary)}))
 for(const fail of [{passed:0},{passed:179},{passed:178},{mismatches:[{}]},{perTrack:null},
  {passed:170,perTrack:paired({...boundary,lights:14})},{passed:176,perTrack:paired({...all,gap:13})},
  {perTrack:{native:all,mcu:boundary}},{protocol:'unknown'},{qualified:false},{suite:'smoke'},{total:179},{matched:89},{critical:1},{cadMatched:false},{trainingElf:null},{config:{speedMmS:270}}])
  assert.equal(qualifiedTraining({...r,...fail}),false)
 const p=blank()
 assert.equal(mission(p).stages.length,10)
 revise(p,{speedMmS:260})
 assert.equal(mission(p).standard,false)
 assert.ok(!mission(p).stages.some(s=>s.key==='training'))
 assert.equal(interpret('设计一辆光电智能车，传感器5路，轮距120 mm').intent,'create')
})
test('isolated PCB → review → approve → restart, then block replaced evidence before simulation and export',async t=>{
 fs.mkdirSync('tmp',{recursive:true})
 const dataDir=fs.mkdtempSync(path.resolve('tmp/vehicle-negative-'))
 const start=()=>startServer({dataDir,smoke:true})
 let app=await start(),p
 const stop=()=>new Promise(r=>{app.server.close(r);app.server.closeIdleConnections()})
 t.after(async()=>{await stop();safeCleanup(dataDir)})
 const post=(url,data)=>fetch(app.url+url,{method:'POST',headers:{'content-type':'application/json','x-workshop':'local'},body:JSON.stringify({key:randomUUID(),id:p?.id,head:p?.head,...data})})
 const cmd=async data=>{
  const res=await post('/robot/api/command',{token:p?.plan?.token,...data})
  const lines=(await res.text()).trim().split('\n').map(x=>JSON.parse(x))
  p=lines.at(-1).project||p
  return lines.at(-1)
 }
 const file='examples/circuilab-kicad-demo/circuilab-demo-ok.kicad_pcb'
 const text=fs.readFileSync(file,'utf8')
 const b=await (await post('/api/boards/open',{name:'local.kicad_pcb',text})).json()
 await cmd({action:'chat',text:'做一辆光电小车',auto:false})
 const token=p.plan.token
 await cmd({action:'bind',state:'fabricated',projectId:b.projectId})
 assert.equal(p.pending.integration.mapping.ok,false)
 assert.equal((await post('/robot/api/command',{action:'approve',token})).status,400)
 assert.equal((await post('/robot/api/command',{action:'approve'})).status,400)
 await cmd({action:'chat',text:'下一步做什么？',provider:'codex'})
 assert.equal(p.messages.at(-1).provider,'local')
 assert.ok(p.pending.integration)
 await cmd({action:'approve'})
 assert.equal(p.head,2)
 assert.equal(p.physical.sha256,p.versions[1].integration.board.sha256)
 await stop();app=await start()
 const open=()=>fetch(app.url+'/robot/api/project?id='+p.id).then(r=>r.json())
 assert.ok(!(await open()).boardStale)
 const copy=path.join(b.workspaceDir,'board/source.kicad_pcb')
 fs.appendFileSync(copy,'\n')
 assert.equal((await open()).boardStale,true)
 assert.match((await cmd({action:'run',mode:'auto'})).message,/已更改/)
 assert.equal((await post('/robot/api/export',{})).status,400)
 assert.equal((await post('/api/boards/open',{projectId:b.projectId,vehicleSnapshot:p.physical.sha256})).ok,false)
 assert.equal(fs.readFileSync(file,'utf8'),text)
})
