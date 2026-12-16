export const schema={type:'object',additionalProperties:false,required:['summary'],properties:{
  summary:{type:'string'},net:{type:'string'},widthMm:{type:'number'},clearanceMm:{type:'number'},schematic:{type:'string'},pcb:{type:'string'}}}
export async function invokeStructuredStep(invoke,{signal,reasoningEffort='medium',onRetry}={}){
  for(const tier of ['tools','content','json']){
    signal?.throwIfAborted()
    try{
      const response=await invoke({tier,reasoningEffort,signal,schema})
      const msg=response?.choices?.[0]?.message??response
      const text=msg?.tool_calls?.[0]?.function?.arguments??msg?.content??msg
      const data=typeof text==='string'?JSON.parse(text.slice(text.indexOf('{'),text.lastIndexOf('}')+1)):text
      if(!data?.summary||typeof data.summary!=='string')throw Error('模型未返回工程结论')
      return data
    } catch(e){
      if(signal?.aborted||tier==='json'||[401,403,429].includes(e.status))throw e
      onRetry?.(tier,e)
    }
  }
}
export async function readCompletion(response,onDelta){
  if(!response.ok)throw Object.assign(Error('模型请求失败，HTTP '+response.status),{status:response.status})
  if(!response.headers.get('content-type')?.includes('text/event-stream'))return response.json()
  let buffer='',content='',args=''
  for await(const part of response.body.pipeThrough(new TextDecoderStream())){
    buffer+=part
    const lines=buffer.split(/\r?\n/)
    buffer=lines.pop()
    for(const line of lines){
      if(!line.startsWith('data:')||line.includes('[DONE]'))continue
      const delta=JSON.parse(line.slice(5)).choices?.[0]?.delta
      const text=delta?.content||''
      const fragment=delta?.tool_calls?.[0]?.function?.arguments||''
      content+=text;args+=fragment
      if(text||fragment)onDelta?.(text||fragment)
    }
  }
  return args||content
}
