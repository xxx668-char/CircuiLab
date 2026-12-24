import {effortFor,usageFields} from './effort.js'
import {flash,pro,officialModels,deepseekOrigin,officialDeepSeek,normalizeDeepSeekModel} from './deepseek.js'
import {accountStatus,cliInvoke,listCliModels} from './cli-client.js'
import {invokeStructuredStep,readCompletion,schema} from './protocol.js'
import {redact} from '../runtime/project-store.js'

const agy=['gemini-4-neon-high','gemini-4-carbon-medium','gemini-4-hydrogen-high','claude-sonnet-5-5-medium','claude-opus-5-5-high','gemini-pro-orchestrator-neon']
const gpt=['gpt-6.3-astra','gpt-6.2-sol','gpt-6.1-terra','gpt-6-luna']
const gemini=['gemini-4-neon','gemini-4-carbon','gemini-4-hydrogen','gemini-3.5-flash-lite']
const claude=['claude-5.5-opus','claude-5.5-sonnet','claude-5.5-haiku']
const relayDeepSeek='deepseek-v4-pro' // Relays use separate model identifiers.
const agyLabels={
  'gemini-4-neon-high':'Gemini 4 Neon (High) · 推荐',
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
const deepseekLabels={[flash]:'DeepSeek V4.1 Flash · 推荐最新',[pro]:'DeepSeek V4 Pro · 深度推理'}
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
  preset('deepseek','DeepSeek 官方','api',deepseekOrigin,officialModels,flash,{modelLabels:deepseekLabels}),
  preset('qwen','通义千问 Qwen · 阿里云百炼','api','https://dashscope.aliyuncs.com/compatible-mode/v1',
    ['qwen-4-max','qwen4-35b-a3b','qwen3.8-max','qwen3.8-flash','qwen3.7-plus'],'qwen-4-max',{modelLabels:{
      'qwen-4-max':'Qwen 4 Max · 深度推理','qwen4-35b-a3b':'Qwen 4 35B A3B · 混合专家',
      'qwen3.8-max':'Qwen 3.8 Max · 高阶推理','qwen3.8-flash':'Qwen 3.8 Flash · 快速响应','qwen3.7-plus':'Qwen 3.7 Plus · 通用任务'
    }}),
  preset('glm','智谱 GLM · BigModel','api','https://open.bigmodel.cn/api/paas/v4',
    ['glm-5.4','glm-5.3','glm-5.3-flash','glm-4.7','glm-4.7-flash'],'glm-5.4',{modelLabels:{
      'glm-5.4':'GLM 5.4 · 深度推理','glm-5.3':'GLM 5.3 · 通用推理','glm-5.3-flash':'GLM 5.3 Flash · 快速响应',
      'glm-4.7':'GLM 4.7 · 通用任务','glm-4.7-flash':'GLM 4.7 Flash · 轻量任务'
    }}),
  preset('moonshot','月之暗面 Kimi','api','https://api.moonshot.cn/v1',
    ['kimi-k2.5','kimi-k2-thinking','kimi-k2-turbo-preview'],'kimi-k2.5',{modelLabels:{
      'kimi-k2.5':'Kimi K2.5 · 通用推理','kimi-k2-thinking':'Kimi K2 Thinking · 深度推理',
      'kimi-k2-turbo-preview':'Kimi K2 Turbo · 快速预览'
    }}),
  preset('doubao','字节豆包 · 火山方舟','api','https://ark.cn-beijing.volces.com/api/v3',
    ['doubao-seed-2.1-pro','doubao-seed-2.1-turbo'],'doubao-seed-2.1-pro',{modelLabels:{
      'doubao-seed-2.1-pro':'豆包 Seed 2.1 Pro · 深度推理','doubao-seed-2.1-turbo':'豆包 Seed 2.1 Turbo · 快速响应'
    }}),
  preset('minimax','MiniMax 开放平台','api','https://api.minimaxi.com/v1',
    ['MiniMax-M2.5','MiniMax-M2.5-highspeed'],'MiniMax-M2.5',{modelLabels:{
      'MiniMax-M2.5':'MiniMax M2.5 · 通用推理','MiniMax-M2.5-highspeed':'MiniMax M2.5 · 高速版'
    }}),
  preset('siliconflow','硅基流动 SiliconFlow','api','https://api.siliconflow.cn/v1',
    ['deepseek-ai/DeepSeek-V4.1-Flash','deepseek-ai/DeepSeek-V4-Pro','Qwen/Qwen4-35B-A3B','THUDM/GLM-5.3','moonshotai/Kimi-K2.5']),
  preset('xai','xAI Grok','api','https://api.x.ai/v1',['grok-4','grok-4-fast']),
  preset('openrouter','OpenRouter API','api','https://openrouter.ai/api/v1',
    ['openai/'+gpt[0],'google/'+gemini[0],'anthropic/'+claude[1],'deepseek/'+relayDeepSeek,
      'deepseek/'+flash,'qwen/qwen-4-max','z-ai/glm-5.3','moonshotai/kimi-k2.5']),
  preset('custom','自定义 API（可接其他兼容接口）','api','',
    [gpt[0],claude[1],gemini[0],flash,relayDeepSeek,'qwen-4-max','glm-5.3','kimi-k2.5'],'')
]
export const providers=()=>registry.map(p=>({...p,models:[...p.models],...(p.group==='cli-account'&&accountStatus(p.id))}))

