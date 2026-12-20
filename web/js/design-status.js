const stages = [
  ['selection', '需求选型'], ['library', '器件核验'], ['wiring', '引脚与 ERC'], ['research','公开检索'], ['pins','逐脚核对'],
  ['sheet', '原理图'], ['transfer', '转 PCB'], ['route', '布局布线'], ['drc', '检查验收']
]
const alias = {erc:'wiring', knowledge:'pins', board_2:'sheet', board_3:'sheet', board_4:'transfer',
  board_5:'route', board_7:'route', board_9:'drc', board_10:'drc'}
const indexOf = step => stages.findIndex(([node]) => node === (alias[step.node] || step.node))

// Read scheduler evidence rather than inferring a native check from task failure.
export function designStatus(task) {
  if (task.mode !== 'design') return null
  const steps = (task.steps || []).filter(s => indexOf(s) >= 0 && s.status !== 'pending')
  const failed = task.status === 'failed'
  const stopped = failed || task.status === 'cancelled'
  // An appended retry record can outlive the wiring milestone it described.
  const live = steps.filter(s => ['active','retry','failed','stopped','cancelled'].includes(s.status) &&
    !(s.node === 'erc' && steps.some(p => indexOf(p) >= 3)))
  const active = live.findLast(s=>s.node==='research'||s.node==='pins') || live.findLast(s => s.milestone) || live.at(-1)
  const step = active || steps.at(-1)
  const index = step ? indexOf(step) : -1
  const current = active && task.status !== 'completed' ? index : -1
  const timeline = stages.map(([node, label], i) => ({
    label:node==='research'&&task.plan?.researchMode==='skipped'?label+' · 跳过':label, state: i === current ? 'is-current' :
      steps.some(s => s.node === node && s.status === 'done') ? 'is-done' : ''
  }))
  const stage = stages[index]?.[1]
  let message = ''
  if (task.status === 'awaiting_approval') message = '等待确认设计方案'
  else if (stopped) {
    message = stage ? (active ? '停止于' : '最后记录') + ' · ' + stage : '任务已停止，未记录执行阶段'
    if (index >= 0 && index < 5 && !steps.some(s => indexOf(s) >= 5))
      message += ' · 尚未进入原理图绘制'
  } else if (task.status === 'running' && step) {
    const detail = step.milestone && index >= 3 ? step.summary : step.label
    message = (active ? '当前' : '最近步骤') + ' · ' + (detail || step.label || stage)
  }
  return {timeline, message}
}
