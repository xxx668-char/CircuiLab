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
