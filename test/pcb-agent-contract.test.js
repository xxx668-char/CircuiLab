import assert from 'node:assert/strict'
import test from 'node:test'
import {assertContract,digestPlan,errorResult,gateResult,reference,rollbackResult,taskResult,violation} from '../core/agent/contracts.js'

test('PCB v1 contracts bound results and exclude board data and file paths',()=>{
  const snapshotRef=reference(),transactionId=reference()
  const checks=['format','geometry','native'].map(id=>({id,status:'passed'}))
  const violations=Array.from({length:20},(_,i)=>violation('DECOUPLING_DISTANCE','warning','U1.'+i,5.314,3,'Move the bypass capacitor closer'))
  const gate=gateResult({checks,violations,violationTotal:80,snapshotRef})
  assert.equal(gate.passed,true)
  assert.equal(gate.violations.length,10)
  assert.equal(gate.violation_total,80)
  assert.throws(()=>assertContract({...gate,board:{pads:[]}}),/Invalid/)
  assert.throws(()=>assertContract({...gate,snapshot_ref:'C:/private/board.kicad_pcb'}),/Invalid/)
  assert.throws(()=>assertContract({...gate,violations}),/Invalid/)
  assert.equal(gateResult({checks:[...checks.slice(0,2),{id:'native',status:'unavailable'}],snapshotRef}).passed,false)
  assert.equal(taskResult('inspect',transactionId,snapshotRef,'3-layer PCB').schema,'pcb.task.v1')
  assert.equal(errorResult('INVALID_SCOPE','input','Invalid target',snapshotRef).schema,'pcb.error.v1')
  assert.equal(rollbackResult(transactionId,snapshotRef,true).restored,true)
  assert.equal(digestPlan([{z:1,a:2}]),digestPlan([{a:2,z:1}]))
})

import fs from 'node:fs'
import path from 'node:path'
import {createPcbTools,PCB_TOOLS} from '../core/agent/pcb-tools.js'
import {parseBoardText} from '../core/eda/board-loader.js'
import {sha256} from '../core/eda/modular-edit.js'
import {safeCleanup} from '../core/runtime/project-store.js'

const fixture='(kicad_pcb (net 1 "3V3")(net 2 "GND")(gr_rect (start 0 0)(end 30 20)(layer "Edge.Cuts"))'+
  '(footprint "Maker"(layer "F.Cu")(at 4 10)(property "Reference" "U1")(pad "1" smd rect(at 0 0)(size .8 .8)(layers "F.Cu")(net 1)))'+
  '(footprint "Cap"(layer "F.Cu")(at 10 10)(property "Reference" "C1")(pad "1" smd rect(at 0 0)(size .8 .8)(layers "F.Cu")(net 1))'+
  '(pad "2" smd rect(at 0 2)(size .8 .8)(layers "F.Cu")(net 2)))'+
  '(segment (start 4 10)(end 10 10)(width .2)(layer "F.Cu")(net 1)))'

test('bounded repair plans improve decoupling and failed batches preserve prior verified bytes',async t=>{
  fs.mkdirSync('tmp',{recursive:true})
  const workspace=fs.mkdtempSync(path.resolve('tmp/pcb-agent-'))
  t.after(()=>safeCleanup(workspace))
  const revisionDir=path.join(workspace,'revisions','rev-001'),name='fixture.kicad_pcb'
  const file=path.join(workspace,name)
  fs.writeFileSync(file,fixture)
  const source={file,name,text:fixture,board:parseBoardText(fixture,name),sha256:sha256(fixture)}
  const design={parts:[{ref:'U1',pinNames:{1:'VDD'}}]}
  let nativeCalls=0
  const pcb=createPcbTools({source,workspace,revisionDir,design,mode:'edit',verifyNative:async()=>{
    nativeCalls++
    return {passed:true,drcCount:0,ratlineCount:0}
  }})
  assert.deepEqual(pcb.tools,PCB_TOOLS)
  const parts=await pcb.call('pcb_inspect')
  const pads=await pcb.call('pcb_inspect',{kind:'pad'})
  const initial=parts.snapshot_ref
  const gate=await pcb.call('pcb_verify',{snapshot_ref:initial})
  assert.equal(gate.violations.find(v=>v.code==='DECOUPLING_DISTANCE').actual,6)
  const token=(items,label)=>items.targets.find(x=>x.label===label).ref
  const move={op:'move',target_ref:token(parts,'C1'),toward_ref:token(pads,'U1.1'),distance_mm:1}
  const plan=[move]
  const valid=await pcb.call('pcb_apply_plan',{snapshot_ref:initial,plan})
  assert.equal(valid.gate.passed,true)
  assert.deepEqual(valid.diff.decoupling,[{pin:'U1.1',before_mm:6,after_mm:5}])
  const accepted=valid.gate.snapshot_ref
  const first=pcb.publish()
  assert.equal(first.artifact.before,source.sha256)
  const invalid={op:'set_width',target_ref:token(parts,'GND'),width_mm:.4}
  for(let i=0;i<3;i++){
    const rejected=await pcb.call('pcb_apply_plan',{snapshot_ref:accepted,plan:[move,invalid]})
    assert.equal(rejected.gate.passed,false)
    assert.equal(rejected.gate.violations[0].code,'EDIT_REJECTED')
    assert.equal(rejected.gate.snapshot_ref,accepted)
    assert.equal(rejected.diff.changed,0)
  }
  assert.equal((await pcb.call('pcb_apply_plan',{snapshot_ref:accepted,plan})).gate.violations[0].code,'REPAIR_BUDGET_EXHAUSTED')
  assert.equal(nativeCalls,2)
  assert.equal(sha256(fs.readFileSync(first.artifact.file)),first.artifact.sha256)
  assert.equal(sha256(fs.readFileSync(file)),source.sha256)
  assert.deepEqual(pcb.publish(),first)
  const restored=await pcb.call('pcb_rollback',{snapshot_ref:initial,transaction_id:parts.transaction_id})
  assert.equal(restored.restored,true)
  assert.deepEqual(pcb.publish(),{})
})

