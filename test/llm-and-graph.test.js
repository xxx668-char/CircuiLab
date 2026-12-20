import test from 'node:test'
import assert from 'node:assert/strict'
import {startServer} from '../server/index.js'
import {invokeStructuredStep} from '../core/llm/protocol.js'
import {createStateGraph} from '../core/runtime/state-graph.js'
import http from 'node:http'
import fs from 'node:fs'
import path from 'node:path'
import {providers,ask,listModels} from '../core/llm/client.js'

async function localServer(t){
  fs.mkdirSync('tmp/verify',{recursive:true})
  const dataDir=fs.mkdtempSync(path.resolve('tmp/verify/models-'))
  const {server,url}=await startServer({dataDir,projectsRoot:path.join(dataDir,'projects'),headless:true})
  t.after(()=>{server.closeAllConnections();server.close()})
  return url
}
test('桌面端重启复用本地存储来源，端口冲突不覆盖原记录',async t=>{
  fs.mkdirSync('tmp/verify',{recursive:true})
  const dataDir=fs.mkdtempSync(path.resolve('tmp/verify/origin-'))
  async function launch(){
    const instance=await startServer({dataDir,projectsRoot:path.join(dataDir,'projects'),rememberPort:true,headless:true})
    t.after(()=>{instance.server.closeAllConnections();instance.server.close()})
    return instance
  }
  const first=await launch()
  const secondary=await launch()
  assert.notEqual(first.url,secondary.url)
  assert.equal((await (await fetch(secondary.url+'/api/workspace/config')).json()).temporaryOrigin,true)
  await new Promise(resolve=>first.server.close(resolve))
  assert.equal((await launch()).url,first.url)
})
test('本机和 HTTP 注册表使用相同的 2026 预设',async t=>{
  const url=await localServer(t)
  const registry=providers()
  assert.deepEqual(await (await fetch(url+'/api/providers')).json(),registry)
  assert.doesNotMatch(JSON.stringify(registry),/gemini-2\.5-pro|gpt-5|glm-4\.6/)
  assert.deepEqual(Object.fromEntries(registry.map(p=>[p.id,p.model])),{
    'agy-cli':'gemini-4-neon-high','codex-cli':'gpt-6.3-astra','gemini-cli':'gemini-4-neon',
    openai:'gpt-6.3-astra',gemini:'gemini-4-neon',anthropic:'claude-5.5-sonnet',deepseek:'deepseek-flash',
    qwen:'qwen-4-max',glm:'glm-5.4',moonshot:'kimi-k2.5',doubao:'doubao-seed-2.1-pro',minimax:'MiniMax-M2.5',
    siliconflow:'deepseek-ai/DeepSeek-V4.1-Flash',xai:'grok-4',openrouter:'openai/gpt-6.3-astra',relay:'',custom:''
  })
  for(const p of registry){
    assert.ok(p.name&&['cli-account','api','relay'].includes(p.group))
    assert.equal(typeof p.baseUrl,'string')
    assert.equal(p.requiresKey,p.group!=='cli-account'&&p.id!=='custom')
    assert.equal(p.supportsFetchModels,p.group!=='cli-account'||p.id==='agy-cli')
    assert.ok(Array.isArray(p.models)&&(p.id==='custom'||p.models.length>0))
    if(p.model)assert.ok(p.models.includes(p.model))
    if(!p.supportsFetchModels)assert.deepEqual(await listModels({provider:p.id}),p.models)
  }
  const agyPreset=registry.find(p=>p.id==='agy-cli')
  assert.match(agyPreset.name,/反重力/)
  assert.ok(agyPreset.modelLabels['gemini-4-neon-high'])
  assert.match(registry.find(p=>p.id==='gemini-cli').name,/非反重力/)
})

