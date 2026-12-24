import {test} from 'node:test'
import assert from 'node:assert/strict'
import {checkCounts,splitRouting} from '../web/js/studio.js'
import {designStatus} from '../web/js/design-status.js'

test('footer counts apply only to the current project and revision with evidence',()=>{
  const board={projectId:'board',revision:2}
  const report={ercErrorCount:0,drcCount:2,ratlineCount:1}
  const task={...board,status:'completed',result:{report}}
  const counts=(v,t=task)=>checkCounts(board,v,[t]).map(([,n])=>n)
  const unknown=[null,null,null]
  assert.deepEqual(counts(null),[0,2,1])
  assert.deepEqual(counts(null,{...task,revision:1}),unknown)
  assert.deepEqual(counts(null,{...task,projectId:'other'}),unknown)
  assert.deepEqual(counts({native:{status:'invalidated',drcCount:0}}),unknown)
  assert.deepEqual(counts(null,{...task,result:{report:{...report,available:false}}}),unknown)
  assert.deepEqual(counts({native:{status:'passed',drcCount:0,ratlineCount:0}},{}),[null,0,0])
})

test('layout and net activity are distinct from native checks, readback and 3D',()=>{
  const task={mode:'design',status:'running',steps:[{node:'route',status:'active',milestone:true}]}
  const stages=designStatus(task).timeline
  const active=(net)=>splitRouting(stages,task,net).filter(s=>s.state==='is-current').map(s=>s.label)
  assert.deepEqual(active(),['器件布局'])
  assert.deepEqual(active('PA8'),['逐网布线'])
  assert.ok(splitRouting(stages,task,'PA8').slice(-3).every(s=>s.state===''))
  task.steps[0].status='done'
  assert.deepEqual(splitRouting(designStatus(task).timeline,task).filter(s=>s.state==='is-done').map(s=>s.label),['器件布局','逐网布线'])
})
