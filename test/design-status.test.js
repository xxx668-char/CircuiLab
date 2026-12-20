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
  assert.equal(route.timeline.at(-2).state,'is-current')
  assert.equal(route.timeline.at(-3).state,'is-done')
})

test('routing stops, incomplete histories and other modes do not invent a native DRC stage',()=>{
  assert.match(view('failed',step('route','stopped')).message,/停止于 · 布局布线$/)
  assert.match(view('failed',step('drc','done')).message,/最后记录/)
  assert.match(view('failed').message,/未记录执行阶段/)
  assert.equal(view('failed').timeline.some(s=>s.state),false)
  assert.equal(designStatus({mode:'edit',status:'failed'}),null)
})