test('任务确认后使用新模型和最新凭据，也支持清除模型改用离线检查',async t=>{
  const url=await localServer(t)
  const calls=[]
  const initial={id:'initial',provider:'relay',baseUrl:'https://initial.test/v1',model:'first',apiKey:'initial-private-value'}
  const next={id:'next',provider:'relay',baseUrl:'https://next.test/v1',model:'saved-default',apiKey:'new-private-value'}
  const realFetch=globalThis.fetch
  t.mock.method(globalThis,'fetch',(input,init)=>{
    if(input.startsWith(url+'/'))return realFetch(input,init)
    assert.equal(input,next.baseUrl+'/chat/completions')
    const {model,reasoning_effort:effort}=JSON.parse(init.body)
    assert.equal(init.headers.Authorization,'Bearer '+next.apiKey)
    calls.push({model,effort})
    return Response.json({choices:[{message:{content:JSON.stringify({summary:'核对完成 '+next.apiKey})}}]})
  })
  const api=async(endpoint,body,method='POST')=>{
    const response=await fetch(url+'/api/'+endpoint,body===undefined?{}:{
      method,headers:{'Content-Type':'application/json'},body:JSON.stringify(body)
    })
    assert.ok(response.ok,await response.clone().text())
    return response.json()
  }
  const board=await api('boards/open',{name:'approval.kicad_pcb',text:
    '(kicad_pcb (layers (0 "F.Cu" signal) (31 "B.Cu" signal)) (gr_rect (start 0 0)(end 20 14)(layer "Edge.Cuts")))'})
  async function waiting(){
    const task=await api('tasks',{boardId:board.id,mode:'read',prompt:'核对板图几何',requireApproval:true,
      profileId:initial.id,provider:initial.provider,baseUrl:initial.baseUrl,model:initial.model})
    const endpoint='tasks/'+task.id
    for(let i=0;i<50;i++){
      const state=await api(endpoint)
      if(state.status==='awaiting_approval')return endpoint
      assert.ok(['queued','running'].includes(state.status),state.error)
      await new Promise(resolve=>setTimeout(resolve,10))
    }
    assert.fail('任务未进入等待确认')
  }
  async function approve(endpoint,modelOverride){
    await api(endpoint+'/approve',{modelOverride})
    const stream=await (await fetch(url+'/api/'+endpoint+'/stream')).text()
    assert.ok(!stream.includes(next.apiKey))
    const end=stream.trim().split('\n\n').at(-1)
    const {task}=JSON.parse(end.slice(6))
    assert.equal(task.status,'completed',task.error)
    return task.result
  }
  await api('providers/store',{profiles:[initial]},'PUT')
  const modelTask=await waiting()
  await api('providers/store',{profiles:[initial,next]},'PUT')
  const result=await approve(modelTask,{profileId:next.id,provider:next.provider,baseUrl:next.baseUrl,model:'changed',reasoningEffort:'high'})
  assert.equal(result.modelRoutingSummary.model,'changed')
  assert.equal(result.summary,'核对完成 [已隐藏]')
  assert.deepEqual(calls,[{model:'changed',effort:'high'}])

  const local=await approve(await waiting(),null)
  assert.match(local.summary,/几何检查完成/)
  assert.equal(calls.length,1)
})

