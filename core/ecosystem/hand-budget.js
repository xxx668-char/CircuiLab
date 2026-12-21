// Read only an explicit data block. Never evaluate skill prose or model output.
export function budgetPolicy(docs){
  const skill=docs.find(d=>d.builtin&&d.id==='pcb-layout-review'&&d.enabled!==false)
  if(!skill)return null
  const selected=docs.find(d=>!d.builtin&&d.id==='pcb-hand-budget'&&d.enabled!==false)??skill
  const blocks=[...selected.content.matchAll(/^```circuilab-budget[ \t]*\r?\n([\s\S]*?)\r?\n```[ \t]*\r?$/gm)]
  try{
    if(blocks.length!==1||blocks[0][1].length>512)throw Error()
    const data=JSON.parse(blocks[0][1])
    const {batch,assembly,currency,totalCny}=data
    if(!Number.isInteger(batch)||batch<1||batch>10000||currency!=='CNY'||assembly!=='hand'||
       Object.keys(data).length!==4||totalCny!==null&&(!Number.isFinite(totalCny)||totalCny<0||
       totalCny>1e7||Number(totalCny.toFixed(2))!==totalCny))throw Error()
    return {source:selected.id,batch,assembly,currency,limitFen:totalCny===null?null:Math.round(totalCny*100)}
  }catch{
    return {source:selected.id,error:'预算 Skill 数据格式无效，已暂停预算判断和成本排名'}
  }
}

export function budgetMessage(policy){
  if(!policy)return ''
  if(policy.error)return policy.error
  return '个人打样 '+policy.batch+' 块，自己焊接。'+(policy.limitFen==null?'未设预算上限。':'整批上限 '+(policy.limitFen/100).toFixed(2)+' 元。')+
    '优先常规工艺和方便返修的布局。缺报价不判断预算内，禁止未经确认换料。'
}
