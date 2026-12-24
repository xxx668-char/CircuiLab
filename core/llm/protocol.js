export const schema={type:'object',additionalProperties:false,required:['summary'],properties:{
  summary:{type:'string'},tool:{type:'string'},args:{type:'object'},queries:{type:'array',items:{type:'string'}},design:{type:'object'},net:{type:'string'},widthMm:{type:'number'},clearanceMm:{type:'number'},schematic:{type:'string'},pcb:{type:'string'}}}
export async function invokeStructuredStep(invoke,{signal,reasoningEffort='medium',onRetry,shouldFailover}={}){
  for(const tier of ['tools','content','json']){
    signal?.throwIfAborted()
    try{
      const response=await invoke({tier,reasoningEffort,signal,schema})
      if(response?.choices?.[0]?.finish_reason==='length'||response?.stop_reason==='max_tokens')throw Error('模型输出被截断')
      const msg=response?.choices?.[0]?.message??response
      if(msg?.tool_calls?.length>1)throw Error('一次仅接受一项工程操作')
      const text=msg?.tool_calls?.[0]?.function?.arguments??msg?.content??msg
      const data=typeof text==='string'?JSON.parse(text.slice(text.indexOf('{'),text.lastIndexOf('}')+1)):text
      if(!data?.summary||typeof data.summary!=='string'||!data.summary.trim())throw Error('模型未返回工程结论')
      return data
    } catch(e){
      if(e.budget||e.code==='CLI_EXIT'||signal?.aborted||e.name==='AbortError'||tier==='json'||[401,403,429].includes(e.status)||shouldFailover?.(e))throw e
      onRetry?.(tier,e)
    }
  }
}
export async function readCompletion(response,onDelta,{chat=false,onUsage}={}){
  if(!response.ok)throw Object.assign(Error('模型请求失败，HTTP '+response.status),{status:response.status})
  if(!response.headers.get('content-type')?.includes('text/event-stream')){
    const data=await response.json()
    onUsage?.(data)
    if(!Array.isArray(data.content))return data
    return data.content.find(b=>b.type==='tool_use')?.input??
      data.content.filter(b=>b.type==='text').map(b=>b.text).join('')
  }
  let buffer='',content='',args='',toolIndex,initialInput
  function consume(line){
    if(!line.startsWith('data:'))return
    const data=line.slice(5).trim()
    if(!data)return
    if(data==='[DONE]')return true
    const event=JSON.parse(data)
    onUsage?.(event)
    if(event.choices?.[0]?.finish_reason==='length'||event.delta?.stop_reason==='max_tokens')throw Error('模型输出被截断')
    if(event.type==='message_stop')return true
    if(event.type==='error')throw Error('模型流式请求失败')
    if(event.content_block?.type==='tool_use'&&toolIndex===undefined){
      toolIndex=event.index
      initialInput=event.content_block.input
    }
    const delta=event.choices?.[0]?.delta??event.delta
    const text=delta?.content??delta?.text??event.content_block?.text??''
    if(delta?.tool_calls?.length>1||delta?.tool_calls?.[0]?.index>0||event.content_block?.type==='tool_use'&&event.index!==toolIndex)throw Error('一次仅接受一项工程操作')
    const fragment=delta?.tool_calls?.[0]?.function?.arguments??
      (toolIndex===undefined||event.index===toolIndex?delta?.partial_json:'')??''
    if(chat&&(fragment||toolIndex!==undefined))throw Error('普通问答不能执行工具')
    content+=text
    args+=fragment
    if(text||fragment)onDelta?.(text||fragment)
  }
  for await(const part of response.body.pipeThrough(new TextDecoderStream())){
    buffer+=part
    const lines=buffer.split(/\r?\n/)
    buffer=lines.pop()
    for(const line of lines)if(consume(line)&&chat)return content
  }
  consume(buffer)
  return args||initialInput||content
}
