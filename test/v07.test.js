import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import {snapshot,evidence} from '../core/eda/revision-proof.js'
import {safeCleanup} from '../core/runtime/project-store.js'
import {prepareDesign} from '../core/eda/auto-board/index.js'
function temp(t){
  fs.mkdirSync('tmp',{recursive:true})
  const root=fs.mkdtempSync(path.resolve('tmp/v07-'))
  fs.mkdirSync(path.join(root,'agent'))
  t.after(()=>safeCleanup(root))
  return root
}
test('v07 revision evidence follows one file and one BOM',t=>{
  const root=temp(t),dir=path.join(root,'revisions/rev-001'),file=path.join(dir,'test')
  fs.mkdirSync(dir,{recursive:true})
  fs.writeFileSync(file,'abc')
  fs.writeFileSync(path.join(root,'agent/bom.json'),'[]')
  const proof=snapshot(root,dir,file)
  assert.equal(proof.verified,false)
  assert.throws(()=>evidence(root,1,'stale'))
  fs.writeFileSync(path.join(root,'agent/bom.json'),'[1]')
  assert.ok(evidence(root,1,proof.hash))
  fs.writeFileSync(path.join(dir,'agent/bom.json'),'[2]')
  assert.throws(()=>evidence(root,1,proof.hash))
})
test('v07 explicit layer selection wins over a model suggestion',async t=>{
  const {design}=await prepareDesign({workspace:temp(t),layers:2,lockedLayers:true,lookup:async()=>[{part:'C1',pins:[{pinNumber:1}]}],prompt:{layers:4,parts:[{ref:'J1',part:'C1',pins:{1:'A'}}]}})
  assert.equal(design.layers,2)
})

import {requirements,verifyRequest,circuitGraph} from '../core/eda/auto-board/circuit-ir.js'
import {invokeStructuredStep,readCompletion} from '../core/llm/protocol.js'
test('explicit board dimensions and chip cannot drift',()=>{
 const req=requirements('STM32F103C8T6 30x42mm')
 assert.equal(req.height,42)
 assert.throws(()=>verifyRequest({parts:[]},[],req),/STM32/)
})
test('NC is explicit and a lone endpoint is flagged',()=>{
 const d={parts:[{ref:'J1',part:'C1',pins:{1:'N',2:''}}]}
 const lib=[{part:'C1',pins:[{pinNumber:1},{pinNumber:2}]}]
 assert.equal(circuitGraph(d,lib).issues[0].ids[0],'J1.1')
 delete d.parts[0].pins[2]
 assert.throws(()=>circuitGraph(d,lib))
})
test('reject partial and parallel calls',async()=>{
 await assert.rejects(invokeStructuredStep(async()=>({tool_calls:[{},{}]})),/一项/)
 await assert.rejects(readCompletion(new Response('data: {"choices":[{"finish_reason":"length"}]}',{headers:{'content-type':'text/event-stream'}})),/截断/)
})

import {planCopper} from '../web/js/copper.js'
function routeFixture(){return {width:30,height:30,tracks:[{x1:4,y1:4,x2:18,y2:4,layer:'TOP',width:.2,net:'A',index:0}],
 pads:[{x:4,y:10,w:1,h:1,layer:'TOP',net:'A'},{x:18,y:10,w:1,h:1,layer:'BOTTOM',net:'A'}],vias:[],holes:[]}}
test('manual trace jog retains endpoints',()=>{
 const b=routeFixture(),p=planCopper(b,{kind:'track',index:0,dy:2})
 assert.equal(p.paths.length,3);assert.equal(p.paths.at(-1).x2,18)
 b.tracks[0].locked=true
 assert.throws(()=>planCopper(b,{kind:'track',index:0,dy:2}))
})
test('manual route requires a real layer transition and same net',()=>{
 const b=routeFixture(),action={kind:'wire',index:0,to:1}
 assert.throws(()=>planCopper(b,action))
 action.via={x:11,y:10}
 assert.equal(planCopper(b,action).vias.length,1)
 b.pads[1].net='B'
 assert.throws(()=>planCopper(b,action))
})
test('short shove refuses locked neighbor',()=>{
 const b=routeFixture(),act={kind:'track',index:0,dy:1,shove:true}
 b.tracks.push({...b.tracks[0],index:1,x1:2,x2:20,y1:5,y2:5,net:'B'})
 assert.equal(planCopper(b,act).ids.length,2)
 b.tracks[1].locked=true
 assert.throws(()=>planCopper(b,act))
})

import {signalReview} from '../core/eda/auto-board/signal-review.js'
test('pair skew and asymmetric return paths remain visible even after a DRC pass',()=>{
 const paths=['P','N'].map((net,y)=>({net,a:[1,y],b:[3,y],layer:1,width:.2}))
 const out=signalReview({paths,vias:[{net:'P',x:1,y:1}]},{perLayer:[4,0],diffPairs:[{pos:'P',neg:'N',deltaMm:1}]},{maxSkewMm:.3})
 assert.equal(out.warnings.length,3)
 assert.equal(out.pairs[0].minGapMm,.8)
 assert.equal(out.impedanceVerified,false)
})

