import fs from 'node:fs'
import {atomicWrite,redact,workspaceFile} from '../runtime/project-store.js'
import {withMcpClient} from './mcp-client.js'

const identifier=v=>typeof v==='string'&&/^[A-Za-z0-9_-]{1,64}$/.test(v)
const valid=v=>typeof v==='string'&&v.length<=8192&&!v.includes('\0')
const object=v=>v&&typeof v==='object'&&!Array.isArray(v)
const hidden='[已隐藏]'
function validate(input,previous){
  if(!object(input)||!identifier(input.id))throw Error('MCP 服务编号无效')
  const {id,name,command,args=[],env={},enabled=true,allowWrite=false,timeoutMs=15000,framing='ndjson'}=input
  if(!valid(name)||!name.trim()||name.length>120||!valid(command)||!command.trim()||/[\r\n]/.test(command)||
    !Array.isArray(args)||args.length>256||!args.every(valid)||!object(env)||
    Object.entries(env).some(([k,v])=>!/^[a-zA-Z_]\w*$/.test(k)||!valid(v))||
    typeof enabled!=='boolean'||typeof allowWrite!=='boolean'||!Number.isInteger(timeoutMs)||
    timeoutMs<1||timeoutMs>120000||!['ndjson','content-length'].includes(framing))
    throw Error('MCP 服务配置无效')
  const values=Object.fromEntries(Object.entries(env).map(([k,v])=>[k,v===hidden?previous?.env[k]??'':v]))
  return {id,name,command,args:[...args],env:values,enabled,allowWrite,timeoutMs,framing}
}
const sanitize=(value,config)=>redact(value,Object.values(config.env))
function publicView(row){
  const {env,...rest}=row
  return {...sanitize(rest,row),env:Object.fromEntries(Object.keys(env).map(k=>[k,hidden]))}
}

export function createMcpRegistry({dataDir}){
  const file=()=>workspaceFile(dataDir,'mcp-servers.json')
  const read=()=>fs.existsSync(file())?JSON.parse(fs.readFileSync(file(),'utf8')):[]
  const save=rows=>atomicWrite(file(),JSON.stringify(rows,null,2))
  function find(id){
    const row=read().find(r=>r.id===id)
    if(!row)throw Error('未找到 MCP 服务')
    return row
  }
  function upsert(input){
    const rows=read(),old=rows.find(r=>r.id===input?.id)
    const config=validate({...old,...input},old)
    const unchanged=old&&JSON.stringify(validate(old))===JSON.stringify({...config,enabled:old.enabled,allowWrite:old.allowWrite})
    const row={...config,tools:unchanged?old.tools:[],latencyMs:unchanged?old.latencyMs:null}
    save([...rows.filter(r=>r.id!==row.id),row])
    return publicView(row)
  }
  function remove(id){
    find(id)
    save(read().filter(r=>r.id!==id))
    return {ok:true}
  }
  async function test(idOrConfig,{signal,timeoutMs}={}){
    const stored=typeof idOrConfig==='string'
    const before=stored?find(idOrConfig):read().find(r=>r.id===idOrConfig?.id)
    const config=stored?validate(before):validate(idOrConfig,before)
    const start=performance.now()
    const raw=await withMcpClient(config,c=>c.listTools(),{signal,timeoutMs})
    const tools=sanitize(raw.map(({name,description,inputSchema})=>{
      if(typeof name!=='string'||!/^[\w.-]{1,128}$/.test(name))throw Error('MCP 工具名无效')
      return {name,description:String(description??'').slice(0,1500),inputSchema:object(inputSchema)?inputSchema:{type:'object'}}
    }),config)
    const latencyMs=Math.round(performance.now()-start)
    const current=read(),row=current.find(r=>r.id===config.id)
    if(JSON.stringify(row)!==JSON.stringify(before))throw Error('测试期间 MCP 服务配置有变')
    save([...current.filter(r=>r.id!==config.id),{...config,tools,latencyMs}])
    return {ok:true,tools,latencyMs}
  }
  function listAvailableTools({allowWrite=false}={}){
    return read().filter(r=>r.enabled&&(!r.allowWrite||allowWrite===true)).flatMap(r=>
      r.tools.map(tool=>({...tool,serverId:r.id,toolName:tool.name,id:'mcp:'+r.id+':'+tool.name,allowWrite:r.allowWrite})))
  }
  async function callTool(serverId,toolName,args={},{signal,allowWrite=false,timeoutMs}={}){
    const row=find(serverId)
    if(!row.enabled||(row.allowWrite&&allowWrite!==true)||!row.tools.some(t=>t.name===toolName))
      throw Error('MCP 工具未启用或未经授权')
    if(!object(args))throw Error('MCP 工具参数无效')
    const result=await withMcpClient(validate(row),c=>c.callTool(toolName,args),{signal,timeoutMs})
    if(result?.isError)throw Error('MCP 工具执行失败')
    return sanitize(result,row)
  }
  return {list:()=>read().map(publicView),upsert,remove,test,listAvailableTools,callTool}
}
