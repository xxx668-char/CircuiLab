import path from 'node:path'
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import {setTimeout as pause} from 'node:timers/promises'
import {createTaskScheduler} from '../core/runtime/task-scheduler.js'
import {createProjectStore} from '../core/runtime/project-store.js'
fs.mkdirSync('tmp/verify',{recursive:true})
const dataDir=fs.mkdtempSync('tmp/verify/jobs-')
const projectsRoot=path.resolve(dataDir,'projects')
const scheduler=createTaskScheduler({dataDir,projectsRoot})
test('并行执行重叠，EDA 临界区按顺序进入，事件可回放',async()=>{
  let active=0,peak=0
  const times=[]
  const jobs=[0,1].map(i=>scheduler.start({title:'检查'+i},async({workspace,withEdaLock,emit})=>{
    times[i]={start:performance.now(),workspace}
    await pause(35)
    emit('delta',{text:'已检查'})
    await withEdaLock(async()=>{
      peak=Math.max(peak,++active);await pause(40);active--
    })
    times[i].end=performance.now()
  }))
  await pause(10)
  assert.equal(scheduler.list().filter(t=>t.status==='running').length,2)
  const events=[]
  scheduler.subscribe(jobs[0].id,e=>events.push(e.type))
  const results=await Promise.all(jobs.map(j=>j.done))
  assert.ok(results.every(t=>t.status==='completed'))
  const [a,b]=times
  assert.ok(a.end>b.start&&b.end>a.start)
  assert.notEqual(a.workspace,b.workspace);assert.equal(peak,1)
  assert.deepEqual(events,['queued','start','plan','resume','delta','end'])
  assert.throws(()=>scheduler.start({id:'../abc'},()=>{}))
})
test('取消只影响指定任务',async()=>{
  const run=({signal})=>pause(60,'完成',{signal})
  const a=scheduler.start({},run),b=scheduler.start({},run)
  await pause(10);scheduler.cancel(a.id)
  assert.equal((await a.done).status,'cancelled')
  assert.equal((await b.done).status,'completed')
})
test('任务和工程持久化剔除敏感字段',async()=>{
  const payload={apiKey:'key123',accessToken:'key123',nested:{authorization:'key123',text:'sk-sensitive Bearer abcXYZ'}}
  await scheduler.start({},async()=>payload).done
  createProjectStore(dataDir).remember({id:'project',...payload})
  for(const name of ['tasks','recent'])assert.doesNotMatch(fs.readFileSync(dataDir+'/'+name+'.json','utf8'),/key123|apiKey|sk-|abcXYZ|authorization|accessToken/i)
})
test('单执行槽等待确认时允许并行任务，确认后仅执行一次并脱敏归档',{timeout:5000},async()=>{
  const queue=createTaskScheduler({dataDir,projectsRoot,maxConcurrent:1})
  let executions=0
  const paused=queue.start({title:'检查 / 电源 sk-test',requireApproval:true,scope:{nets:['3V3']}},async({note})=>{
    executions++
    assert.match(note,/核对/)
    return {summary:'核对完成 Bearer abcXYZ',apiKey:'abcXYZ',secret:'abcXYZ'}
  },['key123'])
  const events=[]
  queue.subscribe(paused.id,e=>events.push(e))
  const other=await queue.start({title:'独立任务'},async()=>({summary:'完成'})).done
  assert.equal(queue.get(paused.id).status,'awaiting_approval')
  assert.equal(executions,0)
  const event=events.find(e=>e.type==='plan')
  assert.deepEqual(event.plan.targets,['3V3'])
  assert.ok(fs.existsSync(path.join(event.workspaceDir,'agent/plan.md')))
  assert.ok(queue.approve(paused.id,{note:'核对 3V3 key123 token=xyzABC'}))
  assert.equal(queue.approve(paused.id),false)
  const resumed=await paused.done
  assert.equal(executions,1)
  for(const task of [other,resumed]){
    assert.equal(task.status,'completed',task.error)
    assert.equal(path.dirname(task.workspaceDir),projectsRoot)
    assert.match(path.basename(task.workspaceDir),/^\d{4}-\d\d-\d\d_.+_[a-f0-9]{8}$/)
    for(const dir of ['board','uploads','revisions','agent'])assert.ok(fs.statSync(path.join(task.workspaceDir,dir)).isDirectory())
    for(const f of ['plan.md','report.md','trace.json','project.circuilab.json']){
      const data=fs.readFileSync(path.join(task.workspaceDir,'agent',f),'utf8')
      assert.doesNotMatch(data,/sk-|key123|abcXYZ|xyzABC|token|secret|apiKey|authorization|Bearer/i)
      if(f==='trace.json')assert.deepEqual(JSON.parse(data).map(e=>e.node),['plan','execute','verify','archive'])
    }
  }
  const cancelled=queue.start({requireApproval:true},()=>assert.fail())
  queue.subscribe(cancelled.id,e=>{if(e.type==='plan')queue.cancel(cancelled.id)})
  assert.equal((await cancelled.done).status,'cancelled')
  assert.equal(queue.approve(cancelled.id),false)
})