function config(opts){
  const providerId=opts.provider==='relay'?'custom':opts.provider
  const p=registry.find(p=>p.id===providerId)
  if(!p)throw Error('请选择模型服务')
  for(const field of ['apiKey','model','baseUrl','profileId']){
    if(opts[field]!=null&&typeof opts[field]!=='string')throw Error('模型配置格式无效')
  }
  const model=opts.model?.trim()||p.model
  const reasoningEffort=opts.reasoningEffort==='auto'?'low':opts.reasoningEffort||'medium'
  if(!['low','medium','high'].includes(reasoningEffort))throw Error('思考强度无效')
  if(p.group==='cli-account')return {p,id:p.id,model,reasoningEffort}
  const url=new URL(opts.baseUrl||p.baseUrl)
  if(url.protocol!=='https:'&&!(url.protocol==='http:'&&['localhost','127.0.0.1','[::1]'].includes(url.hostname)))throw Error('接口地址必须使用 HTTPS')
  if(url.search||url.hash||url.username||url.password)throw Error('服务地址不能包含凭据或查询参数')
  const path=url.pathname.replace(/\/+$/,'')
  const native=p.id==='anthropic'&&url.hostname==='api.anthropic.com'&&!path.endsWith('/chat/completions')
  const base=url.origin+(native?'/v1':path.replace(/\/chat\/completions$/,''))
  const headers={'Content-Type':'application/json'}
  if(native){
    headers['x-api-key']=opts.apiKey||''
    headers['anthropic-version']='2023-06-01'
  }else if(opts.apiKey)headers.Authorization='Bearer '+opts.apiKey
  if(officialDeepSeek(opts)){
    // The general UI's medium tier isn't accepted here. Use the API default.
    return {p,base,model:normalizeDeepSeekModel(opts.model),reasoningEffort:reasoningEffort==='medium'?undefined:reasoningEffort,
      headers,native,officialDeepSeek:true}
  }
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
  if(c.officialDeepSeek){
    const models=officialModels.filter(id=>ids.includes(id))
    if(!models.length)throw Error('DeepSeek 未返回可用官方模型，请核对 API 地址和模型权限')
    return models
  }
  if(!ids.length){
    if(c.native)return fallback()
    throw Error('服务未返回可用模型')
  }
  return [...new Set(ids)]
}

