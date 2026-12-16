import test from 'node:test'
import assert from 'node:assert/strict'
import {startServer} from '../server/index.js'
import {invokeStructuredStep} from '../core/llm/protocol.js'
import {createStateGraph} from '../core/runtime/state-graph.js'
test('服务仅公开指定的十个模型入口',async t=>{
  const {server,url}=await startServer({dataDir:'tmp/verify/registry',smoke:true})
  t.after(()=>server.close())
  const providers=await (await fetch(url+'/api/providers')).json()
  assert.deepEqual(providers.map(p=>p.id),['codex-cli','gemini-cli','relay','openrouter','custom','deepseek','openai','gemini','qwen','glm'])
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
