import test from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import fs from 'node:fs'
import {prepareDesign} from '../core/eda/auto-board/index.js'
import {circuitGraph} from '../core/eda/auto-board/circuit-ir.js'
import {safeCleanup} from '../core/runtime/project-store.js'
import {createHash} from 'node:crypto'
import {createSkillRegistry} from '../core/ecosystem/skills.js'
import {prepareEngineering} from '../server/engineering.js'
import {savePlanning,readPlanning,repairReferences,patchComponent} from '../core/eda/auto-board/planning-repair.js'
import {startServer} from '../server/index.js'

test('unique auto designators preserve nets, anchors and reserved references',()=>{
  const parts=[{ref:'J_PWR'},{ref:'C26',near:'J_PWR',pins:{1:'J_PWR'}},{ref:'J1'}]
  assert.equal(repairReferences(parts)[0].ref,'J2')
  assert.equal(parts[1].near,'J2')
  assert.equal(parts[1].pins[1],'J_PWR')
  assert.throws(()=>repairReferences([{ref:'J_PWR'},{ref:'J_PWR'}]),/重复/)
  assert.throws(()=>repairReferences([{ref:'J_PWR',locked:true}]),/无效/)
})

test('resume sealed wiring, fix one part only, reject tampering and unrelated edits',async t=>{
  const {workspace,parts,catalog}=scenario(t)
  const input=structuredClone({parts})
  delete input.parts[2].pins[2]
  const identity=['task','project',1]
  const hash=savePlanning(workspace,identity,{input,catalog,apiKey:'private'},structuredClone)
  const draft=readPlanning(workspace,identity,hash)
  assert.equal(draft.apiKey,undefined)
  assert.throws(()=>readPlanning(workspace,['other'],hash),/不属于/)
  let calls=0
  const {design}=await prepareDesign({workspace,target:'jlc',prompt:'晶振',planningDraft:draft,
    lookup:async()=>assert.fail('lookup repeated'),client:async({prompt})=>{
      calls++
      assert.ok(prompt.includes('FB1')&&!prompt.includes('OSC_OUT'))
      return {design:{parts:[parts[2]]}}
    }})
  assert.equal(calls,1)
  assert.deepEqual(design.parts.map(p=>p.pins),parts.map(p=>p.pins))
  assert.throws(()=>patchComponent(input,'FB1',{parts}),/局部修复/)
  fs.appendFileSync(path.join(workspace,'agent','planning-'+hash+'.json'),' ')
  assert.throws(()=>readPlanning(workspace,identity,hash),/已变更/)
})

test('failed planning resumes once after restart without lookup or selection',async t=>{
  const {workspace,catalog,parts}=scenario(t)
  const options={dataDir:workspace,projectsRoot:path.join(workspace,'projects'),headless:true,lookup:async()=>assert.fail('lookup repeated')}
  const dir=path.join(options.projectsRoot,'isolated')
  for(const d of ['board','uploads','agent'])fs.mkdirSync(path.join(dir,d),{recursive:true})
  const id='interrupted-1',projectId='draft-1',revision=1
  const planningSeal=savePlanning(path.join(dir,'revisions','rev-001'),[id,projectId,1],
    {catalog,input:{parts},options:{prompt:'检查晶振',requireApproval:true,webResearch:false}},structuredClone)
  fs.writeFileSync(path.join(workspace,'tasks.json'),JSON.stringify([{id,projectId,revision,planningSeal,workspaceDir:dir,mode:'design',status:'failed',steps:[]}]))
  const {url,server}=await startServer(options)
  t.after(()=>{server.closeAllConnections();server.close()})
  const submit=()=>fetch(url+'/api/tasks',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({resumePlanning:id})})
  const res=await submit()
  const job=await res.json()
  assert.equal(res.status,202,job.error)
  assert.equal((await submit()).status,409)
  for(let n=0;n<80;n++){
    const state=await (await fetch(url+'/api/tasks/'+job.id)).json()
    if(state.status==='awaiting_approval'){
      assert.notEqual(state.workspaceDir,dir)
      assert.equal(state.plan.routes.length,0)
      await fetch(url+'/api/tasks/'+job.id+'/cancel',{method:'POST',headers:{'content-type':'application/json'},body:'{}'})
      return
    }
    if(state.status==='failed')assert.fail(state.error)
    await new Promise(resolve=>setTimeout(resolve,25))
  }
  assert.fail('approval not reached')
})

