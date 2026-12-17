import {spawn} from 'node:child_process'
import path from 'node:path'
import {fileURLToPath} from 'node:url'
import {workspaceFile} from '../runtime/project-store.js'

const root=fileURLToPath(new URL('../..',import.meta.url))
export function builtinScript(args,env={}){
  // No Node flags, preload hooks, absolute paths, dot segments or linked scripts.
  if(!Array.isArray(args)||args.length!==1||typeof args[0]!=='string'||
    !/^core\/(?:[\w-]+\/)*[\w-]+\.m?js$/.test(args[0])||Object.keys(env).length)
    throw Error('内置 MCP 脚本路径或环境无效')
  return workspaceFile(root,path.resolve(root,args[0]))
}

const limit=2*1024*1024
const init={protocolVersion:'2024-11-05',capabilities:{},clientInfo:{name:'CircuiLab',version:'0.3.0'}}

// One short-lived process per discovery/call. The deadline includes startup,
// initialization and every response, even if stdout never yields a full frame.
export async function withMcpClient(config,run,{signal,timeoutMs=config.timeoutMs??15000}={}){
  signal?.throwIfAborted()
  const env={}
  for(const key of ['PATH','SystemRoot','WINDIR','PATHEXT','TEMP','TMP','TMPDIR','HOME','USERPROFILE','LANG'])
    if(process.env[key])env[key]=process.env[key]
  let {command,args}=config
  if(command==='__builtin_node__'){
    command=process.execPath
    args=[builtinScript(args,config.env)]
    if(process.versions.electron)env.ELECTRON_RUN_AS_NODE='1'
  }
  const child=spawn(command,args,{env:{...env,...config.env},shell:false,windowsHide:true,
    stdio:['pipe','pipe','ignore']})
  let buffer=Buffer.alloc(0),framed=config.framing==='content-length',seq=0,closed
  const pending=new Map()
  function stop(reason){
    if(closed)return
    closed=reason
    for(const p of pending.values())p.reject(reason)
    pending.clear()
    child.stdin.destroy()
    child.stdout.destroy()
    child.kill()
  }
  const abort=()=>stop(signal.reason??new DOMException('操作已取消','AbortError'))
  const timer=setTimeout(()=>stop(Error('MCP 请求超时')),timeoutMs)
  signal?.addEventListener('abort',abort,{once:true})
  const failed=()=>stop(Error('MCP 服务未启动或连接中断'))
  child.on('error',failed).on('close',failed)
  child.stdin.on('error',failed)
  child.stdout.on('error',failed)
  function send(message){
    if(closed)throw closed
    const data=JSON.stringify({jsonrpc:'2.0',...message})
    const length=Buffer.byteLength(data)
    if(length>limit)throw Error('MCP 请求过大')
    child.stdin.write(framed?'Content-Length: '+length+'\r\n\r\n'+data:data+'\n')
  }
  function request(method,params){
    const id=++seq
    return new Promise((resolve,reject)=>{
      send({id,method,params})
      pending.set(id,{resolve,reject})
    })
  }
  function receive(message){
    if(message.jsonrpc!=='2.0')throw Error()
    if(message.method){
      if(message.id!=null)send(message.method==='ping'?{id:message.id,result:{}}:
        {id:message.id,error:{code:-32601,message:'Method not found'}})
      return
    }
    const p=pending.get(message.id)
    if(!p)return
    pending.delete(message.id)
    if(message.error||message.result===undefined)p.reject(Error('MCP 服务返回错误'))
    else p.resolve(message.result)
  }
  child.stdout.on('data',chunk=>{
    try{
      buffer=Buffer.concat([buffer,chunk])
      while(buffer.length){
        if(buffer.length>limit+8192)throw Error()
        const nl=buffer.indexOf(10)
        if(nl<0)return
        const first=buffer.toString('utf8',0,nl).trim()
        if(/^content-length:/i.test(first)){
          const size=Number(first.slice(first.indexOf(':')+1))
          if(!Number.isSafeInteger(size)||size<=0||size>limit)throw Error()
          const header=buffer.toString('latin1',0,8192).match(/\r?\n\r?\n/)
          if(!header)return
          const start=header.index+header[0].length
          if(buffer.length<start+size)return
          framed=true
          receive(JSON.parse(buffer.toString('utf8',start,start+size)))
          buffer=buffer.subarray(start+size)
        }else{
          buffer=buffer.subarray(nl+1)
          if(first)receive(JSON.parse(first))
        }
      }
    }catch{stop(Error('MCP 消息无效或超过上限'))}
  })
  try{
    const hello=await request('initialize',init)
    if(!hello?.protocolVersion)throw Error('MCP 初始化失败')
    send({method:'notifications/initialized'})
    return await run({
      async listTools(){
        const tools=[]
        let cursor
        do{
          const page=await request('tools/list',cursor?{cursor}:{})
          if(!Array.isArray(page?.tools))throw Error('MCP 工具清单无效')
          tools.push(...page.tools)
          if(tools.length>512)throw Error('MCP 工具数量过多')
          cursor=page.nextCursor
        }while(cursor)
        return tools
      },
      callTool:(name,args)=>request('tools/call',{name,arguments:args})
    })
  }finally{
    clearTimeout(timer)
    signal?.removeEventListener('abort',abort)
    stop(Error('MCP 连接已关闭'))
  }
}
