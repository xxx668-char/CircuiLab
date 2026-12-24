import {spawn} from 'node:child_process'
import {existsSync, mkdirSync} from 'node:fs'
import {join} from 'node:path'
export const clean=v=>String(v??'').replace(/\b(?:sk-|ghp_|Bearer\s+)[\w.-]{6,}/ig,'[已隐藏]').replace(/(?:[a-z]:[\\/]|\\\\)[^\s"<>]*/ig,'[本地路径]').replace(/(?:api[_-]?key|password|token)\s*[:=]\s*\S+/gi,'[已隐藏]').slice(0,4000)
export const envForChild=()=>Object.fromEntries(Object.entries(process.env).filter(([k])=>!/(?:token|key|password|secret|^XG_API|^OPENAI|^DEEPSEEK|^ANTHROPIC|^NODE_OPTIONS|^PYTHONPATH)/i.test(k)))
export function providerFailure(which,raw,status){
 const label=({codex:'Codex CLI',agy:'Gemini CLI',api:'模型 API'})[which]||'模型'
 const reason=/location is not supported|user location|unsupported.country|地区限制/i.test(raw)?'当前地区无法使用此服务'
  :/insufficient[_ ](?:user[_ ])?quota|quota exhausted|insufficient.balance|额度不足|余额不足/i.test(raw)?'可用额度不足，请检查账户余额或配额'
  :/model_not_found|model[^\n]{0,100}(?:not supported|not available|does not exist)|unsupported model/i.test(raw)?'账号不支持当前型号，请检查模型权限或型号'
  :status===401||/unauthorized|authentication_failed|invalid.api.key/i.test(raw)?'身份验证失败，请检查登录或凭据'
  :status===429||/rate.limit/i.test(raw)?'请求频率受限，请稍后重试'
  :status===403?'服务拒绝访问，请核对权限':'未返回可用答复，请检查服务和连接'
 return label+' · '+reason+'。可切换到本地规则重试。'
}
function cliPath(which){
 const file=which==='codex'?join(process.env.APPDATA||'', 'npm/node_modules/@openai/codex/node_modules/@openai/codex-win32-x64/vendor/x86_64-pc-windows-msvc/bin/codex.exe'):join(process.env.LOCALAPPDATA||'','agy/bin/agy.exe')
 return existsSync(file)?file:which+(process.platform==='win32'?'.exe':'')
}
export function killChild(p){
 if(!p?.pid||p.exitCode!==null||p.signalCode!==null)return
 if(process.platform==='win32') spawn(join(process.env.SystemRoot,'System32/taskkill.exe'),['/T','/F','/PID',String(p.pid)],{windowsHide:true,stdio:'ignore'}).on('error',()=>p.kill())
 else p.kill()
}
const rules='你是循光工坊的光电循迹机器人工程师。仅分析纯文本，禁止工具、文件、命令和联网操作。只输出单个JSON，无Markdown，格式 {"intent":"create|edit|ask|resume","changes":{},"reply":"中文方案、依据或答复"}。新设计是create；明确修改当前工程才是edit；询价、假设、讨论、要求采购烧录或不支持的任务均为ask；继续是resume。changes只含本次明确数值约束或新建时合理的设计参数，字段 probeMm 探头前伸40~80，trackMm轮距116~160，wheelMm轮径54~70，speedMmS速度120~340，controlGain 0.08~0.25，budget元，noPrinter布尔。编辑时用修改后绝对值。咨询不产生变更。只支持差速车，五路数字传感器，STM32F407和TB6612FNG候选。价格、电流和硬件待核。不可宣称工具成功或实车合格。reply限制120字。'
export function parseReply(v) {
 const x=JSON.parse(String(v).trim().replace(/^\x60{3}(?:json)?\s*|\s*\x60{3}$/gi,''))
 if(!['create','ask','edit','resume'].includes(x?.intent)||!x.reply||typeof x.reply!=='string'||Array.isArray(x.changes)||typeof x.changes!=='object'||!x.changes)throw Error('模型方案不符合工程规格')
 return {intent:x.intent,changes:x.changes,reply:clean(x.reply).slice(0,600)}
}
function cli(which,input,{cwd,signal,onText}){
 const cod=which==='codex'
 const args=cod?['exec',...(process.env.XG_CODEX_MODEL?['-m',process.env.XG_CODEX_MODEL]:[]),'--ignore-user-config','--ignore-rules','--skip-git-repo-check','--ephemeral','--sandbox','read-only','-c','model_reasoning_effort="low"','-c','mcp_servers={}','--json','-']:['--no-server','--mode','plan','--sandbox','--disable-slash-commands','--model',process.env.XG_AGY_MODEL||'gemini-helium-low','--print-timeout','95s','--print',input]
 return new Promise((resolve,reject)=>{
  signal.throwIfAborted()
  const p=spawn(cliPath(which),args,{cwd,windowsHide:true,env:envForChild(),stdio:'pipe'})
  let out='',error=''
  const abort=()=>killChild(p)
  signal.addEventListener('abort',abort,{once:true})
  p.stdin.on('error',()=>{})
  p.stdin.end(cod?input:undefined)
  p.stdout.setEncoding('utf8').on('data',s=>{out+=s;if(out.length>500000)abort()})
  p.stderr.setEncoding('utf8').on('data',s=>{error=(error+s).slice(-2000)})
  p.on('error',()=>reject(Error(which+' CLI 无法启动，请检查本机安装')))
  p.on('close',code=>{
   signal.removeEventListener('abort',abort)
   if(signal.aborted)return reject(signal.reason)
   if(code){
    const events=out.split(/\r?\n/).flatMap(line=>{try{return [JSON.parse(line)]}catch{return []}})
    const cause=events.findLast(e=>e.type==='turn.failed'||e.type==='error')
    const diagnostic=cause?.error?.message||cause?.message||error
    return reject(Error(providerFailure(which,diagnostic)))
   }
   let usage=null
   if(cod){
    const events=out.split(/\r?\n/).flatMap(line=>{try{return [JSON.parse(line)]}catch{return []}})
    out=events.filter(e=>e.item?.type==='agent_message'&&e.type==='item.completed').at(-1)?.item.text
    usage=events.find(e=>e.type==='turn.completed')?.usage
   }
   if(!out)return reject(Error('未收到模型的最终答复'))
   onText(out);resolve({out,usage})
  })
 })
}
async function api(input,{signal,onText}){
 const {XG_API_KEY:key,XG_API_BASE:origin,XG_MODEL:model}=process.env
 if(!key||!origin||!model)throw Error('API 未配置。请为进程设置 XG_API_BASE、XG_MODEL 和 XG_API_KEY')
 const base=new URL(origin)
 if(base.protocol!=='https:'||base.username||base.password||base.search||base.hash)throw Error('请使用 HTTPS 服务地址')
 base.pathname=(base.pathname==='/'?'/v1':base.pathname.replace(/\/+$/,''))+'/chat/completions'
 const r=await fetch(base,{method:'POST',signal,redirect:'error',headers:{authorization:'Bearer '+key,'Content-Type':'application/json'},body:JSON.stringify({model,stream:true,messages:[{role:'user',content:input}]})})
 if(!r.ok)throw Error(providerFailure('api',await r.text().catch(()=>''),r.status))
 let out='',usage
 if(r.headers.get('content-type')?.includes('application/json')){const response=await r.json();out=response.choices?.[0]?.message?.content;usage=response.usage;onText(out)}
 else {
 let buffer=''
 for await(const part of r.body.pipeThrough(new TextDecoderStream())){
  const lines=(buffer+part).split(/\r?\n/);buffer=lines.pop()
  for(const line of lines){
   if(!line.startsWith('data:')||line.includes('[DONE]'))continue
   let f
   try{f=JSON.parse(line.slice(5))}catch{throw Error('模型返回的流式数据无法解析')}
   if(f.error)throw Error(providerFailure('api',JSON.stringify(f.error)))
   const token=f.choices?.[0]?.delta?.content
   if(f.usage)usage=f.usage
   if(token){out+=token;onText(out)}
  }
  if(out.length+buffer.length>16000)throw Error('模型输出超出规格上限')
 }
 }
 return {out,usage}
}
export async function propose(which,text,spec,{cwd,signal=new AbortController().signal,emit=()=>{},history=[],context=null}){
 if(!['codex','agy','api'].includes(which))throw Error('未知模型')
 mkdirSync(cwd,{recursive:true})
 const start=performance.now()
 let first=null
 const onText=s=>{first??=Math.round(performance.now()-start);const m=/"reply"\s*:\s*"([^"\\]*)/.exec(s);if(m?.[1])emit({type:'text',value:clean(m[1])})}
 const input=rules+'\n工程和最近对话 '+JSON.stringify({spec,context,history:history.slice(-4).map(s=>clean(s).slice(0,280))})+'\n本轮输入 '+JSON.stringify(clean(text))
 const opts={cwd,signal:AbortSignal.any([signal,AbortSignal.timeout(110000)]),onText}
 const {out,usage}=await (which==='api'?api(input,opts):cli(which,input,opts))
 const counts=Object.fromEntries(Object.entries(usage||{}).filter(([k,v])=>/^(input|output|cached_input|prompt|completion|total)_tokens$/.test(k)&&Number.isSafeInteger(v)&&v>=0))
 let reply
 try{reply=parseReply(out)}catch{throw Error('模型未返回有效工程规格，请重试或切换本地规则。')}
 return {...reply,metrics:{which,firstMs:first,elapsedMs:Math.round(performance.now()-start),usage:counts,cost:null}}
}