const system='仅分析所给数据，不调用外部命令。用中文回复。'
async function complete(c,ctx,tier){
  const usage={}
  const done=ctx.meter?.start({stage:ctx.stage||ctx.role||'chat',provider:c.p.id,
    effort:c.native||c.id==='gemini-cli'?'unconfirmed':c.reasoningEffort||'default',
    format:tier||'text',retry:!!ctx.retry||!!tier&&tier!=='tools'})
  try{
    const result=await send(c,{...ctx,onUsage:data=>Object.assign(usage,usageFields(data))},tier)
    done?.(true,usage)
    return result
  }catch(e){done?.(false,usage);throw e}
}
async function send(c,{desktopStream,onTransport,onUsage,prompt,promptPrefix='',signal,workspace,onDelta,chat=false,images=[],fetchImpl=globalThis.fetch,responseSchema=schema,probe=false},tier){
  if(!c.model)throw Error('请先设置模型名称')
  const instruction=system+(tier?'根据以下 JSON Schema 输出一个 JSON 对象。'+JSON.stringify(responseSchema):'')
  const text=promptPrefix+instruction+'\n'+prompt
  if(chat&&c.id==='codex-cli'&&desktopStream){
    const result=await desktopStream.run({...c,signal,onDelta,onTransport,prompt:text})
    if(result!==null)return result
  }
  if(c.id)return cliInvoke({...c,probe,chat,responseSchema:tier?responseSchema:undefined,prompt:text+(tier&&tier!=='tools'?'\n上次响应无效。仅输出单个完整 JSON 对象，必须提供字符串 summary，不使用 Markdown。':''),signal,workspace,onDelta})
  const body={model:c.model,stream:true,messages:[{role:'user',content:c.native?promptPrefix+prompt:text}]}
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
    body.max_tokens=tier||chat?8192:64
    if(tier==='tools'){
      body.tools=[{name:'engineering_result',input_schema:responseSchema}]
      body.tool_choice={type:'tool',name:'engineering_result'}
    }
  }else{
    if((tier||chat)&&c.reasoningEffort)body.reasoning_effort=c.reasoningEffort
    if(tier==='tools'){
      body.tools=[{type:'function',function:{name:'engineering_result',parameters:responseSchema}}]
      body.tool_choice='required'
    }
    if(tier==='json')body.response_format={type:'json_object'}
  }
  const response=await fetchImpl(c.base+(c.native?'/messages':'/chat/completions'),
    {method:'POST',headers:c.headers,body:JSON.stringify(body),redirect:'error',signal})
  return readCompletion(response,onDelta,{chat,onUsage})
}

export async function testConnection(opts,context){
  const c=config(opts)
  if(opts.apiKey&&c.model.includes(opts.apiKey))throw Error('请检查模型名称')
  const start=performance.now()
  const probe=c.id?{...c,reasoningEffort:'low'}:c
  const reply=await complete(probe,{...context,probe:true,prompt:'仅回复连接成功'})
  const message=reply?.choices?.[0]?.message??reply
  if(!(typeof message==='string'?message.trim():message?.content||message?.tool_calls?.length||message?.summary))
    throw Error('模型未返回内容')
  return {ok:true,latencyMs:Math.round(performance.now()-start),model:c.model}
}

const snapshot=store=>store?.load?.()??store
export function collectSensitiveKeys(opts,store){
  const rows=[opts,...Object.values(opts?.roleConfigs??{}),...(snapshot(store)?.profiles??[])]
  return [...new Set(rows.map(p=>p?.apiKey).filter(k=>typeof k==='string'&&k))].sort((a,b)=>b.length-a.length)
}

function sameTarget(a,b){
  if(a.provider!==b.provider)return false
  const preset=registry.find(p=>p.id===a.provider)
  const model=o=>officialDeepSeek(o)?normalizeDeepSeekModel(o.model):String(o.model??'').trim()||preset?.model
  const endpoint=o=>String(o.baseUrl||preset?.baseUrl||'').replace(/\/+$/,'').replace(/\/chat\/completions$/,'')
  return model(a)===model(b)&&(preset?.group==='cli-account'||endpoint(a)===endpoint(b)&&(a.apiKey||'')===(b.apiKey||''))
}

export function resolveRoleOptions(opts,role='planner',{store,primary}={}){
  const saved=snapshot(store)
  const key=role+'ProfileId'
  const id=opts.roleRouting?.[key]??saved?.roleRouting?.[key]
  const profile=id&&saved?.profiles?.find(p=>p.id===id)
  const selected=opts.roleConfigs?.[role]??profile
  if(!selected)return role==='fallback'?undefined:opts
  const provider=selected.provider??opts.provider
  const sameProvider=provider===opts.provider
  const baseUrl=selected.baseUrl??(sameProvider?opts.baseUrl:'')
  // A role can inherit a model endpoint, never its key across endpoints.
  const inherit=sameProvider&&baseUrl===opts.baseUrl
  const resolved={...opts,provider,baseUrl,model:selected.model??(sameProvider?opts.model:''),
    apiKey:selected.apiKey??(inherit?opts.apiKey:''),label:selected.label??provider,
    profileId:selected.id??selected.profileId,reasoningEffort:selected.reasoningEffort??opts.reasoningEffort}
  if(role==='fallback'&&sameTarget(primary??resolveRoleOptions(opts,'planner',{store:saved}),resolved))return
  return resolved
}

