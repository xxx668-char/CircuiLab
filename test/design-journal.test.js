import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import {createTaskScheduler} from '../core/runtime/task-scheduler.js'
import {safeCleanup} from '../core/runtime/project-store.js'

test('design history keeps redacted PA8 attempts and actual frames across reconnect + process restart',async t=>{
  fs.mkdirSync('tmp',{recursive:true})
  const dataDir=fs.mkdtempSync(path.resolve('tmp/history-'))
  t.after(()=>safeCleanup(dataDir))
  const scheduler=()=>createTaskScheduler({dataDir})
  const service=scheduler()
  const gate=Promise.withResolvers(),ready=Promise.withResolvers()
  let runs=0
  const task=service.start({mode:'design',request:'test',canSteer:true},async ctx=>{
    runs++
    ctx.emit('step',{steps:[{node:'route',label:'布局布线',status:'active'}]})
    for(let i=0;i<=3;i++){
      ctx.emit('frame',{caption:'PA8 '+i,geometry:{width:22,activeNet:'PA8',labels:[['private-value',1,2]]}})
      ctx.emit('step',{steps:[{node:'board_5',label:'PA8',status:i===3?'failed':'retry',remaining:3-i,code:'SEARCH_LIMIT',
        summary:'private-value · D:\\private\\hidden.txt'}]})
    }
    ready.resolve()
    await gate.promise
    throw Error('PA8 搜索空间过大')
  },['private-value'])
  await ready.promise
  const rows=service.activity(task.id,0)
  assert.deepEqual(rows.filter(r=>r.remaining!=null).map(r=>r.remaining),[3,2,1,0])
  assert.deepEqual(service.activity(task.id,3),rows.slice(3))
  assert.doesNotMatch(JSON.stringify(rows),/hidden.txt|private-value|geometry/)
  const first=rows.find(r=>r.picture)
  assert.equal(service.frame(task.id,first.seq).caption,'PA8 0')
  const interrupted=scheduler()
  assert.equal(interrupted.get(task.id).interrupted,true)
  assert.equal(interrupted.get(task.id).activity.retry.remaining,0)
  assert.ok(interrupted.get(task.id).steps.length)
  assert.equal(interrupted.frame(task.id).caption,'PA8 3')
  const snap=[]
  interrupted.subscribe(task.id,e=>snap.push(e),{live:true})()
  assert.equal(snap.length,1)
  assert.doesNotMatch(JSON.stringify(interrupted.frame(task.id)),/private-value/)
  gate.resolve()
  await task.done
  const restarted=scheduler()
  assert.equal(restarted.get(task.id).status,'failed')
  assert.equal(restarted.activity(task.id,rows.length)[0].node,'end')
  assert.equal(restarted.frame(task.id,-1),undefined)
  assert.equal(runs,1)
})
