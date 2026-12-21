// Guidance is data. Only backend measurements and native tool results are evidence.
import {budgetMessage} from './hand-budget.js'
const sources={
  'pcb-layout-review':['嘉立创 · 布局指导','https://wiki.lceda.cn/zh-hans/design-production/pcb-design/layout-guidance.html','按封装与板框复核'],
  RETURN_PATH:['嘉立创 · 返回路径','https://wiki.lceda.cn/zh-hans/design-production/pcb-design/knowledge-point/return-current-path.html','结合实际叠层复查'],
  QUOTE:['JLCPCB · 报价因素','https://jlcpcb.com/blog/pcb-pricing-breakdown','以本批报价为准'],
  K9:['KiCad 9 · 设计流程','https://docs.kicad.org/9.0/en/getting_started_in_kicad/getting_started_in_kicad.html','流程复核'],
  JLC:['JLCPCB · 工艺能力','https://jlcpcb.com/capabilities/pcb-capabilities','对照实际订单'],
  TI1149:['TI AN-1149 · 开关电源','https://www.ti.com/lit/an/snva021c/snva021c.pdf','回路审阅'],
  ADI031:['ADI MT-031 · 混合信号','https://www.analog.com/media/en/training-seminars/tutorials/MT-031.pdf','回流审阅'],
  SI:['Altium · 高速信号','https://resources.altium.com/p/introduction-to-high-speed-signal-integrity-for-pcb-designers','按接口与实际叠层复核']
}
export function sourceLedger(knowledge){
  const checks=new Map()
  for(const group of Object.values(knowledge?.topicsByStage??{})){
    for(const {id,target,condition,source} of group){
      const [title,url,method]=sources[source]??[source,null,'人工审阅']
      const key=JSON.stringify([id,target,condition])
      if(!checks.has(key))checks.set(key,{id,target,condition,source,title,url,method,
        version:'checklist-v1',strength:'guidance',status:source==='JLC'?'需订单参数':'待复核'})
    }
  }
  return [...checks.values()]
}
const topics={
  'stm32-minsys':['MCU','核对封装逐脚供电、模拟电源、复位、启动、时钟、调试与每个供电脚去耦'],
  'power-tree-usbc':['USBC','按角色核对 CC1、CC2、VBUS 保护、稳压压差和输入输出电容'],
  'analog-opamp-adc':['AFE','检查输入范围、参考源、采样驱动、滤波和模拟回流连续性'],
  'bus-can-rs485':['BUS','核对收发方向、接口电平、端接位置、偏置与保护'],
  'motor-driver-hbridge':['DRIVE','检查续流路径、电流环路、死区与散热'],
  'contest-review-checklist':['REVIEW','逐条追踪需求到器件、网络、测试点和可测指标'],
  'jlc-smt-dfm':['DFM','按订单核对孔铜、阻焊、贴片方向、BOM 和坐标']
}
const common={
  selection:'先核对功能、电源预算、接口、层数和固定尺寸。选可查证的型号与封装',
  wiring:'按原厂引脚表核对电源、极性和连接。先做 ERC，再转板',
  inspect:'核对网络、板边、回流与去耦，区分测量和估算',
  edit:'保留锁定项与电气映射，局部试改后复查间距、连通和原生 DRC',
  manufacture:'核对工艺、钻孔、Gerber、贴装坐标、BOM 与版本一致性'
}
export function compileGuidance(docs,query,budget=null){
  const topicsByStage={}
  for(const [stage,description] of Object.entries(common)){
    const entries=new Map()
    function add(id,target,condition,source,text){
      const key=[id,target,condition].join('|')
      if(!entries.has(key))entries.set(key,{id,target,condition,source,text})
    }
    add('FLOW-'+stage,'board',stage,'K9',description)
    if(budget&&['selection','edit','manufacture'].includes(stage))add('HAND_BUDGET','assembly','hand',budget.source,budgetMessage(budget))
    for(const doc of docs){
      const topic=doc.builtin&&topics[doc.id]
      if(topic)add(topic[0],doc.id,stage,doc.id,topic[1])
    }
    if(docs.some(d=>d.builtin&&d.id==='pcb-layout-review')){
      if(['wiring','inspect','edit'].includes(stage))add('LOOP','power','return','RETURN_PATH','按电源和回流跟踪最窄段、换层、开槽与耦合，缺少负载或叠层时保留待核项')
      if(['wiring','edit','inspect'].includes(stage))add('HANDOFF','board','guided','pcb-layout-review','保留接口约束、锁件、必经区与手绘铜。拥堵先局部绕行，逐网比较瓶颈、回流和过孔，过往经验只影响尝试顺序。')
      if(stage==='manufacture')add('BATCH','assembly','quote','QUOTE','按实际数量、包装和库存比较现金支出。检查焊接和返修空间，缺价不排名')
    }
    if(/开关电源|降压变换|升压变换|buck|boost/i.test(query))
      add('HOT','converter','switching','TI1149','缩小高 di/dt 回路，反馈取样避开开关节点')
    if(entries.has(['AFE','analog-opamp-adc',stage].join('|')))
      add('RETURN','ADC','mixed','ADI031','结合器件地脚说明规划回流，避免跨参考平面缝隙')
    if(/高速|差分|阻抗|DDR|HDMI/i.test(query))
      add('SI','signal','highspeed','SI','按接口、叠层和边沿确认阻抗、端接与参考平面')
    if(stage==='manufacture'||docs.some(d=>d.id==='jlc-smt-dfm'))
      add('PROCESS','board','order','JLC','按板层、铜厚、订单核对孔径与线距，未知则待核')
    for(const doc of docs){
      const lines=doc.content.split(/\r?\n/).map(s=>s.trim()).filter(s=>s&&!s.startsWith('#'))
      const relevant={selection:/型号|选型|器件|封装/,wiring:/接线|引脚|网络|供电/,inspect:/检查|复核/,edit:/布局|布线|位置/,manufacture:/生产|工艺|贴片/}
      const text=lines.find(s=>relevant[stage].test(s))||lines[0]||doc.content
      add('NOTE-'+doc.id,doc.id,stage,doc.id,text)
    }
    topicsByStage[stage]=[...entries.values()]
  }
  return {matched:docs.map(d=>d.id),topicsByStage,budget}
}

export function guidanceFor(knowledge,stage,limit=1800){
  const items=knowledge?.topicsByStage?.[stage]??[]
  const lines=[],omitted=[],shortened=[]
  let room=limit
  for(const {id,source,text} of items){
    const head='['+id+'@'+source+'] '
    const note=id.startsWith('NOTE-')
    const n=note?Math.min(240,room-head.length-2):text.length
    if(n<1||room<head.length+n+1){omitted.push(id);continue}
    const trimmed=text.length>n
    if(trimmed)shortened.push(id)
    const line=head+text.slice(0,n)+(trimmed?'…':'')
    lines.push(line)
    room-=line.length+1
  }
  return {stage,matched:knowledge?.matched??[],lines,omitted,shortened}
}