test('planner requests contain the recorded stage-specific guidance, including topics below the top three',async t=>{
  const {workspace,parts,catalog}=scenario(t)
  const registry=createSkillRegistry({builtinDir:path.resolve('skills'),projectsRoot:workspace,dataDir:workspace})
  const prompt='STM32F103 USB-C 模拟采集 RS-485 制造'
  const match=registry.match({prompt}),requests=[]
  t.mock.method(globalThis,'fetch',async(url,init)=>{
    requests.push(JSON.stringify(JSON.parse(init.body).messages))
    return Response.json(requests.length===1?{summary:'selection',queries:['MCU']}:
      requests.length===2?{summary:'wiring',design:{parts}}:{summary:'inspection'})
  })
  const ctx={workspace,clean:structuredClone,plan:{attachments:[]},emit:()=>{},signal:new AbortController().signal}
  const {plan}=await prepareEngineering(ctx,{provider:'openai',prompt,target:'jlc',peerReview:true,webResearch:false},
    async()=>catalog,match)
  assert.equal(requests.length,3)
  assert.deepEqual(plan.guidance.deliveries.map(d=>d.stage),['selection','wiring','inspect'])
  for(const [i,delivery] of plan.guidance.deliveries.entries()){
    assert.ok(delivery.lines.join('\n').length<=1800)
    for(const line of delivery.lines)assert.ok(requests[i].includes(JSON.stringify(line).slice(1,-1)))
    for(const id of ['MCU','USBC','AFE','BUS','DFM','FLOW-'+delivery.stage])
      assert.ok(requests[i].includes('['+id+'@'))
  }
})

test('interruption after F1 rail conflict preserves an unverified diagnostic, never a board or valid seal',async t=>{
  const {workspace,parts,catalog}=scenario(t)
  const revisionDir=path.join(workspace,'revisions','rev-001')
  catalog.push({part:'C1009',name:'fuse',pins:[1,2].map(n=>({pinNumber:String(n),pinName:String(n)}))})
  parts.push({ref:'F1',part:'C1009',role:'private annotations',pins:{1:'5V',2:'VBUS'}})
  let count=0
  await assert.rejects(prepareDesign({prompt:'检查电源',workspace,revisionDir,target:'jlc',lookup:async()=>catalog,
    client:async()=>{
      if(++count===1)return {queries:['power']}
      if(count===2)return {design:{parts}}
      throw Error('interrupt')
    }}),/interrupt/)
  const file=path.join(revisionDir,'agent','erc-rejected-1.json')
  const proof=JSON.parse(fs.readFileSync(file))
  assert.equal(proof.verified,false)
  assert.match(proof.errors.join(),/F1.*5V\/VBUS/)
  assert.doesNotMatch(JSON.stringify(proof),/private annotations/)
  assert.equal(proof.sha256,createHash('sha256').update(JSON.stringify(proof.rejected)).digest('hex'))
  assert.deepEqual(fs.readdirSync(path.dirname(file)),['erc-rejected-1.json'])
  assert.equal(fs.existsSync(path.join(revisionDir,'board')),false)
})

