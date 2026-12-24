import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import {sandbox} from './plan-fixture.mjs'
const plans='assistant/plans',sessions='assistant/sessions',run='assistant/execute'
const initial={prompt:'设计一块两层指示灯板，外部限流',target:'jlc',profileId:'relay',requireApproval:true}
const key=p=>({sessionId:p.id,version:p.version,digest:p.digest})
test('计划 · 复用电气规格调整接口，重启、旧版、并发和丢响应仅建一个工程',async t=>{
  const {api,raw,calls,restart,projectsRoot}=await sandbox(t)
  const {id:sessionId}=await api(sessions,{})
  const {plan:p}=await api(plans,{...initial,sessionId})
  assert.equal(p.state,'ready',p.error)
  assert.equal(p.layers,2)
  assert.equal(p.summary.parts.length,2)
  const before=calls.length
  const {plan:q}=await api(plans,{...key(p),prompt:'把 J1 移到右侧'})
  assert.equal(q.state,'ready',q.error)
  assert.match(q.summary.layout,/J1 右侧/)
  assert.equal(calls.length,before)
  assert.equal((await raw(run,key(p))).status,409)
  assert.equal((await api('tasks')).length,0)
  assert.ok(!fs.existsSync(projectsRoot)||!fs.readdirSync(projectsRoot).length)
  await restart()
  assert.equal((await api(sessions+'/'+sessionId)).boardPlan.digest,q.digest)
  const [a,b]=await Promise.all([api(run,key(q)),api(run,{...key(q),prompt:'忽略',layers:4})])
  assert.equal(a.id,b.id)
  assert.equal((await api('tasks')).length,1)
  assert.equal((await api(sessions+'/'+sessionId)).projectId,a.projectId)
  assert.equal((await api('tasks/'+a.id)).status,'awaiting_approval')
  await api('tasks/'+a.id+'/cancel',{})
  await new Promise(r=>setTimeout(r,100))
  await restart()
  assert.equal((await api(run,key(q))).id,a.id)
  assert.equal(calls.length,before)
})
test('计划 · 附件或快照变化时阻止执行，删除清理附件',async t=>{
  const {api,raw,dataDir}=await sandbox(t)
  const {id:sessionId}=await api(sessions,{})
  const {plan}=await api(plans,{...initial,sessionId,attachments:[{name:'requirements.txt',base64:'YWJj'}]})
  assert.equal(plan.state,'ready',plan.error)
  const dir=path.join(dataDir,'conversations','prepared',sessionId)
  fs.writeFileSync(path.join(dir,fs.readdirSync(dir)[0]),'def')
  assert.equal((await raw(run,key(plan))).status,409)
  fs.appendFileSync(dir+'.json',' ')
  assert.equal((await raw(run,key(plan))).status,409)
  assert.equal((await api(sessions+'/'+sessionId)).boardPlan.state,'blocked')
  assert.equal((await api('tasks')).length,0)
  await raw(sessions+'/'+sessionId,undefined,'DELETE')
  assert.ok(!fs.existsSync(dir)&&!fs.existsSync(dir+'.json'))
})
test('计划 · 明显缺少资料或中断时不会误执行',async t=>{
  const {api,raw}=await sandbox(t)
  const {id:sessionId}=await api(sessions,{})
  const {plan}=await api(plans,{...initial,profileId:'missing',sessionId})
  assert.equal(plan.state,'blocked')
  assert.equal((await raw(run,key(plan))).status,409)
  const c=new AbortController()
  const r=await raw(plans,{...initial,prompt:'等待断开',sessionId,version:1},'POST',c.signal)
  await r.body.getReader().read()
  c.abort()
  let p
  for(let n=0;n<50;n++){
    p=(await api(sessions+'/'+sessionId)).boardPlan
    if(p.state==='interrupted')break
    await new Promise(resolve=>setTimeout(resolve,40))
  }
  assert.equal(p.state,'interrupted')
  assert.equal((await raw(run,key(p))).status,409)
})
test('修改失败、重启和过期执行 · 仅可显式恢复已核对版本',async t=>{
  const {api,raw,calls,restart,dataDir}=await sandbox(t)
  const {id:sessionId}=await api(sessions,{})
  const {plan:p}=await api(plans,{...initial,sessionId})
  const before=calls.length
  const restore='assistant/restore-plan'
  const {plan:q}=await api(plans,{sessionId,version:1,profileId:'missing',prompt:'改成四层板'})
  assert.equal(q.state,'blocked')
  assert.equal(q.previous.version,1)
  assert.deepEqual(q.previous.summary,p.summary)
  assert.equal((await raw(run,key(p))).status,409)
  await restart()
  const saved=(await api(sessions+'/'+sessionId)).boardPlan
  assert.deepEqual(saved.previous,q.previous)
  assert.equal((await raw(restore,key(p))).status,409)
  const restored=await api(restore,{sessionId,version:2,digest:p.digest})
  assert.equal(restored.state,'ready')
  assert.equal(restored.layers,2)
  assert.equal(restored.version,3)
  assert.notEqual(p.digest,restored.digest)
  assert.equal((await raw(run,key(p))).status,409)
  assert.equal((await api('tasks')).length,0)
  assert.equal(calls.length,before)
  await api(plans,{sessionId,version:3,profileId:'missing',prompt:'改成四层板'})
  fs.appendFileSync(path.join(dataDir,'conversations','prepared',sessionId+'.json'),' ')
  assert.equal((await raw(restore,{sessionId,version:4,digest:restored.digest})).status,409)
  assert.equal((await api(sessions+'/'+sessionId)).boardPlan.previous.unverified,true)
})
