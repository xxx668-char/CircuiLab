import {test} from 'node:test'
import assert from 'node:assert/strict'
import {designStatus} from '../web/js/design-status.js'

const step = (node,status,label=node) => ({node,status,label,milestone:true})
const view = (status,...steps) => designStatus({mode:'design',status,steps})

test('selection and pin failures never imply a completed board or DRC',()=>{
  for (const node of ['selection','library','wiring','erc']) {
    const {message,timeline}=view('failed',step(node,'stopped'),step('drc','pending'))
    assert.match(message,/停止于.*尚未进入原理图绘制/)
    assert.equal(timeline.filter(s=>s.state==='is-current').length,1)
    assert.equal(timeline.at(-1).state,'')
  }
})

test('live lookup counts and current routing details are visible without opening the step list',()=>{
  const lookup=view('running',step('library','active','云端查询 3/15'), step('drc','pending'))
  assert.match(lookup.message,/云端查询 3\/15/)
  const route=view('running',step('transfer','done'),{...step('route','active'),summary:'布线 PA8 · 6 段'},{node:'erc',status:'retry'})
  assert.match(route.message,/布线 PA8/)
  assert.equal(route.timeline.find(s=>s.label==='布局布线').state,'is-current')
  assert.equal(route.timeline.find(s=>s.label==='转 PCB').state,'is-done')
})

test('native checks, revision readback and displayed 3D require separate evidence',()=>{
  const task={mode:'design',status:'failed',steps:[step('drc','done','嘉立创后台 DRC'),step('readback','stopped')]}
  const labels=(t,p)=>designStatus(t,p).timeline.slice(-3).map(s=>s.label)
  assert.deepEqual(labels(task),['原生 DRC · 通过','工程回读 · 未完成','3D 预览 · 未打开'])
  const legacy={mode:'design',status:'completed',result:{report:{passed:true,drcCount:0,readback:true}}}
  assert.deepEqual(labels(legacy,'shown'),['原生 DRC · 通过','工程回读 · 通过','3D 预览 · 已显示'])
  assert.deepEqual(labels({...legacy,result:{report:{passed:true,available:false}}},'failed'),
    ['原生 DRC · 未执行','工程回读 · 无执行记录','3D 预览 · 加载失败'])
})

test('routing stops, incomplete histories and other modes do not invent a native DRC stage',()=>{
  assert.match(view('failed',step('route','stopped')).message,/停止于 · 布局布线$/)
  assert.match(view('failed',step('drc','done')).message,/最后记录/)
  assert.match(view('failed').message,/未记录执行阶段/)
  assert.equal(view('failed').timeline.some(s=>s.state),false)
  assert.equal(designStatus({mode:'edit',status:'failed'}),null)
})

test('布局完成不意味着已经开始逐网布线或三维预览',()=>{
  const task={mode:'design',status:'running',steps:[step('route','active')],placement:{width:42}}
  const state=label=>designStatus(task).timeline.find(s=>s.label===label)?.state
  assert.equal(state('器件布局'),'is-done')
  assert.equal(state('逐网布线'),'')
  task.routeStarted=true
  assert.equal(state('逐网布线'),'is-current')
  assert.equal(state('原生 DRC · 待检查'),'')
  assert.equal(state('3D 预览 · 未打开'),'')
})