import {startServer} from '../server/index.js'
import {runPcbTask as runHarnessTool} from '../adapters/harness/client.mjs'

test('Harness loopback adapter accepts only the configured project and read operations',async t=>{
  fs.mkdirSync('tmp',{recursive:true})
  const dataDir=fs.mkdtempSync(path.resolve('tmp/harness-'))
  t.after(()=>safeCleanup(dataDir))
  const name='adapter.kicad_pcb',projectId=sha256(name+sha256(Buffer.from(fixture))).slice(0,24)
  const token='local-test-'.repeat(4)
  const {url,server}=await startServer({dataDir,projectsRoot:path.join(dataDir,'projects'),headless:true,
    pcbHarness:{token,projectId},verifyNative:async()=>({passed:true,drcCount:0,ratlineCount:0})})
  t.after(()=>{server.closeAllConnections();server.close()})
  async function post(route,body){
    return fetch(url+'/api/'+route,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)})
  }
  const opened=await post('boards/open',{name,text:fixture})
  assert.equal(opened.status,200)
  assert.equal((await opened.json()).projectId,projectId)
  const rejected=await post('pcb/run-task',{operation:'verify'})
  assert.equal(rejected.status,403)
  assert.equal((await rejected.json()).code,'HARNESS_UNAUTHORIZED')
  const got=await runHarnessTool({baseUrl:url,token,operation:'verify'})
  assert.equal(got.task.schema,'pcb.task.v1')
  assert.equal(got.gate.passed,true)
  assert.doesNotMatch(JSON.stringify(got),/adapter\.kicad_pcb|workspaceDir/)
  await assert.rejects(runHarnessTool({baseUrl:'https://example.org:443',token,operation:'verify'}),/loopback/)
  await assert.rejects(runHarnessTool({baseUrl:url,token,operation:'apply'}),/Unsupported/)
})

import {transferCopperFill} from '../core/agent/native-repour.js'

test('native copper rebuild transfers only existing fill records into the isolated candidate',()=>{
  const line=(type,id,value)=>JSON.stringify({type,id})+'||'+JSON.stringify(value)+'|'
  const before=[line('COMPONENT','u',{x:2}),line('POUR','pour',{layerId:1}),
    line('POURED','["POURED","pour"]',{pourFill:[1]}),''].join('\n')
  const rebuilt=[line('COMPONENT','u',{x:999}),line('POUR','pour',{layerId:1}),
    line('POURED','["POURED","pour"]',{pourFill:[2]}),''].join('\n')
  const out=transferCopperFill(before,rebuilt)
  assert.equal(out,before.replace('"pourFill":[1]','"pourFill":[2]'))
  assert.throws(()=>transferCopperFill(before,rebuilt.replace('POURED\\",\\"pour','POURED\\",\\"other')),/不一致/)
})
import {runReActAgent} from '../core/agent/react-loop.js'
import {makeTaskSummary,pcbPrompt,taskSummaryPrefix,PCB_PROMPT_BYTES,TASK_SUMMARY_BYTES,designAttemptSummary} from '../core/agent/task-summary.js'

