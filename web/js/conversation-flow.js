// "Continue" is navigation or discussion, never a mutation.
export function continuation(text,{hasChat,task,projectId,last,blocked}){
  if(blocked)return 'review'
  if(/(布线|画板|设计|任务|工程|恢复|跑|完成|画)/.test(text))return projectId?'canvas':'pick'
  if(!projectId)return hasChat?'chat':'pick'
  if(last==='chat'&&hasChat)return 'chat'
  if(last==='canvas'||!hasChat)return 'canvas'
  return task?'choose':'chat'
}

export function linkedTask(row,jobs){
  const seen=new Set()
  let id=row?.taskId
  while(id&&!seen.has(id)){
    seen.add(id)
    const t=jobs.get(id)
    if(!t||t.projectId!==row.projectId||t.id!==id||
      (id===row.taskId&&row.revision!=null&&row.revision!==t.revision))return
    if(!t.checkpointConsumedBy)return t
    id=t.checkpointConsumedBy
  }
}

export function displaySeconds(ms){
  return (ms<1000?(ms/1000).toFixed(2):(ms/1000).toFixed(1))+' 秒'
}
export function memoryLines(memory){
  if(!memory)return []
  return [...memory.facts.map(text=>({label:'当前',text})),
    ...memory.accepted.map(d=>({...d,label:'已确认',text:d.text+' · 修订 '+d.revision+' · '+d.source})),
    ...(memory.pending||[]).map(d=>({...d,label:'待核实',text:d.text+' · '+d.source})),
    ...memory.held.map(d=>({...d,label:'已搁置',text:d.text+' · 修订 '+d.revision+'，'+d.reason}))]
}