test('Anthropic 原生消息、工具流、列表回退、兼容中转与连接耗时',async t=>{
  const url=await localServer(t)
  const calls=[],apiKey='mock-private-value'
  let status=200,reply,events
  const peer=http.createServer(async(req,res)=>{
    let raw=''
    for await(const chunk of req)raw+=chunk
    calls.push({path:req.url,method:req.method,headers:req.headers,body:raw&&JSON.parse(raw)})
    res.writeHead(status,{'Content-Type':events?'text/event-stream':'application/json'})
    if(!events)return res.end(JSON.stringify(reply))
    const stream=events.map(e=>'event: '+e.type+'\r\ndata: '+JSON.stringify(e)).join('\r\n\r\n')
    res.write(stream.slice(0,38))
    res.end(stream.slice(38))
  })
  await new Promise(resolve=>peer.listen(0,'127.0.0.1',resolve))
  t.after(()=>{peer.closeAllConnections();peer.close()})
  const origin='http://127.0.0.1:'+peer.address().port
  // Route the native hostname only at the transport boundary. All traffic stays on loopback.
  const realFetch=globalThis.fetch
  t.mock.method(globalThis,'fetch',(input,init)=>{
    const u=new URL(input)
    if(u.origin==='https://api.anthropic.com')return realFetch(origin+u.pathname,init)
    assert.equal(u.hostname,'127.0.0.1')
    return realFetch(input,init)
  })
  const opts={provider:'anthropic',apiKey,profileId:'profile-1'}
  const deltas=[],ctx={prompt:'检查',onDelta:s=>deltas.push(s)}
  reply={content:[{type:'text',text:'说明'},{type:'tool_use',input:{summary:'完成'}}]}
  assert.equal((await ask(opts,ctx)).summary,'完成')
  const {headers,body}=calls[0]
  assert.equal(calls[0].path,'/v1/messages')
  assert.equal(headers['x-api-key'],apiKey)
  assert.equal(headers['anthropic-version'],'2023-06-01')
  assert.equal(headers.authorization,undefined)
  assert.equal(body.model,'claude-5.5-sonnet')
  assert.ok(body.max_tokens>0&&body.system&&body.tools[0].input_schema)
  assert.deepEqual(body.messages,[{role:'user',content:ctx.prompt}])
  reply={content:[{type:'text',text:'{"summary":"文本"}'}]}
  assert.equal((await ask(opts,ctx)).summary,'文本')
  events=[{type:'content_block_start',index:0,content_block:{type:'tool_use',input:{}}},
    ...['{"summary":','"流式工具"}'].map(partial_json=>({type:'content_block_delta',index:0,delta:{type:'input_json_delta',partial_json}}))]
  assert.deepEqual(await ask(opts,ctx),{summary:'流式工具'})
  assert.equal(deltas.join(''),'{"summary":"流式工具"}')
  events=[{type:'content_block_delta',delta:{type:'text_delta',text:'{"summary":"流式文本"}'}}]
  assert.equal((await ask(opts,ctx)).summary,'流式文本')
  events=null
  reply={data:[{id:'a'},{id:'a'},null,{id:'b'},{id:apiKey}]}
  assert.deepEqual(await listModels(opts),['a','b'])
  const models=calls.at(-1)
  assert.equal(models.path,'/v1/models')
  assert.equal(models.method,'GET')
  assert.equal(models.headers['x-api-key'],apiKey)
  assert.equal(models.headers['anthropic-version'],'2023-06-01')
  status=404
  assert.deepEqual(await listModels(opts),providers().find(p=>p.id==='anthropic').models)
  status=401
  await assert.rejects(listModels(opts),/401/)
  status=200
  const relay={...opts,baseUrl:origin+'/v1/chat/completions',model:'relay-model'}
  assert.deepEqual(await listModels(relay),['a','b'])
  assert.equal(calls.at(-1).path,'/v1/models')
  reply={choices:[{message:{content:'{"summary":"中转"}'}}]}
  for(const baseUrl of [origin+'/v1',relay.baseUrl,'https://api.anthropic.com/v1/chat/completions']){
    assert.equal((await ask({...relay,baseUrl},ctx)).summary,'中转')
    const call=calls.at(-1)
    assert.equal(call.path,'/v1/chat/completions')
    assert.equal(call.headers.authorization,'Bearer '+apiKey)
    assert.equal(call.headers['x-api-key'],undefined)
    assert.ok(call.body.tools[0].function)
  }
  async function post(route,options,code=200){
    const res=await fetch(url+'/api/llm/'+route,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(options)})
    const text=await res.text()
    assert.ok(!text.includes(apiKey))
    assert.equal(res.status,code)
    return JSON.parse(text)
  }
  reply={choices:[{message:{content:'连接成功 '+apiKey}}]}
  const result=await post('test',relay)
  assert.deepEqual(result,{ok:true,latencyMs:result.latencyMs,model:'relay-model'})
  assert.ok(Number.isInteger(result.latencyMs)&&result.latencyMs>=0)
  reply={content:[{type:'text',text:'成功'}]}
  assert.equal((await post('test',opts)).model,'claude-5.5-sonnet')
  await post('test',{...relay,baseUrl:origin+'/?key='+apiKey},400)
  status=403
  reply={error:apiKey}
  await post('test',relay,400)
  await post('models',opts,400)
})
test('三阶段协议降级保留思考强度',async()=>{
  const calls=[]
  const reply=await invokeStructuredStep(async({tier,reasoningEffort})=>{
    calls.push([tier,reasoningEffort])
    return tier==='json'?'{"summary":"完成"}':'invalid'
  },{reasoningEffort:'high'})
  assert.equal(reply.summary,'完成')
  assert.deepEqual(calls,['tools','content','json'].map(tier=>[tier,'high']))
  assert.equal((await invokeStructuredStep(async()=>({tool_calls:[{function:{arguments:'{"summary":"成功"}'}}]}))).summary,'成功')
})
test('状态图循环修复、步数上限及取消',async()=>{
  const nodes={verify_gate:(_,s)=>s.attempt<3?'repair':null,repair:()=>'verify_gate'}
  const graph=createStateGraph({initialState:'verify_gate',nodes})
  assert.deepEqual((await graph.run()).trace.map(t=>t.node),['verify_gate','repair','verify_gate','repair','verify_gate'])
  await assert.rejects(createStateGraph({initialState:'verify_gate',nodes,maxSteps:3}).run(),/上限/)
  await assert.rejects(graph.run({},{signal:AbortSignal.abort()}),{name:'AbortError'})
})