import {applyCopper} from '../core/eda/modular-edit.js'
import {sha256} from '../core/eda/modular-edit.js'
import {restoreProfile} from '../core/llm/profile-store.js'
const source='(kicad_pcb (net 1 "A")(gr_rect (start 0 0)(end 30 30)(layer "Edge.Cuts")) (segment (start 4 4)(end 18 4)(width .2)(layer "F.Cu")(net 1)))'
test('copper edits are serialised and hash checked',async t=>{
 const root=temp(t),dir=path.join(root,'revisions','rev-001'),action={kind:'track',index:0,dy:2}
 const result=await applyCopper(source,action,{name:'change.kicad_pcb',workspace:dir,expectedHash:sha256(source)})
 assert.equal(result.changed,3)
 assert.equal(sha256(fs.readFileSync(result.file)),result.after)
 await assert.rejects(applyCopper(source,action,{expectedHash:'stale'}))
 assert.equal(sha256(fs.readFileSync(result.file)),result.after)
})
test('credential restoration is bound to original service and endpoint',()=>{
 const profile={id:'p',provider:'relay',baseUrl:'https://a.invalid',apiKey:'fake'}
 const store={profiles:[profile]},req={...profile,apiKey:''}
 assert.equal(restoreProfile(req,store).apiKey,'fake')
 assert.equal(restoreProfile({...req,baseUrl:'https://b.invalid'},store).apiKey,'')
})

import {startServer} from '../server/index.js'
test('generated schematic, BOM and PCB follow revision and rollback, never the failed plan',async t=>{
 const root=temp(t)
 const {server,url}=await startServer({dataDir:root,projectsRoot:path.join(root,'projects'),headless:true})
 t.after(()=>{server.closeAllConnections();server.close()})
 const api=async (name,body,status=200)=>{
   const res=await fetch(url+'/api/'+name,body?{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)}:{})
   assert.equal(res.status,status,name)
   return res.json()
 }
 async function submit(ref,projectId){
   const task=await api('tasks',{mode:'design',target:'kicad',prompt:'核对 '+ref,continueInWorkspace:!!projectId,projectId,
     componentPlan:{schematic:'(kicad_sch (lib_symbols (symbol "LED")) (symbol (lib_id "LED")(property "Reference" "'+ref+'")))',
       pcb:'(kicad_pcb (gr_rect (start 0 0)(end 20 14)(layer "Edge.Cuts")) (footprint "LED-0603" (at 10 7)(layer "F.Cu")(property "Reference" "'+ref+'")(pad "1" smd rect (at -0.8 0)(size 0.8 0.9)(layers "F.Cu"))(pad "2" smd rect (at 0.8 0)(size 0.8 0.9)(layers "F.Cu"))))'}},202)
   if(projectId){
     const endpoint='tasks/'+task.id
     let state
     for(let i=0;i<200;i++){
       state=await api(endpoint)
       if(state.changeReview||['completed','failed'].includes(state.status))break
       await new Promise(resolve=>setTimeout(resolve,25))
     }
     assert.equal(state.status,'awaiting_approval',state.error)
     const {hash,diff}=state.changeReview
     assert.ok(diff.some(d=>d.target==='D1'&&d.after==='无'))
     assert.ok(diff.some(d=>d.target===ref&&d.before==='无'))
     await api(endpoint+'/approve',{changeHash:'stale'},400)
     assert.equal((await api(endpoint)).status,'awaiting_approval')
     await api(endpoint+'/approve',{changeHash:hash})
   }
   await (await fetch(url+'/api/tasks/'+task.id+'/stream',{signal:AbortSignal.timeout(15000)})).text()
   const done=await api('tasks/'+task.id)
   assert.equal(done.status,'completed',done.error)
   return done
 }
 const a=await submit('D1'),pid=a.projectId,route='projects/'+pid+'/'
 await submit('D2',pid)
 const svg=async()=>await (await fetch(url+'/api/'+route+'schematic')).text()
 assert.match(await svg(),/data-ref="D2"/)
 await api('boards/edit-component',{projectId:pid,revision:1,ref:'D1',dxMm:.5},400)
 const back=await api(route+'rollback',{targetRevision:'rev-001'})
 assert.equal(back.board.components[0].ref,'D1')
 assert.match(await svg(),/data-ref="D1"/)
 const rows=await api(route+'revisions')
 assert.equal(rows.length,3)
 assert.equal(rows.at(-1).sha256,rows[0].sha256)
 const file=path.join(a.workspaceDir,'revisions',back.revisionId,'board','module.kicad_sch')
 fs.appendFileSync(file,' ')
 await api('boards/open',{projectId:pid},400)
})
test('blocked reroute with insufficient edge clearance leaves the original untouched',async t=>{
 const root=temp(t),file=path.join(root,'original.kicad_pcb')
 fs.writeFileSync(file,source)
 await assert.rejects(applyCopper(file,{kind:'track',index:0,dy:-3.9},{workspace:root}),/板边/)
 assert.equal(fs.readFileSync(file,'utf8'),source)
})
test('catalog correction requests missing parts without a prebuilt netlist',async t=>{
 const seen=[],replies=[{queries:['missing']},{queries:['LED']},{queries:['jack']},
   {parts:[{ref:'J1',part:'C2',pins:{1:'A',2:'GND'}}]}]
 const result=await prepareDesign({workspace:temp(t),prompt:'接口',client:async()=>replies.shift(),lookup:async q=>{
    seen.push(q[0])
    return q.includes('missing')?[]:[{part:q.includes('jack')?'C2':'C1',name:'Connector',pins:[{pinNumber:1},{pinNumber:2}]}]
 }})
 assert.equal(result.design.parts[0].part,'C2')
 assert.equal(seen.length,3)
})