test('bounded task summary deduplicates 12 blockers and keeps the candidate, target and budget',()=>{
  const snapshot=reference(),passed=reference()
  const violations=Array.from({length:12},(_,i)=>violation('TRACK_CLEARANCE','error',i===11?'PA8':'NET'+i,0.12,0.18,'复核走线'))
  const report={total:13,violations:[...violations,violations[11]]}
  const summary=makeTaskSummary({constraints:{layers:2,width_mm:70,height_mm:24,key_nets:['PA8']},
    current:snapshot,lastVerified:passed,reports:[report],plans:['reroute_net PA8 → TRACK_CLEARANCE'],targets:['PA8'],used:1,cap:4})
  const audit={...summary.blockers,items:undefined}
  assert.deepEqual(audit,{total:12,reported_findings:13,truncated:true,items:undefined})
  assert.equal(summary.blockers.items.length,10)
  assert.deepEqual(summary.blockers.items[0],{code:'TRACK_CLEARANCE',target:'PA8',actual:.12,required:.18})
  const prefix=taskSummaryPrefix(summary)
  assert.ok(Buffer.byteLength(prefix)<=TASK_SUMMARY_BYTES)
  const composed=pcbPrompt({summary,instructions:'instructions',required:{request:'保留双层板'},clean:value=>structuredClone(value),
    optional:{notes:['字'.repeat(20000)],observations:[{tool:'pcb_inspect',detail:'摘要'}]}})
  const prompt=composed.prefix+composed.prompt
  assert.ok(Buffer.byteLength(prompt)<=PCB_PROMPT_BYTES)
  assert.equal(JSON.parse(prompt.split('\n')[1]).last_verified_snapshot_ref,passed)
  assert.deepEqual(JSON.parse(prompt.split('\n')[1]).repair_budget,{used:1,limit:4,remaining:3})
  assert.doesNotMatch(prompt,/字{10}/)
  const mixed=[{tool:'pcb_apply_plan'}, {tool:'pcb_verify'}, {tool:'pcb_inspect',page:0}, {tool:'pcb_inspect',page:24}]
  const replay=pcbPrompt({summary,instructions:'instructions',required:{request:'保留双层板'},clean:value=>structuredClone(value),
    optional:{observations:mixed.slice(-2)}})
  const [,retained,,turnInput]=(replay.prefix+replay.prompt).split('\n')
  assert.deepEqual(JSON.parse(turnInput).observations,mixed.slice(-2))
  const state=JSON.parse(retained)
  assert.equal(state.current_snapshot_ref,snapshot)
  assert.equal(state.blockers.items[0].target,'PA8')
  assert.equal(state.blockers.total,12)
  assert.equal(state.repair_budget.remaining,3)
})

test('model receives an earlier rejected batch after unrelated inspections and re-verification',async t=>{
  fs.mkdirSync('tmp',{recursive:true})
  const workspace=fs.mkdtempSync(path.resolve('tmp/task-summary-'))
  t.after(()=>safeCleanup(workspace))
  const name='fixture.kicad_pcb',file=path.join(workspace,name)
  fs.writeFileSync(file,fixture)
  const source={file,name,text:fixture,board:parseBoardText(fixture,name),sha256:sha256(fixture)}
  const snapshots=[]
  const gateResult={passed:true,drcCount:0,ratlineCount:0}
  let checks=0,initial,cap,cpuPin
  const response=(tool,args)=>({summary:'工程任务',tool,args})
  const result=await runReActAgent({source,workspace,mode:'edit',scope:{nets:['3V3']},
    verifyNative:async()=>++checks===2?{passed:false,drcCount:3,ratlineCount:0}:gateResult,
    client:({prompt,observations})=>{
      assert.ok(Buffer.byteLength(prompt)<=PCB_PROMPT_BYTES)
      assert.match(prompt,/^后端任务摘要\n/)
      snapshots.push(JSON.parse(prompt.split('\n')[1]))
      const recent=observations.at(-1)&&JSON.parse(observations.at(-1).detail)
      switch(snapshots.length){
        case 1:return response('pcb_inspect',{kind:'component'})
        case 2:
          initial=recent.snapshot_ref
          cap=recent.targets.find(target=>target.label==='C1').ref
          return response('pcb_inspect',{kind:'pad'})
        case 3:
          cpuPin=recent.targets.find(target=>target.label==='U1.1').ref
          return response('pcb_verify',{snapshot_ref:initial})
        case 4:return response('pcb_apply_plan',{snapshot_ref:initial,
          plan:[{op:'move',target_ref:cap,toward_ref:cpuPin,distance_mm:1}]})
        case 5:return response('pcb_inspect',{kind:'net'})
        case 6:return response('pcb_inspect',{kind:'component'})
        case 7:
          assert.deepEqual(observations.map(o=>o.tool),['pcb_inspect','pcb_inspect'])
          return response('pcb_verify',{snapshot_ref:initial})
        default:return {summary:'完成'}
      }
    }})
  assert.equal(result.observations.length,7)
  assert.equal(checks,3)
  for(const summary of snapshots.slice(4)){
    assert.equal(summary.current_snapshot_ref,initial)
    assert.equal(summary.last_verified_snapshot_ref,initial)
    assert.deepEqual(summary.repair_budget,{used:1,limit:4,remaining:3})
    assert.deepEqual(summary.blockers.items,[{code:'NATIVE_DRC',target:'PCB',actual:3,required:0}])
    assert.deepEqual(summary.tried_plans,['move C1 → NATIVE_DRC'])
  }
  assert.equal(sha256(fs.readFileSync(file)),source.sha256)
})

