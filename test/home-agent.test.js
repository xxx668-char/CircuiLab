import test from 'node:test'
import assert from 'node:assert/strict'
import {intent} from '../web/js/assistant-intent.js'
import {askText} from '../core/llm/client.js'
import {startServer} from '../server/index.js'
import {safeCleanup} from '../core/runtime/project-store.js'
import path from 'node:path'
import fs from 'node:fs'

test('首页分流不以单个改字授权，连续咨询不创建板',()=>{
  for(const s of ['电机驱动芯片怎么选？','不要改板，讲讲怎么画','两个电机并用呢'])assert.equal(intent(s),'ask')
  assert.equal(intent('设计一块四层智能小车控制板',{hasBoard:true}),'design')
  assert.equal(intent('把选中电源线加粗到0.3mm',{hasBoard:true}),'edit')
  for(const s of ['这条电源线能不能加粗？','看看我刚上传的板','仅检查，不要移动器件'])assert.equal(intent(s,{hasBoard:true}),'read')
  assert.equal(intent('继续上次'),'resume')
})
test('咨询正文流不发送工具，不输出内部推理，密钥跨片段脱敏',async()=>{
  let out=''
  const key='private-check'
  const fetchImpl=async(u,opts)=>{
    const data=JSON.parse(opts.body)
    assert.equal(data.tools,undefined)
    return new Response(['回复pri','vate-check'].map(content=>'data: '+JSON.stringify({choices:[{delta:{content,reasoning_content:'unseen'}}]})+'\n').join(''),{headers:{'content-type':'text/event-stream'}})
  }
  await askText({provider:'deepseek',model:'deepseek-flash',apiKey:key},{prompt:'hi',fetchImpl,onDelta:t=>out+=t})
  assert.equal(out,'回复[已隐藏]')
})
test('无工程问答走独立通道，重复编号不重发',async t=>{
  fs.mkdirSync('tmp',{recursive:true})
  const dataDir=fs.mkdtempSync(path.resolve('tmp/chat-'))
  const {server,url}=await startServer({dataDir,projectsRoot:path.join(dataDir,'projects'),headless:true})
  t.after(()=>{server.closeAllConnections();server.close();safeCleanup(dataDir)})
  const send=()=>fetch(url+'/api/assistant/chat',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({turnId:server.id??='a'.repeat(36),prompt:'USB-C 怎么选',history:[]})})
  const answer=await (await send()).text()
  assert.match(answer,/本地知识库/)
  assert.match(answer,/"done":true/)
  assert.equal((await send()).status,409)
  assert.deepEqual(await (await fetch(url+'/api/tasks')).json(),[])
})

import {effortFor,requestMeter} from '../core/llm/effort.js'
import {ask} from '../core/llm/client.js'
test('按阶段和目标后端确定请求档位，恢复后仍限制实际发送次数',async()=>{
  const opts={provider:'deepseek',model:'deepseek-flash',reasoningEffort:'auto'}
  const calls=[],meter=requestMeter()
  const fetchImpl=async(_,init)=>{
    calls.push(JSON.parse(init.body).reasoning_effort)
    return Response.json({choices:[{message:{content:calls.length===1?'bad':JSON.stringify({summary:'ok'})}}],usage:{prompt_tokens:21,completion_tokens:3}})
  }
  await ask(opts,{stage:'selection',meter,fetchImpl,prompt:'A'})
  await ask(opts,{stage:'wiring',meter,fetchImpl,prompt:'B'})
  await ask({...opts,reasoningEffort:'low'},{stage:'wiring',meter,fetchImpl,prompt:'C'})
  assert.deepEqual(calls,['low','low','high','low'])
  assert.equal(meter.rows[1].retry,true)
  assert.equal(meter.rows[1].inputCount,21)
  const restored=requestMeter([...meter.rows,...meter.rows])
  await assert.rejects(ask(opts,{meter:restored,fetchImpl,prompt:'D'}),/8 次/)
  assert.equal(calls.length,4)
  assert.equal(effortFor({provider:'codex-cli',reasoningEffort:'auto'},'wiring').reasoningEffort,'low')
  assert.equal(effortFor({provider:'agy-cli',model:'gemini-high',reasoningEffort:'auto'},'wiring').model,'gemini-low')
})

import {promptCatalog} from '../core/eda/auto-board/pin-review.js'
import {invokeStructuredStep} from '../core/llm/protocol.js'
test('目录投影保留后排指定型号，不对命令行退出重复三次格式尝试',async()=>{
  const rows=Array.from({length:120},(_,i)=>({part:'C'+(10000+i),name:'unknown',pins:[]}))
  rows[80].manufacturerPart='TB6612FNG(O,C,8,EL'
  rows[87]={...rows[80],part:'C88224',manufacturer:'TOSHIBA',footprint:'SSOP-24-208mil',
    pins:'AO1 AO1 PGND1 PGND1 AO2 AO2 BO2 BO2 PGND2 PGND2 BO1 BO1 VM2 VM3 PWMB BIN2 BIN1 GND STBY VCC AIN1 AIN2 PWMA VM1'.split(' ').map((pinName,i)=>({pinName,pinNumber:String(i+1)}))}
  const shortlist=promptCatalog(rows,'STM32F103C8T6 + TB6612FNG')
  assert.ok(shortlist.length<=44&&shortlist.includes(rows[87]))
  assert.equal(shortlist.includes(rows[80]),false)
  assert.equal(rows.length,120)
  let n=0
  await assert.rejects(invokeStructuredStep(async()=>{n++;throw Object.assign(Error('CLI'),{code:'CLI_EXIT'})}),/CLI/)
  assert.equal(n,1)
})
