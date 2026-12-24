import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import {spawn} from 'node:child_process'
import {createInterface} from 'node:readline'
import {detectCli} from './cli-client.js'
import {safeCleanup} from '../runtime/project-store.js'

// Share only the stdio transport. Each prompt gets a new ephemeral, read-only thread.
export function desktopStream(root,{idle=300000,launch=spawn,detect=detectCli}={}){
  let current,closed=false
  function connect(){
    const cli=detect('codex-cli')
    if(!cli)throw Error('未检测到 Codex')
    const dir=fs.mkdtempSync(path.join(root,'consult-'))
    const env={...process.env,TEMP:dir,TMP:dir}
    for(const k of Object.keys(env))if(/API_KEY|_TOKEN$|_SECRET$/i.test(k))delete env[k]
    if(cli.exe===process.execPath)env.ELECTRON_RUN_AS_NODE='1'
    const opts=['mcp_servers={}','plugins={}','web_search="disabled"','project_doc_max_bytes=0',
      ...['apps','plugins','hooks','memories','shell_tool','unified_exec','multi_agent'].map(k=>'features.'+k+'=false')]
    let child
    try{child=launch(cli.exe,[...cli.args,'app-server','--stdio',...opts.flatMap(x=>['-c',x])],
      {cwd:dir,windowsHide:true,env,stdio:['pipe','pipe','ignore']})}catch(e){safeCleanup(dir);throw e}
    const pending=new Map(),sessions=new Map()
    let seq=0,timer,dead=false
    function write(data){if(!dead)child.stdin.write(JSON.stringify(data)+'\n')}
    function shutdown(){
      if(dead)return
      dead=true;clearTimeout(timer)
      if(current===self)current=null
      const error=Error('Codex 连接已中断，未自动重发')
      for(const r of pending.values())r.reject(error)
      for(const s of sessions.values())s.fail(error)
      pending.clear();sessions.clear()
      child.stdin.end()
      if(child.exitCode===null)setTimeout(()=>{if(child.exitCode===null)child.kill()},1800).unref()
    }
    function call(method,params,timeout=10000){
      if(dead)return Promise.reject(Error('Codex 服务不可用'))
      const id=++seq
      return new Promise((resolve,reject)=>{
        const timer=setTimeout(()=>{pending.delete(id);reject(Error('Codex 初始化超时'))},timeout)
        const clear=fn=>value=>{clearTimeout(timer);pending.delete(id);fn(value)}
        pending.set(id,{resolve:clear(resolve),reject:clear(reject)})
        write({method,id,params})
      })
    }
    const self={dir,shutdown,call,sessions,users:0,hold(){clearTimeout(timer);self.users++},
      release(){if(!--self.users&&!dead)timer=setTimeout(shutdown,idle).unref()}}
    child.on('error',shutdown).on('close',()=>{shutdown();safeCleanup(dir)})
    child.stdin.on('error',shutdown)
    createInterface({input:child.stdout}).on('line',line=>{
      let r
      try{r=JSON.parse(line)}catch{return shutdown()}
      if(r.id!=null){
        if(r.method){write({id:r.id,error:{code:-32601,message:'Tools disabled'}});return}
        const req=pending.get(r.id)
        if(r.error)req?.reject(Error('Codex 请求未能完成，请核对本机版本、登录状态与模型权限'))
        else req?.resolve(r.result)
        return
      }
      const p=r.params||{}
      sessions.get(p.threadId)?.event(r.method,p)
    })
    self.ready=call('initialize',{clientInfo:{name:'circuilab',title:'CircuiLab',version:'0.9.2'}}).then(async()=>{
      write({method:'initialized'})
      const {config}=await call('config/read',{includeLayers:false})
      self.disabled=Object.fromEntries(Object.keys(config.mcp_servers||{}).map(k=>[k,{enabled:false}]))
    })
    return self
  }
  function accountStamp(){
    const f=path.join(process.env.CODEX_HOME||path.join(os.homedir(),'.codex'),'auth.json')
    return f+':'+fs.statSync(f,{throwIfNoEntry:false})?.mtimeMs
  }
  async function run({prompt,model,reasoningEffort,signal,onDelta,onTransport}){
    signal?.throwIfAborted()
    if(closed)throw Error('服务已关闭')
    const stamp=accountStamp()
    if(current&&current.stamp!==stamp)current.shutdown()
    let conn,sent=false,id,abort
    try{
      const warm=!!current
      conn=current??=connect()
      conn.stamp=stamp
      conn.hold()
      await conn.ready
      signal?.throwIfAborted()
      const result=await conn.call('thread/start',{model,cwd:conn.dir,ephemeral:true,sandbox:'read-only',approvalPolicy:'never',
        baseInstructions:'只根据用户提供的文本回答硬件问题。禁止工具、文件、命令和外部操作。只输出中文答复。',
        config:{web_search:'disabled',mcp_servers:conn.disabled,project_doc_max_bytes:0}})
      id=result.thread?.id
      if(!id||result.model!==model||result.sandbox?.type!=='readOnly'||result.approvalPolicy!=='never')throw Error('隔离检查未通过')
      signal?.throwIfAborted()
      const mcp=await conn.call('mcpServerStatus/list',{threadId:id,limit:100})
      if(!Array.isArray(mcp.data)||mcp.nextCursor||mcp.data.some(v=>!Object.hasOwn(conn.disabled,v.name)||
        Object.keys(v.tools||{}).length||v.resources?.length||v.resourceTemplates?.length))throw Error('工具隔离不可用')
      signal?.throwIfAborted()
      onTransport?.(warm?'reuse':'start')
      return await new Promise((resolve,reject)=>{
        let body='',turn,ended=false,aborted=false
        const visible=new Set()
        const end=(error)=>{
          if(ended)return
          ended=true
          if(error)reject(error)
          else if(!body.trim())reject(Error('Codex 没有返回正文'))
          else resolve(body)
        }
        function interrupt(){
          if(id&&turn)conn.call('turn/interrupt',{threadId:id,turnId:turn}).catch(()=>{})
        }
        abort=()=>{aborted=true;interrupt();end(signal.reason)}
        signal?.addEventListener('abort',abort,{once:true})
        const emit=s=>{if(s){body+=s;onDelta?.(s)}}
        conn.sessions.set(id,{fail:end,event(method,p){
          if(ended||turn&&p.turnId&&turn!==p.turnId)return
          const it=p.item
          if(method==='turn/started')turn=p.turn.id
          if(method==='item/started'&&it?.type==='agentMessage'&&it.phase!=='commentary')visible.add(it.id)
          if(method==='item/agentMessage/delta'&&visible.has(p.itemId))emit(p.delta)
          if(method==='item/completed'&&it?.type==='agentMessage'&&it.phase!=='commentary'&&typeof it.text==='string'){
            if(it.text.startsWith(body))emit(it.text.slice(body.length))
            else if(it.text.trim()!==body.trim())end(Error('Codex 回复未完整传输，请重试'))
          }
          if(method==='turn/completed')end(p.turn.status==='completed'?null:Error('Codex 回复中断，请检查连接或额度'))
        }})
        sent=true
        conn.call('turn/start',{threadId:id,model,effort:reasoningEffort,input:[{type:'text',text:prompt}]},30000)
          .then(r=>{turn=r.turn.id;if(aborted)interrupt()}).catch(end)
      })
    }catch(e){
      if(sent||closed||signal?.aborted)throw e
      onTransport?.('fallback')
      if(conn?.users===1)conn.shutdown()
      return null
    }finally{
      if(abort)signal?.removeEventListener('abort',abort)
      if(id){conn.sessions.delete(id);conn.call('thread/unsubscribe',{threadId:id}).catch(()=>{})}
      conn?.release()
    }
  }
  return {run,get active(){return !!current},close(){closed=true;current?.shutdown()}}
}
