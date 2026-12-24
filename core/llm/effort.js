// Report transmitted controls separately from server evidence.
export function effortFor(opts,stage){
  const manual=opts.reasoningEffort
  if(manual&&manual!=='auto')return opts
  if(!manual)return opts
  const cli=opts.provider?.endsWith('-cli')
  const reasoningEffort=!cli&&stage==='wiring'?'high':'low'
  // Named chat variants are user selections. Only background work is downshifted.
  const model=stage!=='chat'&&opts.provider==='agy-cli'?opts.model?.replace(/-(?:medium|high|xhigh|max)$/i,'-low'):opts.model
  return {...opts,model,reasoningEffort}
}

export function requestMeter(previous=[],notify=()=>{}){
  const rows=structuredClone(previous)
  for(const row of rows)if(row.state==='waiting')row.state='interrupted'
  const update=()=>notify(structuredClone(rows))
  return {rows,start(meta){
    if(rows.length>=8)throw Object.assign(Error('设计请求已达 8 次上限，已保留最近接线断点'),{budget:true})
    const row={...meta,state:'waiting'}
    rows.push(row)
    update()
    const start=Date.now()
    return (ok,usage)=>{
      Object.assign(row,{state:ok?'returned':'failed',elapsedMs:Date.now()-start,...usage})
      update()
    }
  }}
}

export function usageFields(data){
  const usage=data?.usage??data?.message?.usage
  const fields={}
  for(const [name,n] of [['inputCount',usage?.prompt_tokens??usage?.input_tokens],['outputCount',usage?.completion_tokens??usage?.output_tokens]]){
    if(Number.isSafeInteger(n)&&n>=0)fields[name]=n
  }
  return fields
}
