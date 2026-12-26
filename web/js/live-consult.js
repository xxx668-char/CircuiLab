
// One conversation per task. No workspace paths, files, copper or model
// credentials enter the consultation request.
export async function consultText({prompt,history=[],settings,signal,onText}){
  const res=await fetch('/api/assistant/chat',{method:'POST',headers:{'Content-Type':'application/json'},
    signal,body:JSON.stringify({...settings,turnId:crypto.randomUUID(),history,prompt,research:false})})
  if(!res.ok)throw Error((await res.json()).error||'咨询失败')
  let buffer='',complete=false
  for await(const text of res.body.pipeThrough(new TextDecoderStream())){
    const lines=(buffer+text).split('\n');buffer=lines.pop()
    for(const line of lines.filter(Boolean)){
      const msg=JSON.parse(line)
      if(msg.error)throw Error(msg.error)
      if(msg.text)onText(msg.text)
      if(msg.done)complete=true
    }
  }
  if(!complete)throw Error('回复中断')
}

export function liveConsult(input){
  const host=document.createElement('div')
  host.className='live-consult';host.hidden=true
  input.before(host)
  const rows=new Map()
  let active
  function select(id){
    active=id
    const row=rows.get(id)
    host.hidden=!row
    if(row&&host.firstChild!==row.node)host.replaceChildren(row.node)
  }
  async function ask(task,prompt,settings){
    const id=task.id,prior=rows.get(id)
    if(prior?.controller){input.value=prompt;throw Error('正在回复，请等待或停止本次咨询')}
    const node=document.createElement('section'),label=document.createElement('b'),answer=document.createElement('p')
    const close=document.createElement('button'),controller=new AbortController()
    const row={node,controller,history:prior?.history||[]}
    rows.set(id,row)
    label.textContent='咨询中 · 画板进度不受影响'
    close.type='button';close.textContent='停止回复'
    close.onclick=()=>{if(row.controller)controller.abort();else{host.hidden=true;host.replaceChildren();rows.delete(id)}}
    node.append(close,label,answer)
    select(id)
    try{
      const question='当前进度 '+(task.progress||0)+'%，'+(task.placement?'已选布局':'布局尚待核实')+'。仅解释，不更改任务。'+prompt
      await consultText({prompt:question,history:row.history,settings,signal:controller.signal,onText:text=>{answer.textContent+=text}})
      row.history=[...row.history,{role:'user',text:prompt.slice(0,1600)},{role:'assistant',text:answer.textContent.slice(0,1600)}].slice(-8)
      label.textContent='仅咨询 · 未改板'
    }catch(error){
      label.textContent=controller.signal.aborted?'已停止回复':error.message
      if(active===id&&!input.value)input.value=prompt
    }finally{
      row.controller=null;close.textContent='收起'
    }
  }
  return {select,ask}
}
