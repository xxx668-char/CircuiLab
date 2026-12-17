import {accountStatus,cliInvoke,listCliModels} from './cli-client.js'
import {invokeStructuredStep,readCompletion,schema} from './protocol.js'

const agy=['gemini-4-neon-high','gemini-4-carbon-medium','gemini-4-hydrogen-high','claude-sonnet-5-5-medium','claude-opus-5-5-high','gemini-pro-orchestrator-neon']
const gpt=['gpt-6.3-astra','gpt-6.2-sol','gpt-6.1-terra','gpt-6-luna']
const gemini=['gemini-4-neon','gemini-4-carbon','gemini-4-hydrogen','gemini-3.5-flash-lite']
const claude=['claude-5.5-opus','claude-5.5-sonnet','claude-5.5-haiku']
const deepseek=['deepseek-v4-pro','deepseek-v4.1-flash','deepseek-reasoner','deepseek-chat']
const agyLabels={
  'gemini-4-neon-high':'Gemini 4 Neon (High) · 推荐主力',
  'gemini-4-neon-xhigh':'Gemini 4 Neon (XHigh) · 复杂攻坚',
  'gemini-4-neon-medium':'Gemini 4 Neon (Medium)',
  'gemini-4-neon-low':'Gemini 4 Neon (Low) · 快速',
  'gemini-4-carbon-medium':'Gemini 4 Carbon (Medium) · 均衡快速',
  'gemini-4-carbon-high':'Gemini 4 Carbon (High)',
  'gemini-4-carbon-low':'Gemini 4 Carbon (Low) · 极速',
  'gemini-4-hydrogen-high':'Gemini 4 Hydrogen (High) · 轻量极速',
  'gemini-4-hydrogen-medium':'Gemini 4 Hydrogen (Medium)',
  'claude-sonnet-5-5-medium':'Claude Sonnet 5.5 (Medium)',
  'claude-opus-5-5-high':'Claude Opus 5.5 (High) · 深度推理',
  'gemini-pro-orchestrator-neon':'Orchestrator (Neon)'
}
const gptLabels={
  'gpt-6.3-astra':'GPT-6.3 Astra · 旗舰推理',
  'gpt-6.2-sol':'GPT-6.2 Sol · 均衡',
  'gpt-6.1-terra':'GPT-6.1 Terra · 快速',
  'gpt-6-luna':'GPT-6 Luna · 轻量'
}
const deepseekLabels={
  'deepseek-v4-pro':'DeepSeek V4 Pro · 性价比主力',
  'deepseek-v4.1-flash':'DeepSeek V4.1 Flash · 极速',
  'deepseek-reasoner':'DeepSeek Reasoner',
  'deepseek-chat':'DeepSeek Chat'
}
function preset(id,name,group,baseUrl,models,model=models[0],extra={}){
  const cli=group==='cli-account'
  const supportsFetchModels=extra.supportsFetchModels??!cli
  return {id,name,group,baseUrl,model,models,supportsFetchModels,requiresKey:!cli&&id!=='custom',
    ...(extra.modelLabels?{modelLabels:extra.modelLabels}:{})}
}
const registry=[
  preset('agy-cli','Antigravity CLI（反重力账号）','cli-account','',agy,agy[0],{supportsFetchModels:true,modelLabels:agyLabels}),
  preset('codex-cli','Codex CLI（OpenAI 账号）','cli-account','',gpt,gpt[0],{modelLabels:gptLabels}),
  preset('gemini-cli','Gemini CLI（独立 Google CLI · 非反重力）','cli-account','',gemini),
  preset('openai','OpenAI 官方','api','https://api.openai.com/v1',gpt,gpt[0],{modelLabels:gptLabels}),
  preset('gemini','Google Gemini 官方','api','https://generativelanguage.googleapis.com/v1beta/openai',gemini),
  preset('anthropic','Anthropic Claude','api','https://api.anthropic.com/v1',claude,claude[1]),
  preset('deepseek','DeepSeek 官方','api','https://api.deepseek.com/v1',deepseek,deepseek[0],{modelLabels:deepseekLabels}),
  preset('qwen','通义千问 Qwen','api','https://dashscope.aliyuncs.com/compatible-mode/v1',['qwen-4-max','qwen4-35b-a3b','qwen3.8-flash']),
  preset('glm','智谱 GLM','api','https://open.bigmodel.cn/api/paas/v4',['glm-5.4','glm-5.3','glm-5.3-flash']),
  preset('openrouter','OpenRouter 聚合','relay','https://openrouter.ai/api/v1',
    ['openai/'+gpt[0],'google/'+gemini[0],'anthropic/'+claude[1],'deepseek/'+deepseek[0]]),
  preset('relay','兼容中转站（New API / One API）','relay','',[gpt[0],claude[1],gemini[0],deepseek[0]],''),
  preset('custom','自定义 OpenAI 兼容接口','relay','',[],'')
]
export const providers=()=>registry.map(p=>({...p,models:[...p.models],...(p.group==='cli-account'&&accountStatus(p.id))}))

