import {el,button} from './conversation-panel.js'

export function planCard(p,{execute,edit,restore}){
  const root=el('article','','board-plan')
  if(p.state==='clarify'){
    const ask=el('div','','plan-question')
    ask.append(el('p',p.requests.at(-1),'question'),el('p','这块板要实现什么功能？可以先说用途，主控、供电和接口知道多少写多少。','chat-answer'))
    return ask
  }
  const status={ready:'等待执行',checking:'核对中',blocked:'需要修改',interrupted:'核对中断',starting:'启动待核对',started:'已提交到画布'}
  const head=el('header')
  head.append(el('b','设计计划 · V'+p.version),el('span',status[p.state]))
  root.append(head)
  const line=(label,value)=>{
    if(!value)return
    const row=el('div','','plan-row')
    row.append(el('b',label),el('span',value))
    root.append(row)
  }
  const details=label=>{
    const fold=el('details')
    fold.append(el('summary',label))
    root.append(fold)
    return fold
  }
  if(p.history?.length){
    const versions=details('方案历史 · '+p.history.length)
    for(const item of [...p.history].reverse()){
      const entry=el('div','','plan-history-row')
      entry.append(el('span','V'+item.version+' · '+item.target+' · '+item.request))
      if(!p.taskId&&p.state==='ready')entry.append(button('恢复 V'+item.version,()=>restore(item),'history-restore'))
      versions.append(entry)
    }
  }
  if(p.requests.length>1){
    const history=details('历次要求 · '+p.requests.length)
    p.requests.forEach((request,i)=>history.append(el('div',(i+1)+' · '+request)))
  }
  line(p.requests.length>1?'本次调整':'设计要求',p.requests.at(-1))
  if(p.previous){
    const note=p.previous.unverified?'旧版校验记录不完整，仅供查看，请重新核对。':'原计划已保留，本次修改尚未生效。'
    root.append(el('div','V'+p.previous.version+' · '+note,'plan-retained'))
  }
  const s=p.summary||p.previous?.summary
  if(s){
    line('目标',s.target)
    line('预计布局',s.layout)
    line('核对',s.checks)
    line('与上版比',s.change)
    const list=details('器件、封装与引脚 · '+s.parts.length)
    for(const item of s.parts){
      const fold=el('details')
      fold.append(el('summary',[item.ref,item.model,item.part].filter(Boolean).join(' · ')),
        el('div',[item.role,item.footprint,item.status,item.source].filter(Boolean).join(' · ')),
        el('div',item.pins.map(([num,name,net])=>num+' '+name+' → '+(net||'未接')).join('　')||'暂无逐脚依据'))
      list.append(fold)
    }
    for(const risk of s.risks)root.append(el('div',risk,'plan-risk'))
  }
  if(p.error)root.append(el('div',p.error,'plan-risk'))
  if(s?.sources.length||s?.routing||p.stages?.length){
    const stages=details('核对过程与资料')
    if(s?.routing)stages.append(el('div',s.routing))
    for(const stage of p.stages||[])stages.append(el('div',stage))
    if(s?.sources.length){
      const sources=el('div')
      stages.append(sources)
      for(const url of s.sources){
        const a=el('a',url);a.href=url;a.target='_blank';a.rel='noopener noreferrer'
        sources.append(a)
      }
    }
  }
  const bar=el('footer')
  if(['ready','blocked','interrupted'].includes(p.state)){
    if(p.previous&&!p.previous.unverified)bar.append(button('恢复 V'+p.previous.version,restore,'restore-plan'))
    bar.append(el('span',s?.previewOnly?'仅执行布局布线预审':'尚未创建工程'),button('修改计划',edit,'edit-plan'))
    if(p.state==='ready')bar.append(button('按 V'+p.version+' · '+p.layers+' 层'+(s?.previewOnly?'开始预审':'开始画板'),execute,'primary execute-plan'))
  }
  if(bar.childNodes.length)root.append(bar)
  return root
}
