import {version} from './store.js'
import {mission} from './mission.js'
import {titles} from './pipeline.js'

// Keep decisions about tool access here. The model sees only this bounded
// summary, never file paths, raw rules, PCB contents or logs.
export function contextForModel(p){
 const plan=p.plan||mission(p),v=version(p),i=v.integration
 return {
  rev:p.head,mode:plan.standard?'standard':'exploratory',
  pcb:i?{state:i.state,matched:i.mapping.channels.filter(c=>c.ok).length,
   stale:!!p.boardStale,issues:i.mapping.findings.slice(0,8).map(f=>[f.code,f.target])}:null,
  steps:plan.stages.map(s=>[s.key,s.status]),pending:!!p.pending,
  rules:plan.rules?.status||'none',hardware:false
 }
}
const consultations=/^(?:请|帮我|请帮我)?(?:下一步(?:该|要)?(?:做什么|干什么|怎么做)?|进展(?:如何|怎么样)?|查(?:看)?(?:进度|计划|状态|结果)|(?:现在)?[做跑]到哪(?:了)?|接下来(?:做什么|怎么做)?|哪里有问题|还差什么|检查结果|现在怎么样|工作进度|总结一下|为什么(?:停了|失败了?)|能上车吗)$/
const verification=/^(?:帮我|请|请帮我)?(?:开始|执行|跑|跑完|运行|继续执行)(?:这份|当前|整车|全部|所有|完整)?(?:计划|检查|验证|验收|仿真|测试|288场)$/
export function directIntent(text){
 const t=text.trim().replace(/[。！？! ]+$/u,'')
 if(consultations.test(t.replace(/[?？]+$/u,'')))return 'summary'
 if(/^(?:检查|核对|查看|复核)(?:一下)?(?:PCB|板卡|当前板卡|实板|接线|针脚|接口|引脚)(?:映射|问题|状态|接线)?$/i.test(t))return 'wiring'
 if(/^(?:比较|分析|查看|复盘)(?:一下)?(?:训练|仿真|试跑)(?:结果|记录|表现)?$/.test(t))return 'training'
 if(verification.test(text.trim().replace(/[。！!]+$/u,'')))return 'verify'
 return null
}
const faults={CAD_MISSING_ENGINE:'找不到 CAD 环境。配置 CadQuery 后重试，其他检查仍可进行。',
 CAD_INVALID_RECEIPT:'CAD 没有返回有效报告。先检查 CadQuery 环境和版本。',
 CAD_INTERSECTION:'装配件发生重叠，请在机械装配页复核尺寸。',
 CAD_TIMEOUT:'装配检查超时，请从断点继续。',
 TRAINING_ERROR:'检查训练控制器的编译器与虚拟执行环境。'}
export function advise(p,topic){
 const a=p.plan||mission(p),v=version(p),i=v.integration
 const lines=['整车 V'+p.head+' · '+a.route]
 if(a.standard)lines.push('已核验 '+a.count+' / 288 场。')
 else lines.push('当前目标速度 '+v.spec.speedMmS+' mm/s。')
 if(topic==='wiring'||i&&!i.mapping.ok){
  if(!i)lines.push('还没有关联 PCB，先在工作台打开板图，再选择核对并关联。')
  else{
   lines.push(i.mapping.ok?'五路端点与方向符合参考转接板，需另核线束和实际电平。':'以下问题未解决，不能按参考图直接接线。')
   for(const f of i.mapping.findings.slice(0,5))lines.push(f.target+' 需要 '+(f.required??'核实尺寸')+'，读到 '+(f.actual??'无法确认'))
   if(i.mapping.findings.length>5)lines.push('其余 '+(i.mapping.findings.length-5)+' 项可在整机页展开核对。')
   if(i.protected)lines.push('保留原板，先清点可用端口和转接空间。')
  }
 }
 const t=v.steps.training?.training,c=t?.comparison
 if(c&&!p.boardStale&&p.status!=='stale'){
  lines.push('扩展训练 '+t.passed+'/180，双端一致 '+t.matched+'/90。')
  lines.push('完赛时间中位改善 '+(c.medianTimeGainPct??'未测')+'%，最差 P95 偏差 '+c.base.worstP95Mm+' → '+c.candidate.worstP95Mm+' mm，轮速平均误差 '+c.base.meanWheelError+' → '+c.candidate.meanWheelError+' mm/s。')
  if(!c.speedGoal||c.regressions?.length)lines.push('综合指标没有全部改善，保留原控制策略。')
 }
 for(const row of a.stages.filter(t=>t.status==='failed').slice(0,3)){
  const reason=String(row.reason||'未知原因')
  lines.push(titles[row.key]+'未通过。'+(faults[reason.split(' ')[0]]||reason))
 }
 lines.push(...a.issues)
 if(!p.boardStale&&p.status!=='stale'&&!p.pending){
  if(a.next)lines.push('下一步是'+titles[a.next]+'。可以点击执行计划，或回复“继续”。')
  else lines.push('当前软件检查已完成。可导出本版指导书，按实物复核电源、驱动电流、传感器极性和固定件。')
 }
 lines.push('实车未验证。')
 return lines.join('\n')
}
