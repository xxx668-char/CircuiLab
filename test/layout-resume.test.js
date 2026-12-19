import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import {makeBlank} from '../core/eda/auto-board/blank.js'
import {digest,member,sheet} from '../core/eda/auto-board/native.js'
import {readLayoutCheckpoint,restoreLayoutBoard,sealLayoutCheckpoint} from '../core/eda/auto-board/transfer-checkpoint.js'
import {createTaskScheduler} from '../core/runtime/task-scheduler.js'
import {createWorkspace,safeCleanup} from '../core/runtime/project-store.js'
import {startServer} from '../server/index.js'

function setup(t){
  const root=path.resolve('tmp/verify-layout-resume')
  fs.mkdirSync(root,{recursive:true})
  const dataDir=fs.mkdtempSync(path.join(root,'unit-'))
  t.after(()=>safeCleanup(dataDir))
  return {dataDir,projectsRoot:path.join(dataDir,'projects')}
}

function seal(workspace,revisionDir,identity){
  const dir=path.join(revisionDir,'board')
  const ids=makeBlank(dir)
  const schHash=digest(fs.readFileSync(path.join(dir,sheet)))
  const prepared={backend:'JLCEDA',design:{parts:[{ref:'R1',pins:{1:'3V3',2:'GND'}}],layers:2},
    catalog:[],catalogPreview:[],plan:{title:'检查点数据验证',apiKey:'sk-should-not-survive'}}
  const sealHash=sealLayoutCheckpoint({workspace,revisionDir,identity,dir,ids,prepared,schHash,svg:'<svg/>'})
  return {workspace,revisionDir,identity,sealHash}
}

test('transfer checkpoint verifies original and sealed files and restores bytes into a new revision',t=>{
  const {projectsRoot}=setup(t)
  const identity={taskId:'board-stage-1',projectId:'board-stage-1',revision:1}
  const workspace=createWorkspace(projectsRoot,'布局断点','layout-storage')
  const args=seal(workspace,path.join(workspace,'revisions','rev-001'),identity)
  const transfer=readLayoutCheckpoint(args)
  assert.equal(transfer.prepared.plan.apiKey,undefined)
  assert.equal(transfer.prepared.design.layers,2)
  const dest=path.join(workspace,'revisions','rev-002','board')
  restoreLayoutBoard(workspace,dest,transfer)
  assert.equal(digest(fs.readFileSync(path.join(dest,sheet))),transfer.schHash)
  assert.deepEqual(fs.readFileSync(path.join(dest,member)),fs.readFileSync(path.join(args.revisionDir,'board',member)))
  assert.throws(()=>restoreLayoutBoard(workspace,dest,transfer),/目标目录已有/)
  assert.throws(()=>readLayoutCheckpoint({...args,identity:{...identity,revision:2}}),/修订不匹配/)
  assert.throws(()=>readLayoutCheckpoint({...args,sealHash:'0'.repeat(64)}),/清单 SHA-256/)
  fs.appendFileSync(path.join(args.revisionDir,'board',sheet),'\n')
  assert.throws(()=>readLayoutCheckpoint(args),/原修订.*SHA-256/)
})

test('failed checkpoint integrity returns the recovery card and leaves the source as the only revision',async t=>{
  const {dataDir,projectsRoot}=setup(t)
  const scheduler=createTaskScheduler({dataDir,projectsRoot})
  const ready=Promise.withResolvers(),finish=Promise.withResolvers()
  t.after(()=>finish.resolve())
  const first=scheduler.start({mode:'design',title:'原理图已有',request:'继续给板子布线'},async ctx=>{
    const args=seal(ctx.workspace,ctx.revisionDir,{taskId:ctx.id,projectId:ctx.projectId,revision:ctx.revision})
    ctx.recordLayoutCheckpoint(args.sealHash)
    ready.resolve(args)
    await finish.promise
    return {summary:'已结束'}
  })
  const original=await ready.promise
  const {url,server}=await startServer({dataDir,projectsRoot,headless:true,lookup:()=>assert.fail('恢复检查不得发起器件检索')})
  t.after(()=>{server.closeAllConnections();server.close()})
  const status=await (await fetch(url+'/api/tasks/'+first.id)).json()
  assert.equal(status.status,'failed')
  assert.ok(status.layoutSeal)
  assert.equal(status.retryPrompt,'继续给板子布线')
  assert.deepEqual(fs.readdirSync(path.dirname(original.revisionDir)),['rev-001'])
  fs.appendFileSync(path.join(original.revisionDir,'agent','layout-checkpoint','board',member),'\n')
  const res=await fetch(url+'/api/tasks/'+first.id+'/resume-layout',{method:'POST',headers:{'content-type':'application/json'},body:'{}'})
  assert.equal(res.status,409)
  const report=await res.json()
  assert.equal(report.code,'LAYOUT_CHECKPOINT_UNAVAILABLE')
  assert.match(report.error,/SHA-256/)
  assert.equal(report.task.retryPrompt,status.retryPrompt)
  assert.equal(report.task.layoutSeal,undefined)
  assert.deepEqual(fs.readdirSync(path.dirname(original.revisionDir)),['rev-001'])
  finish.resolve()
  await first.done
})