// Minimal offline reproducer of the planning stage. No native drawing or model.
function scenario(t) {
  fs.mkdirSync('tmp',{recursive:true})
  const workspace=fs.mkdtempSync(path.resolve('tmp/hints-'))
  t.after(()=>safeCleanup(workspace))
  const parts=[], catalog=[]
  function add(ref,names,nets,near,nearPin,role) {
    const part='C'+(1000+parts.length)
    const pins=names.map((pinName,i)=>({pinName,pinNumber:String(i+1)}))
    catalog.push({part,name:ref,footprint:'test',pins})
    parts.push({ref,part,role,near,nearPin,pins:Object.fromEntries(nets.map((n,i)=>[i+1,n]))})
  }
  add('U1',['VDD','GND','OSC_IN','OSC_OUT','VDDA','IO','IO','IO'],
      ['3V3','GND','OSC_IN','OSC_OUT','AVCC','','',''])
  add('Y1',['1','2'],['OSC_IN','OSC_OUT'],'U1',3)
  add('FB1',['1','2'],['3V3','AVCC'],'U1',5)
  add('C1',['1','2'],['OSC_IN','GND'],'Y1',1)
  add('C2',['1','2'],['OSC_OUT','GND'],'Y1',2)
  add('C3',['1','2'],['3V3','GND'],'U1',1,'去耦')
  add('C4',['1','2'],['AVCC','GND'],'U1',' 5 ','bypass')
  const calls=[],steps=[],controller=new AbortController()
  const run=()=>prepareDesign({prompt:'画一块含晶振、磁珠和去耦的板',workspace,target:'jlc',
    lookup:async()=>catalog,signal:controller.signal,
    client:async({prompt})=>{
      calls.push(prompt)
      return calls.length===1?{queries:['MCU']}:{design:{parts:structuredClone(parts)}}
    },
    emit(kind,evt){if(kind==='step')steps.push(...evt.steps)}})
  return {parts,catalog,calls,run,steps,controller,workspace}
}

test('Y1 and FB1 pin preferences cannot burn electrical repair attempts or change connectivity',async t=>{
  const {parts,catalog,calls,run,steps}=scenario(t)
  const before=circuitGraph({parts,layers:2},catalog)
  const {design,plan}=await run()
  assert.equal(calls.length,2)
  assert.ok(!steps.some(s=>s.label.includes('修正选料')))
  assert.match(steps.at(-1).summary,/Y1、FB1/)
  assert.deepEqual(circuitGraph(design,catalog),before)
  assert.deepEqual(plan.placementNotes.map(n=>n.ref),['Y1','FB1','C1','C2'])
  for(const note of plan.placementNotes) {
    const p=design.parts.find(c=>c.ref===note.ref)
    assert.equal(p.near,note.ref.startsWith('C')?'Y1':'U1')
    assert.equal(Object.hasOwn(p,'nearPin'),false)
  }
  assert.equal(design.parts.find(c=>c.ref==='C3').nearPin,1)
  assert.equal(design.parts.find(c=>c.ref==='C4').nearPin,'5')
})

test('unusable soft target falls back to net placement without moving fixed coordinates',async t=>{
  const {parts,run}=scenario(t)
  Object.assign(parts[2],{near:'FB1',nearPin:'unknown',fixed:true,x:4,y:5,rotation:90})
  const {design}=await run()
  const fb=design.parts[2]
  assert.deepEqual([fb.near,fb.nearPin,fb.fixed,fb.x,fb.y,fb.rotation],[undefined,undefined,true,4,5,90])
})

test('bypass errors are repaired together with no extra model round',async t=>{
  const {parts,calls,run}=scenario(t)
  parts[5].nearPin=2
  parts[6].nearPin=1
  const {design}=await run()
  assert.equal(calls.length,2)
  assert.deepEqual(design.parts.slice(5).map(p=>p.nearPin),['1','5'])
  assert.deepEqual(design.parts.map(p=>p.pins),parts.map(p=>p.pins))
})

test('bad clock wiring and missing pin declarations remain hard failures',async t=>{
  const clock=scenario(t)
  clock.parts[1].pins[2]='OSC_IN'
  await assert.rejects(clock.run(),/ERC 未通过.*晶振两端/)
  const missing=scenario(t)
  delete missing.parts[2].pins[2]
  await assert.rejects(missing.run(),/FB1 引脚数量不匹配/)
})

