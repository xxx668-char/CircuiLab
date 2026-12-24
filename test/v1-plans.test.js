import test from 'node:test'
import assert from 'node:assert/strict'
import {sandbox} from './plan-fixture.mjs'
import {intent} from '../web/js/assistant-intent.js'
const base={profileId:'relay',target:'jlc',requireApproval:true,prompt:'设计一块四层指示灯板，外部限流'}
const apiPlan='assistant/plans'
const key=p=>({sessionId:p.id,version:p.version,digest:p.digest})
test('目标值来自明确变更，咨询和否定不改变计划',async t=>{
  const {api,raw,calls,restart}=await sandbox(t)
  const {id:sessionId}=await api('assistant/sessions',{})
  const {plan:v1}=await api(apiPlan,{sessionId,...base})
  assert.equal(v1.layers,4)
  for(const prompt of ['能不能改两层','先别改','不是让你改两层'])assert.equal(intent(prompt,{followup:true}),'ask')
  const {plan:v2}=await api(apiPlan,{...key(v1),prompt:'把四层改为两层'})
  assert.equal(v2.layers,2)
  assert.match(v2.summary.target,/2 层/)
  assert.equal(v2.requests[0],base.prompt)
  assert.equal(intent('就改两层',{followup:true}),'design')
  const count=calls.length
  await restart()
  const row=await api('assistant/sessions/'+sessionId)
  assert.equal(row.boardPlan.history.at(-1).version,1)
  assert.equal((await raw('assistant/execute',key(v1))).status,409)
  const restored=await api('assistant/restore-plan',{sessionId,version:v2.version,digest:v1.digest,sourceVersion:1})
  assert.equal(restored.version,3)
  assert.equal(restored.layers,4)
  assert.equal(restored.history.length,2)
  assert.equal(calls.length,count)
  assert.equal((await api('tasks')).length,0)
  assert.equal((await raw('assistant/execute',key(v2))).status,409)
})

test('预设计仅接收可信会话中的器件、位置与版本',async t=>{
  const {api,raw,calls}=await sandbox(t)
  const {id:sessionId}=await api('assistant/sessions',{})
  const {plan:p}=await api(apiPlan,{sessionId,...base})
  const n=calls.length,move={ref:'J1',mode:'edge',x:12,y:0,rotation:0}
  const position='assistant/position'
  for(const bad of [{x:999},{ref:'J9'},{mode:'lock'},{rotation:91}]){
    assert.equal((await raw(position,{...key(p),move:{...move,...bad}})).status,409)
  }
  const updated=await api(position,{...key(p),move})
  assert.match(updated.summary.layout,/J1 右侧/)
  assert.equal((await raw(position,{...key(p),move})).status,409)
  assert.equal(calls.length,n)
})

import {sha256} from '../core/eda/modular-edit.js'
import {requireCandidate} from '../server/candidate-adoption.js'
test('只允许在当前修订上采用同源且各项核验通过的候选',()=>{
  const row={id:'L2',key:'geometry',inputHash:'input',passed:true,sha:'alt',readback:true,erc:0,drcCount:0,ratlineCount:0,opens:0}
  const report={pcbHash:'base',schHash:'sheet',comparison:{inputHash:'input',selected:'L1',results:[row]}}
  const job={status:'completed',revision:3,result:{verified:true,report}}
  const preflight={schema:'pcb.preflight.v1',nativeOk:true,pcbHash:'alt',schHash:'sheet',plan:{inputHash:'input'}}
  row.reviewHash=sha256(JSON.stringify(preflight))
  const proof={preflight,candidate:row,passed:true,pcbHash:'alt',schHash:'sheet',readback:true,ercErrorCount:0,drcCount:0,ratlineCount:0,geometry:{opens:0}}
  const input={revision:3,sha:'alt',before:'base'}
  const check=(patch={},request={},pcb='alt',sheet='sheet')=>requireCandidate(job,row,{...proof,...patch},{...input,...request},pcb,sheet)
  assert.equal(check().id,'L2')
  for(const value of [null,{...preflight,size:[66,52]},{...preflight,pcbHash:'base'}])
    assert.throws(()=>check({preflight:value}),/预审/)
  for(const patch of [{passed:false},{drcCount:1},{geometry:{opens:1}},{readback:false},{ercErrorCount:null},{ratlineCount:1},{candidate:{...row,key:'swapped'}}])
    assert.throws(()=>check(patch))
  for(const request of [{revision:2},{sha:'unknown'},{before:'changed'}])assert.throws(()=>check({},request))
  assert.throws(()=>check({}, {},'swapped'))
  assert.throws(()=>check({}, {},'alt','mismatch'))
  row.passed=false
  assert.throws(()=>check())
})

