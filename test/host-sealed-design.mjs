// Host-only comparison. Use a checked transfer in an independent workspace.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import {createWorkspace} from '../core/runtime/project-store.js'
import {readLayoutCheckpoint} from '../core/eda/auto-board/transfer-checkpoint.js'
import {digest,member,sheet} from '../core/eda/auto-board/native.js'

export function copyVerifiedTransfer(dataDir,name){
  assert.match(name,/^run-[a-z0-9]+$/i)
  const base=path.resolve('tmp/real-design')
  // Copy only sealed transfer inputs into a new test workspace. The source
  // revision is a completed board and must never be used as a mutable draft.
  const run=path.join(base,name)
  const [source]=JSON.parse(fs.readFileSync(path.join(run,'tasks.json')))
  assert.ok(source.result.verified&&source.layoutSeal&&source.revision===1)
  const sourceSchematic=source.result.report.schHash
  assert.match(sourceSchematic,/^[a-f0-9]{64}$/)
  const src=fs.realpathSync(source.workspaceDir)
  assert.equal(path.dirname(src),fs.realpathSync(path.join(run,'projects')))
  const origin=path.join(src,'revisions','rev-001')
  assert.equal(digest(fs.readFileSync(path.join(origin,'board',member))),source.result.report.pcbHash)
  const workspace=createWorkspace(path.join(dataDir,'projects'),'SameNetlist',source.id),revisionDir=path.join(workspace,'revisions','rev-001')
  const target=path.join(revisionDir,'agent','layout-checkpoint')
  fs.cpSync(path.join(origin,'agent','layout-checkpoint'),target,{recursive:true})
  fs.cpSync(path.join(target,'board'),path.join(revisionDir,'board'),{recursive:true})
  const identity={taskId:source.id,projectId:source.projectId,revision:1}
  const transfer=readLayoutCheckpoint({identity,workspace,revisionDir,sealHash:source.layoutSeal})
  const parent={id:source.id,projectId:source.projectId,workspaceDir:workspace,revision:1,layoutSeal:source.layoutSeal,
    mode:'design',title:'相同接线复核',status:'failed',steps:[],created:Date.now(),retryPrompt:'从已校验的转板断点独立复核布局布线'}
  fs.writeFileSync(path.join(dataDir,'tasks.json'),JSON.stringify([parent]))

  assert.equal(transfer.schHash,sourceSchematic)
  const checkSource=()=>{
    assert.equal(digest(fs.readFileSync(path.join(origin,'board',member))),source.result.report.pcbHash)
    assert.equal(digest(fs.readFileSync(path.join(origin,'board',sheet))),sourceSchematic)
  }
  checkSource()
  return {parent,sourceSchematic,checkSource,design:transfer.prepared.design}
}