test('routing summary labels PA8 search failure without treating an unverified draft as a snapshot',()=>{
  const failures=[
    ...Array.from({length:3},()=>({error:'空间不足，无法保证 J1 与其他器件、固定孔和板边的间距'})),
    {error:'PA8 搜索空间过大',sampleViolations:[{net:'PA8',pins:['J4.2','U1.29']}]}
  ]
  const summary=designAttemptSummary({width:70,height:24,layers:2},
    {attempts:failures,repairHistory:failures.map((_,attempt)=>({attempt,repair:{widenBoard:attempt===3},passed:false}))})
  assert.equal(summary.current_snapshot_ref,null)
  assert.equal(summary.last_verified_snapshot_ref,null)
  assert.equal(summary.blockers.total,1)
  assert.equal(summary.blockers.reported_findings,1)
  assert.deepEqual(summary.blockers.items[0],{code:'ROUTING_SEARCH_LIMIT',target:'PA8',actual:null,required:null})
  assert.deepEqual(summary.failed_pins,['J4.2','U1.29'])
  assert.deepEqual(summary.repair_budget,{used:4,limit:4,remaining:0})
  assert.equal(summary.tried_plans.length,4)
})

import http from 'node:http'
import {prepareEngineering} from '../server/engineering.js'
import {redact} from '../core/runtime/project-store.js'

test('continued design passes the previous PA8 failure and both budgets to the model',async t=>{
  fs.mkdirSync('tmp',{recursive:true})
  const workspace=fs.mkdtempSync(path.resolve('tmp/task-summary-retry-'))
  const agent=path.join(workspace,'revisions','rev-001','agent')
  fs.mkdirSync(agent,{recursive:true})
  fs.writeFileSync(path.join(agent,'design.json'),JSON.stringify({width:70,height:24,layers:2}))
  const attempts=[...Array.from({length:3},()=>({error:'无法保证 J1 与其他器件'})),
    {error:'PA8 搜索空间过大',sampleViolations:[{net:'PA8',pins:['J4.2','U1.29']}]}]
  const repairHistory=attempts.map((_,attempt)=>({attempt,passed:false}))
  fs.writeFileSync(path.join(agent,'drc-report.json'),JSON.stringify({passed:false,attempts,repairHistory}))
  let input
  const model=http.createServer(async(req,res)=>{
    let body=''
    for await(const chunk of req)body+=chunk
    input=JSON.parse(body).messages.at(-1).content
    res.setHeader('content-type','application/json')
    const plan={summary:'验证后端摘要',design:{parts:[
      {ref:'R1',footprint:'R_0603',pins:{1:'',2:'LINK'}},
      {ref:'R2',footprint:'R_0603',pins:{1:'LINK',2:''}}
    ]}}
    res.end(JSON.stringify({choices:[{message:{content:JSON.stringify(plan)}}]}))
  })
  t.after(()=>{model.closeAllConnections();model.close();safeCleanup(workspace)})
  await new Promise(resolve=>model.listen(0,'127.0.0.1',resolve))
  const ctx={workspace,revision:2,plan:{attachments:[]},clean:value=>redact(value),emit:()=>{},signal:AbortSignal.timeout(10000)}
  await prepareEngineering(ctx,{prompt:'继续先前设计',target:'kicad',layers:2,provider:'relay',
    baseUrl:'http://127.0.0.1:'+model.address().port+'/v1',model:'integration'})
  assert.match(input,/^后端任务摘要\n/)
  const summary=JSON.parse(input.split('\n')[1])
  assert.equal(summary.current_snapshot_ref,null)
  assert.equal(summary.blockers.items[0].code,'ROUTING_SEARCH_LIMIT')
  assert.equal(summary.blockers.items[0].target,'PA8')
  assert.deepEqual(summary.failed_pins,['J4.2','U1.29'])
  assert.deepEqual(summary.previous_repair_budget,{used:4,limit:4,remaining:0})
  assert.deepEqual(summary.repair_budget,{used:0,limit:4,remaining:4})
})