import {verifyPhysicalPorts,portSearch} from '../core/eda/auto-board/circuit-ir.js'
test('不允许用 DNP 电阻代替端子，按每个桥的实际输出网核对独立两针接口',()=>{
  const prompt='左右电机用两针端子，三针传感器接口和 SWD'
  assert.equal(portSearch(prompt).length,3)
  const chip={ref:'U2',device:'TB6612FNG',pins:{1:'L1',2:'L1',3:'L2',4:'R1',5:'R2'},pinNames:{1:'AO1',2:'AO1',3:'AO2',4:'BO1',5:'BO2'}}
  const header=(ref,...nets)=>({ref,footprint:'CONN-TH',pins:Object.fromEntries(nets.map((net,i)=>[i+1,net]))})
  const parts=[chip,header('J1','L1','L2'),header('J2','R1','R2'),header('J3','3V3','S','GND'),header('J4','3V3','SWDIO','SWCLK','GND'),
    {ref:'U1',device:'STM32F103C8T6',pins:{10:'S',34:'SWDIO',37:'SWCLK'}}]
  const check=()=>verifyPhysicalPorts({parts},[],prompt)
  check()
  parts[2].pins[1]='L1'
  assert.throws(check,/B 桥/)
  parts[2].pins[1]='R1'
  parts.push({ref:'R19',footprint:'R0603',role:'不贴装，左电机端子第1位',pins:{1:'L1',2:''}})
  assert.throws(check,/代替外部接口/)
  parts.at(-1).role='DNP 可选下拉'
  check()
  chip.pins[2]='L2'
  assert.throws(check,/AO1/)
})

import {routingAttemptLimit} from '../core/eda/auto-board/comparison.js'
import {withFreshFills} from '../core/eda/modular-edit.js'
test('恢复候选不重新分配已消耗预算',()=>{
  const resume=(n,attempt=0)=>routingAttemptLimit({retryParams:{compareSeed:true,attempt,sharedRetries:n}},4)
  assert.equal(resume(0),1)
  assert.equal(resume(1,1),3)
  assert.equal(resume(undefined,1),2)
  assert.throws(()=>resume(4))
  assert.equal(routingAttemptLimit(null,4),4)
})
test('重铺铜只替换填充，禁止跨网跨层与空结果',()=>{
  const row=(type,id,data)=>JSON.stringify({type,id})+'||'+JSON.stringify(data)
  const board=(net,fill,layerId=1,x=1)=>[row('POUR','a',{netName:net,layerId,path:[1,2]}),
    row('POURED',JSON.stringify(['POURED','a']),{pourFill:fill}),row('COMPONENT','c',{x})].join('|\n')
  const old=board('GND',[1])
  assert.equal(withFreshFills(old,board('GND',[2],1,99)),board('GND',[2]))
  for(const bad of [board('3V3',[2]),board('GND',[]),board('GND',[2],2)])
    assert.throws(()=>withFreshFills(old,bad))
})

import {movePort} from '../server/prelayout.js'
test('明确板边指令不重建原理图，不丢其他约束',()=>{
  const original={backend:'JLCEDA',design:{width:50,height:30,parts:[{ref:'J1',part:'C123',group:'电机',edge:'left',pins:{1:'A',2:'B'},rotation:90},{ref:'J2',group:'电机',locked:true}]},plan:{}}
  const next=movePort(original,'把 J1 移到右边')
  assert.equal(next.design.parts[0].edge,'right')
  assert.equal(next.plan.layoutPolicy,'compare')
  assert.equal(original.design.parts[0].edge,'left')
  assert.deepEqual(next.design.parts[0].pins,original.design.parts[0].pins)
  assert.deepEqual(next.design.parts[1],original.design.parts[1])
  assert.equal(movePort(original,'为什么不把 J1 移到右边？'),undefined)
  assert.throws(()=>movePort(original,'J2移到上边'),/锁定/)
})