export function isFailoverEligible(error,signal){
  if(signal?.aborted||error?.name==='AbortError')return false
  const status=error?.status??error?.statusCode
  if(status!=null)return status===408||status===429||status>=500
  return error?.name==='TimeoutError'||error?.message==='fetch failed'||(error?.code==='CLI_EXIT'&&error.exitCode!==0)
}

// A provider may echo a credential across multiple streaming events. Only hold
// the suffix that could still become a key before forwarding a delta.
function safeDeltas(emit,keys){
  if(!emit||!keys.length)return
  let pending=''
  return chunk=>{
    let text=pending+(chunk??'')
    for(const key of keys)text=text.replaceAll(key,'[已隐藏]')
    let end=text.length
    if(chunk!=null)for(const key of keys){
      for(let i=Math.max(0,text.length-key.length+1);i<end;i++)
        if(key.startsWith(text.slice(i))){end=i;break}
    }
    pending=text.slice(end)
    if(end)emit(text.slice(0,end))
  }
}

export async function askText(opts,context){
  const c=config(effortFor(opts,"chat")),keys=collectSensitiveKeys(opts,context.providerStore)
  const variant=c.id==='agy-cli'&&c.model.match(/-(none|low|medium|high|xhigh|max)$/i)?.[1]?.toLowerCase()
  const explicitlySent=variant||(!c.native&&c.id!=='gemini-cli'&&c.reasoningEffort)
  const effort={none:'关闭思考',low:'低档',medium:'中档',high:'高档',xhigh:'超高档',max:'最高档'}[explicitlySent]
  context.onRoute?.({model:redact(c.model,keys),effortLabel:effort?'请求'+effort:'实际档位未确认'})
  const stream=safeDeltas(context.onDelta,keys)
  let sent=false
  const emit=chunk=>{if(chunk){sent=true;(stream??context.onDelta)?.(chunk)}}
  const result=await complete(c,{...context,chat:true,onDelta:emit})
  stream?.()
  if(!sent){
    const text=result?.choices?.[0]?.message?.content??result
    if(typeof text!=='string'||!text.trim())throw Error('模型没有返回正文')
    context.onDelta?.(redact(text,keys))
  }
}

export async function ask(opts,context){
  const role=context.role||'planner',store=snapshot(context.providerStore)
  const primary=resolveRoleOptions(opts,role,{store})
  const fallback=resolveRoleOptions(opts,'fallback',{store,primary})
  const signal=context.signal??opts.signal,keys=collectSensitiveKeys(opts,store)
  const describe=(o,c)=>redact({provider:c.p.id,model:c.model,label:o.label||c.p.name},keys)
  const stream=safeDeltas(context.onDelta,keys)
  const onDelta=stream??context.onDelta
  const invoke=(c,retry=context.retry)=>invokeStructuredStep(({tier})=>complete(c,{...context,signal,onDelta,retry},tier),
    {signal,reasoningEffort:c.reasoningEffort,onRetry:context.onRetry,shouldFailover:fallback?isFailoverEligible:undefined})
  const c=config(effortFor(primary,context.stage)),from=describe(primary,c)
  context.onRoute?.({role,...from})
  try{return await invoke(c)}
  catch(error){
    if(error.budget||!fallback||!isFailoverEligible(error,signal))throw error
    const backup=config(effortFor(fallback.provider?.endsWith('-cli')&&opts.reasoningEffort==='auto'
      ?{...fallback,reasoningEffort:'auto'}:fallback,context.stage)),to=describe(fallback,backup)
    context.onFailover?.({from,to,reason:redact(error.message||'模型请求失败',keys)})
    return await invoke(backup,true)
  }finally{stream?.()}
}