function config(opts){
  const p=registry.find(p=>p.id===opts.provider)
  if(!p)throw Error('请选择模型服务')
  for(const field of ['apiKey','model','baseUrl','profileId']){
    if(opts[field]!=null&&typeof opts[field]!=='string')throw Error('模型配置格式无效')
  }
  const model=opts.model?.trim()||p.model
  const reasoningEffort=opts.reasoningEffort||'medium'
  if(!['low','medium','high'].includes(reasoningEffort))throw Error('思考强度无效')
  if(p.group==='cli-account')return {p,id:p.id,model,reasoningEffort}
  const url=new URL(opts.baseUrl||p.baseUrl)
  if(url.protocol!=='https:'&&!(url.protocol==='http:'&&['localhost','127.0.0.1','[::1]'].includes(url.hostname)))throw Error('中转站必须使用 HTTPS')
  if(url.search||url.hash||url.username||url.password)throw Error('服务地址不能包含凭据或查询参数')
  const path=url.pathname.replace(/\/+$/,'')
  const native=p.id==='anthropic'&&url.hostname==='api.anthropic.com'&&!path.endsWith('/chat/completions')
  const base=url.origin+(native?'/v1':path.replace(/\/chat\/completions$/,''))
  const headers={'Content-Type':'application/json'}
  if(native){
    headers['x-api-key']=opts.apiKey||''
    headers['anthropic-version']='2023-06-01'
  }else if(opts.apiKey)headers.Authorization='Bearer '+opts.apiKey
  return {p,base,model,reasoningEffort,headers,native}
}

export async function listModels(opts){
  const c=config(opts)
  const safeId=id=>typeof id==='string'&&id.trim()&&!(opts.apiKey&&id.includes(opts.apiKey))
  const fallback=()=>c.p.models.filter(safeId)
  if(c.id==='agy-cli'){
    const live=await listCliModels('agy-cli',{signal:opts.signal})
    return live.length?[...new Set(live.filter(safeId))]:fallback()
  }
  if(c.id)return fallback()
  const r=await fetch(c.base+'/models',{headers:c.headers,signal:AbortSignal.timeout(15000),redirect:'error'})
  if(c.native&&[404,405,501].includes(r.status))return fallback()
  if(!r.ok)throw Error('模型列表获取失败，HTTP '+r.status)
  const data=(await r.json().catch(()=>null))?.data
  const ids=Array.isArray(data)?data.map(row=>row?.id).filter(safeId).map(id=>id.trim()):[]
  if(!ids.length){
    if(c.native)return fallback()
    throw Error('服务未返回可用模型')
  }
  return [...new Set(ids)]
}

const system='仅分析所给数据，不调用外部命令。用中文回复。'
async function complete(c,{prompt,signal,workspace,onDelta,images=[]},tier){
  if(!c.model)throw Error('请先设置模型名称')
  const instruction=system+(tier?'根据以下 JSON Schema 输出一个 JSON 对象。'+JSON.stringify(schema):'')
  const text=instruction+'\n'+prompt
  if(c.id)return cliInvoke({...c,prompt:text,signal,workspace,onDelta})
  const body={model:c.model,stream:true,messages:[{role:'user',content:c.native?prompt:text}]}
  if(images.length){
    const user=body.messages[0]
    user.content=[{type:'text',text:user.content},...images.map(({mime,base64})=>{
      if(!['image/png','image/jpeg'].includes(mime)||typeof base64!=='string'||!base64||
        base64.length>5592408||Buffer.byteLength(base64,'base64')>4194304||/[^a-z0-9+/=]/i.test(base64))
        throw Error('图片格式或大小无效')
      return c.native?{type:'image',source:{type:'base64',media_type:mime,data:base64}}:
        {type:'image_url',image_url:{url:'data:'+mime+';base64,'+base64}}
    })]
  }
  if(c.native){
    body.system=instruction
    body.max_tokens=tier?8192:64
    if(tier==='tools'){
      body.tools=[{name:'engineering_result',input_schema:schema}]
      body.tool_choice={type:'tool',name:'engineering_result'}
    }
  }else{
    if(tier)body.reasoning_effort=c.reasoningEffort
    if(tier==='tools'){
      body.tools=[{type:'function',function:{name:'engineering_result',parameters:schema}}]
      body.tool_choice='required'
    }
    if(tier==='json')body.response_format={type:'json_object'}
  }
  const response=await fetch(c.base+(c.native?'/messages':'/chat/completions'),
    {method:'POST',headers:c.headers,body:JSON.stringify(body),redirect:'error',signal})
  return readCompletion(response,onDelta)
}

export async function testConnection(opts,context){
  const c=config(opts)
  if(opts.apiKey&&c.model.includes(opts.apiKey))throw Error('请检查模型名称')
  const start=performance.now()
  const probe=c.id?{...c,reasoningEffort:'low'}:c
  const reply=await complete(probe,{...context,prompt:'仅回复连接成功'})
  const message=reply?.choices?.[0]?.message??reply
  if(!(typeof message==='string'?message.trim():message?.content||message?.tool_calls?.length||message?.summary))
    throw Error('模型未返回内容')
  return {ok:true,latencyMs:Math.round(performance.now()-start),model:c.model}
}

export async function ask(opts,context){
  const c=config(opts)
  return invokeStructuredStep(({tier})=>complete(c,context,tier),
    {signal:context.signal,reasoningEffort:c.reasoningEffort,onRetry:context.onRetry})
}
