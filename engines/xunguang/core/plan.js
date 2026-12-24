import { design } from '../cad/design.js'
export const defaults={wheelMm:60,trackMm:120,probeMm:50,speedMmS:250,controlGain:0.16,budget:null,noPrinter:false}
export const fields={
 wheelMm:['轮径',54,70,'mm'],trackMm:['轮距',116,160,'mm'],probeMm:['探头前伸',40,80,'mm'],
 speedMmS:['目标速度',120,340,'mm/s'],controlGain:['控制增益',.08,.25,'rad/s/mm'],budget:['预算',1,1000000,'元'],noPrinter:['不用打印机']
}
export const cadParams=s=>({wheelDiameter:s.wheelMm,trackWidth:s.trackMm,sensorOffset:s.probeMm})
export const model=s=>design(cadParams(s))
export function validate(changes,base=defaults){
 if(!changes||typeof changes!=='object'||Array.isArray(changes))throw Error('规格必须是对象')
 for(const [k,v] of Object.entries(changes)){
  if(!Object.hasOwn(fields,k))throw Error('变更超出当前工程范围')
  const [name,min,max,unit]=fields[k]
  if(k==='noPrinter'){if(typeof v!=='boolean')throw Error('加工约束必须是布尔值')}
  else if(!(k==='budget'&&v===null)&&(!Number.isFinite(v)||v<min||v>max))throw Error(name+'超出支持范围 '+min+'–'+max+' '+unit+'，原版本保留')
 }
 const spec={...base,...changes},geometry=model(spec)
 if(!geometry.ok)throw Error('装配检查未通过 '+geometry.errors.map(e=>e.target+' '+e.hint).join('、'))
 return spec
}
export const diff=(a,b)=>Object.keys(fields).filter(k=>a[k]!==b[k])
export function bill(s){
 const rows=[
 ['STM32F407G-DISC1',1,95,175,'主控尺寸有厂商依据，板卡修订待核'],
 ['双路 TB6612FNG 模块',1,7,18,'核对 VM、逻辑电源与两路堵转电流'],
 ['N20 减速电机及安装座',2,12,28,'轴形与减速比待核'],
 ['轮径 '+s.wheelMm+' mm 车轮',2,4,12,'核对轴套与胎宽'],
 ['五路数字光电阵列',1,10,35,'间距 10 mm，确认低有效和逻辑电平'],
 ['随动轮与紧固件',1,5,14,'支撑高度随轮径复核'],
 [s.noPrinter?'切割板材和现成支架':'底盘及探头支架',1,s.noPrinter?20:12,s.noPrinter?55:36,'按本版尺寸询价'],
 ['供电、保护、线束与运费',1,null,null,'尚无选型，费用未知']]
 return {rows,low:rows.reduce((n,[,q,l])=>n+q*l,0),high:rows.reduce((n,[,q,,h])=>n+q*h,0),unknown:rows.filter(r=>r[2]==null).length}
}
export const notes=s=>{
 const b=bill(s),g=model(s)
 return ['按室内平地、浅底黑线、双轮差速规划。底盘外形 '+g.metrics.overall.join(' × ')+' mm（含车轮）。',
 '已估部分约 '+b.low+'–'+b.high+' 元，另有 '+b.unknown+' 项待报价。'+(s.budget&&b.low>s.budget?'已估下限超过预算。':'')+'金额为设计假设。',
 '先做装配校核、目标板编译和闭环仿真。实车的电流、轴形、传感器高度与极性需另测。'].join('\n')
}
export const resuming=text=>/^继续(?:执行|验证|仿真|上次任务|开发|运行|上一次)?[。！! ]*$|^恢复任务$/.test(text.trim())
export function interpret(text,spec,advice){
 const t=text.trim(),s=spec||defaults
 if(!t)throw Error('请先描述需求')
 const ask=reply=>({intent:'ask',changes:{},reply})
 if(/采购下单|帮我买|自动烧录|上电|通电|驱动实物|下单|付款|上传工程|实机运行/.test(t))return ask('当前只执行本地设计与仿真。采购、上电和烧录需独立核对。')
 if(/机械臂|平衡车|四旋翼|换主控|换电机|更换电机|换成.*电机|更换主控|更换芯片|麦克纳姆/.test(t))
   return ask('这会改变机械结构、引脚或驱动能力。现有版本仅验证双轮差速车，当前方案保持不变。'+(advice?.reply||''))
 const consult=/(假如|假设|如果|能否|可以吗|怎么样|怎样|怎么|如何|说明一下|解释|贵吗|为什么|便宜|多少|建议|[?？]|吗$|会不会|只问|先别|别改|不改|不要改|不要动|会怎样)/.test(t)
 if(consult){
  const b=bill(s)
  return ask(advice?.reply || (/预算|费用|钱|便宜|价格|贵/.test(t)?'估算 '+b.low+'–'+b.high+' 元，供电和运费待询。可比较现成支架和板材成本，当前预算未变。':'探头离轮轴越远，越早采到前方弯道，转弯时也更容易越出阵列。建议用相同起点比较偏差和失线。当前仅咨询。'))
 }
 if(resuming(t))return spec?{intent:'resume',changes:{},reply:'核验断点后继续。'}:ask('当前没有可恢复的项目。')
 const changes={}
 const read=(k,re,mult=1)=>{const m=t.match(re);if(m)changes[k]=Number(m[1])*mult}
 read('probeMm',/(?:探头|传感器|阵列|前伸)(?:(?!轮距|轮径|速度|预算|增益)[^\d。，]){0,12}(\d+(?:\.\d+)?)(?![\d.路个通])/)
 read('wheelMm',/(?:轮径|轮子直径|车轮直径)[^\d。，]{0,10}(\d+(?:\.\d+)?)/)
 read('trackMm',/轮距[^\d。，]{0,10}(\d+(?:\.\d+)?)/)
 read('speedMmS',/(?:速度|车速)[^\d。，]{0,10}(\d+(?:\.\d+)?)/,/(?:\d)\s*(?:m\/s|米每秒)/.test(t)&&!/(?:mm\/s|毫米每秒)/.test(t)?1000:1)
 read('budget',/(?:预算|上限)[^\d。，]{0,10}(\d+(?:\.\d+)?)/)
 read('controlGain',/增益[^\d。，]{0,8}(\d+(?:\.\d+)?)/)
 if(/没(?:有)?\s*(?:3D\s*)?打印机|不要打印|不用打印|无需打印/i.test(t))changes.noPrinter=true
 if(/前移|后移|往前移|向前移|往后移/.test(t)&&changes.probeMm&&!/移到|移至/.test(t))changes.probeMm=s.probeMm+(/后移/.test(t)?-1:1)*changes.probeMm
 if(/[-−]\s*\d|\d\s*(?:cm|厘米|英寸|米(?!每秒))/.test(t.replace(/毫米/g,'mm')))return ask('请用正数和毫米指定尺寸，速度用 mm/s。原值已保留。')
 const starting=!spec&&/(循迹|巡线|循线|寻迹|小车|光电智能车|差速)/.test(t)
 if(starting){
  const chosen={...(advice?.intent==='create'?advice.changes:{}),...changes}
  if(!Object.hasOwn(changes,'budget'))delete chosen.budget
  const next=validate(chosen)
  return {intent:'create',changes:chosen,reply:[advice?.reply,notes(next)].filter(Boolean).join('\n')}
 }
 if(spec&&Object.keys(changes).length){
  validate(changes,s)
  return {intent:'edit',changes,reply:advice?.reply||'将检查装配与受影响的测试。'}
 }
 if(spec&&advice?.intent==='edit'&&Object.keys(advice.changes).length){
  validate(advice.changes,s)
  return {intent:'edit',changes:advice.changes,confirm:true,reply:advice.reply}
 }
 return ask(advice?.reply||'可以从零规划一辆光电循迹小车，或调整轮径、轮距、探头前伸和速度。请给出具体要求。')
}
