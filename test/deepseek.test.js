import test from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import fs from 'node:fs'
import {ask,listModels,providers,testConnection} from '../core/llm/client.js'
import {flash,pro,normalizeDeepSeekModel} from '../core/llm/deepseek.js'
import {createProviderStore,publicProfiles,restoreProfile} from '../core/llm/profile-store.js'
import {safeCleanup} from '../core/runtime/project-store.js'

const old={id:'deep',provider:'deepseek',baseUrl:'https://api.deepseek.com/v1',
  model:'deepseek-v4.1-flash',apiKey:'test-only-secret',active:true,lastLatencyMs:315,
  fetchedModels:[pro,'deepseek-chat',flash,pro]}

test('DeepSeek migrates legacy aliases and preserves both official models, credentials and role bindings',t=>{
  fs.mkdirSync('tmp',{recursive:true})
  const dir=fs.mkdtempSync(path.resolve('tmp/ds-'))
  t.after(()=>safeCleanup(dir))
  const store=createProviderStore(dir)
  const relay={...old,id:'relay',provider:'relay',model:'vendor/flash',active:false}
  const custom={...old,id:'other',baseUrl:'https://api.deepseek.com.example.org',active:false}
  const official=[flash,pro].map(model=>({...old,id:model,model,active:false}))
  fs.writeFileSync(path.join(dir,'providers.json'),JSON.stringify({updatedAt:new Date().toISOString(),
    profiles:[old,relay,custom,...official],roleRouting:{fastProfileId:old.id}}))
  const saved=store.load(),[p,r,c,...current]=publicProfiles(saved).profiles
  assert.equal(p.model,flash)
  assert.deepEqual(p.fetchedModels,[pro,flash])
  assert.equal(p.lastLatencyMs,null)
  assert.equal(saved.roleRouting.fastProfileId,old.id)
  assert.equal(p.apiKey,'')
  assert.equal(restoreProfile(p,saved).apiKey,old.apiKey)
  assert.equal(restoreProfile({...p,baseUrl:custom.baseUrl},saved).apiKey,'')
  assert.equal(r.model,relay.model)
  assert.equal(c.model,custom.model)
  assert.deepEqual(c.fetchedModels,old.fetchedModels)
  assert.deepEqual(current.map(({model,lastLatencyMs,fetchedModels})=>({model,lastLatencyMs,fetchedModels})),
    official.map(({model,lastLatencyMs})=>({model,lastLatencyMs,fetchedModels:[pro,flash]})))
  for(const alias of ['deepseek-chat',old.model,'deepseek-v4-flash','deepseek-v4-flash-vision-exp','deepseek-reasoner','  '])
    assert.equal(normalizeDeepSeekModel(alias),flash)
  assert.equal(normalizeDeepSeekModel('custom-model'),'custom-model')
})

test('DeepSeek model list reports the official models returned by the endpoint',async t=>{
  const vendor=providers().find(p=>p.id==='deepseek')
  assert.deepEqual(vendor.models,[flash,pro])
  let data=old.fetchedModels.map(id=>({id})),status=200
  t.mock.method(globalThis,'fetch',async(url,options)=>{
    assert.equal(url,old.baseUrl+'/models')
    assert.equal(options.headers.Authorization,'Bearer '+old.apiKey)
    return Response.json({data},{status})
  })
  assert.deepEqual(await listModels(old),[flash,pro])
  for(const id of [flash,pro]){
    data=[{id}]
    assert.deepEqual(await listModels({...old,model:id}),[id])
  }
  data=[{id:'deepseek-chat'}]
  await assert.rejects(listModels(old),/未返回可用官方模型/)
  status=401
  await assert.rejects(listModels(old),/401/)
})

test('DeepSeek connection and agent requests share the stable API ID, relay IDs remain unchanged',async()=>{
  const calls=[]
  const fetchImpl=async(url,init)=>{
    calls.push({url,...JSON.parse(init.body)})
    return Response.json({choices:[{message:{content:'{"summary":"ok"}'}}]})
  }
  for(const [model,expected] of [[old.model,flash],['deepseek-chat',flash],[flash,flash],[pro,pro]]){
    calls.length=0
    assert.equal((await testConnection({...old,model},{fetchImpl})).model,expected)
    for(const effort of ['medium','low','high'])await ask({...old,model,reasoningEffort:effort},{prompt:'check',fetchImpl})
    assert.ok(calls.every(c=>c.model===expected&&c.url===old.baseUrl+'/chat/completions'))
    assert.deepEqual(calls.map(c=>c.reasoning_effort),[undefined,undefined,'low','high'])
  }
  await ask({...old,provider:'relay',baseUrl:'https://relay.example/v1'},{prompt:'check',fetchImpl})
  assert.equal(calls.at(-1).model,old.model)
  assert.equal(calls.at(-1).reasoning_effort,'medium')
})
