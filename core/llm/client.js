import {accountStatus,cliInvoke} from './cli-client.js'
import {invokeStructuredStep,readCompletion,schema} from './protocol.js'
const registry=[
  ['codex-cli','cli-account','gpt-6.3-astra'],['gemini-cli','cli-account','gemini-2.5-pro'],
  ['relay','relay',''],['openrouter','relay','openai/gpt-5','https://openrouter.ai/api/v1'],['custom','relay',''],
  ['deepseek','api','deepseek-reasoner','https://api.deepseek.com/v1'],
  ['openai','api','gpt-5','https://api.openai.com/v1'],
  ['gemini','api','gemini-2.5-pro','https://generativelanguage.googleapis.com/v1beta/openai'],
  ['qwen','api','qwen-max','https://dashscope.aliyuncs.com/compatible-mode/v1'],
  ['glm','api','glm-4.6','https://open.bigmodel.cn/api/paas/v4']
].map(([id,group,model,baseUrl])=>({id,group,model,baseUrl}))
export const providers=()=>registry.map(p=>p.group==='cli-account'?{...p,...accountStatus(p.id)}:p)
function config(opts){
  const p=registry.find(p=>p.id===opts.provider)
  if(!p)throw Error('请选择模型服务')
  const model=opts.model||p.model
  const reasoningEffort=opts.reasoningEffort||'medium'
  if(!['low','medium','high'].includes(reasoningEffort))throw Error('思考强度无效')
  if(p.group==='cli-account')return {...opts,id:p.id,model,reasoningEffort}
  const url=new URL(p.group==='relay'&&opts.baseUrl||p.baseUrl)
  if(url.protocol!=='https:'&&!(url.protocol==='http:'&&['localhost','127.0.0.1'].includes(url.hostname)))throw Error('中转站必须使用 HTTPS')
  if(url.search||url.hash||url.username||url.password)throw Error('服务地址不能包含凭据或查询参数')
  return {base:url.href.replace(/\/$/,''),model,reasoningEffort,headers:{'Content-Type':'application/json',Authorization:'Bearer '+(opts.apiKey||'')}}
}
export async function listModels(opts){
  const c=config(opts)
  if(c.id)return [c.model]
  const r=await fetch(c.base+'/models',{headers:c.headers,signal:AbortSignal.timeout(15000),redirect:'error'})
  if(!r.ok)throw Error('模型列表获取失败，HTTP '+r.status)
  return (await r.json()).data.map(p=>p.id)
}
export async function ask(opts,{prompt,signal,workspace,onDelta,onRetry}){
  const c=config(opts)
  if(!c.model)throw Error('请先设置模型名称')
  const instruction='仅分析所给数据，不调用外部命令。用中文回复。根据以下 JSON Schema 输出一个 JSON 对象。'+JSON.stringify(schema)+'\n'+prompt
  return invokeStructuredStep(async({tier,reasoningEffort})=>{
    if(c.id)return cliInvoke({...c,prompt:instruction,signal,workspace,onDelta})
    const body={model:c.model,stream:true,reasoning_effort:reasoningEffort,messages:[{role:'user',content:instruction}]}
    if(tier==='tools'){
      body.tools=[{type:'function',function:{name:'engineering_result',parameters:schema}}]
      body.tool_choice='required'
    }
    if(tier==='json')body.response_format={type:'json_object'}
    const response=await fetch(c.base+'/chat/completions',{method:'POST',headers:c.headers,body:JSON.stringify(body),redirect:'error',signal})
    return readCompletion(response,onDelta)
  },{signal,reasoningEffort:c.reasoningEffort,onRetry})
}
