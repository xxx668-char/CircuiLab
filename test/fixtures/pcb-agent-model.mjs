// A relay stub speaks the same bounded JSON observation protocol as a model.
export async function pcbTestReply(req,net,width,other={summary:'连接成功'},rejectFirst=false){
  const chunks=[]
  for await (const chunk of req)chunks.push(chunk)
  const message=JSON.parse(Buffer.concat(chunks)).messages?.[0]?.content
  const marker=typeof message==='string'?message.lastIndexOf('\n{"request"'):-1
  if(marker<0)return other
  const {observations}=JSON.parse(message.slice(marker+1))
  const apply=(snapshot,target)=>({summary:'调整线宽',tool:'pcb_apply_plan',args:{
    snapshot_ref:snapshot,plan:[{op:'set_width',target_ref:target,width_mm:width}]}})
  const inspected=observations.find(o=>o.tool==='pcb_inspect')
  if(!observations.length)return {summary:'先查看板图',tool:'pcb_inspect'}
  const attempt=observations.at(-1)
  if(attempt.tool==='pcb_apply_plan'&&JSON.parse(attempt.detail).gate.passed)return {summary:'完成'}
  if(inspected){
    const state=JSON.parse(inspected.detail)
    return apply(state.snapshot_ref,rejectFirst&&attempt===inspected?'00000000-0000-0000-0000-000000000000':
      state.targets.find(t=>t.kind==='net'&&t.label===net).ref)
  }
  return {summary:'完成'}
}