test('a signal pin on a rail is not a bypass anchor and an incomplete pin map cannot hide behind nets',async t=>{
  const signal=scenario(t)
  signal.parts[0].pins[6]='3V3'
  signal.parts[5].nearPin=6
  assert.equal((await signal.run()).design.parts[5].nearPin,'1')
  const dual=scenario(t)
  delete dual.parts[1].pins[1]
  dual.parts[1].nets=['OSC_IN','OSC_OUT']
  await assert.rejects(dual.run(),/Y1 引脚数量不匹配/)
})

test('reordered JSON and changing prose do not consume a second identical retry',async t=>{
  const {parts,catalog,workspace}=scenario(t)
  parts[1].pins[2]='OSC_IN'
  let calls=0
  await assert.rejects(prepareDesign({workspace,prompt:'检查晶振',target:'jlc',lookup:async()=>catalog,
    client:async()=>++calls===1?{queries:['MCU']}:{design:{summary:'重试'+calls,
      parts:parts.map(c=>calls===2?c:Object.fromEntries(Object.entries(c).reverse()))}}}),/重复返回.*晶振两端/)
  assert.equal(calls,3)
})

test('partial C26 decision preserves J2, rejects replay and cannot bypass approval',async t=>{
  const {workspace,catalog,parts}=scenario(t)
  Object.assign(parts[5],{ref:'C26',near:'U99'})
  parts.push({ref:'J2',part:parts[6].part,pins:{1:'GND'}})
  const options={dataDir:workspace,projectsRoot:path.join(workspace,'projects'),headless:true,lookup:async()=>assert.fail('lookup repeated')}
  const dir=path.join(options.projectsRoot,'isolated')
  for(const d of ['board','uploads','agent'])fs.mkdirSync(path.join(dir,d),{recursive:true})
  const id='interrupted-1',projectId='draft-1',revision=1
  const planningSeal=savePlanning(path.join(dir,'revisions','rev-001'),[id,projectId,1],
    {catalog,input:{parts},options:{prompt:'检查晶振',requireApproval:true,webResearch:false}},structuredClone)
  fs.writeFileSync(path.join(workspace,'tasks.json'),JSON.stringify([{id,projectId,revision,planningSeal,workspaceDir:dir,mode:'design',status:'failed',steps:[]}]))
  const {url,server}=await startServer(options)
  t.after(()=>{server.closeAllConnections();server.close()})
  const submit=()=>fetch(url+'/api/tasks',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({resumePlanning:id})})
  const res=await submit()
  const job=await res.json()
  assert.equal(res.status,202,job.error)
  assert.equal((await submit()).status,409)
  let first
  const post=(op,body)=>fetch(url+'/api/tasks/'+job.id+'/'+op,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)})
  for(let n=0;n<80;n++){
    const state=await (await fetch(url+'/api/tasks/'+job.id)).json()
    if(state.status==='awaiting_approval'){
      assert.notEqual(state.workspaceDir,dir)
      const b=state.wiringReview
      assert.ok(b)
      assert.equal((await post('approve',{})).status,409)
      if(!first){
        assert.deepEqual(b.issues.map(v=>v.ref),['C26','J2'])
        first={hash:b.hash,picks:[{index:0,choice:0}]}
        assert.equal((await post('wiring-review',{...first,picks:[...first.picks,{index:1,choice:999}]})).status,409)
        assert.equal((await post('wiring-review',first)).status,200)
        continue
      }
      assert.deepEqual(b.issues.map(v=>v.ref),['J2'])
      assert.equal((await post('wiring-review',first)).status,409)
      const recovered=readPlanning(path.join(state.workspaceDir,'revisions','rev-001'),[job.id,state.projectId,1],state.planningSeal)
      assert.equal(recovered.input.parts[5].near,'U1')
      assert.deepEqual(recovered.input.parts[5].pins,parts[5].pins)
      assert.deepEqual(recovered.input.parts.at(-1).pins,{1:'GND'})
      await fetch(url+'/api/tasks/'+job.id+'/cancel',{method:'POST',headers:{'content-type':'application/json'},body:'{}'})
      return
    }
    if(state.status==='failed')assert.fail(state.error)
    await new Promise(resolve=>setTimeout(resolve,25))
  }
  assert.fail('approval not reached')
})
