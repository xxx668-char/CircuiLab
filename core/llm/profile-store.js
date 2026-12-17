import fs from 'node:fs'
import {atomicWrite,redact,workspaceFile} from '../runtime/project-store.js'

const defaults={plannerProfileId:'',fastProfileId:'',fallbackProfileId:''}
const object=v=>v&&typeof v==='object'&&!Array.isArray(v)
const string=v=>typeof v==='string'

function validate(payload){
  if(!Array.isArray(payload?.profiles))throw Error('模型配置列表无效')
  const ids=new Set()
  const profiles=payload.profiles.map(row=>{
    if(!object(row))throw Error('模型配置格式无效')
    const {id,provider,model,label='',group='',baseUrl='',apiKey='',fetchedModels=[],lastLatencyMs=null,active=false}=row
    if(![id,provider,model,label,group,baseUrl,apiKey].every(string)||!id.trim()||!provider.trim()||ids.has(id)||
      !Array.isArray(fetchedModels)||!fetchedModels.every(string)||typeof active!=='boolean'||
      lastLatencyMs!==null&&(!Number.isFinite(lastLatencyMs)||lastLatencyMs<0))throw Error('模型配置字段无效或编号重复')
    ids.add(id)
    return {id,provider,model,label,group,baseUrl,apiKey,fetchedModels,lastLatencyMs,active}
  })
  const {roleRouting:input={}}=payload
  if(!object(input))throw Error('模型角色路由无效')
  const roleRouting={...defaults}
  for(const key of Object.keys(defaults)){
    if(!Object.hasOwn(input,key))continue
    if(!string(input[key])||input[key]&&!ids.has(input[key]))throw Error('模型角色路由编号无效')
    roleRouting[key]=input[key]
  }
  return {profiles,roleRouting}
}

export function createProviderStore(dataDir){
  const file=()=>workspaceFile(dataDir,'providers.json')
  function load(){
    let data
    try{data=JSON.parse(fs.readFileSync(file(),'utf8'))}
    catch(e){
      if(e.code==='ENOENT')return {profiles:[],roleRouting:{...defaults},updatedAt:null}
      // JSON parse errors can include snippets of the credentials.
      throw Error(redact('模型配置读取失败，请检查文件格式和权限'))
    }
    if(!string(data?.updatedAt)||!Number.isFinite(Date.parse(data.updatedAt)))throw Error('模型配置时间无效')
    return {...validate(data),updatedAt:data.updatedAt}
  }
  function save(payload){
    const saved={...validate(payload),updatedAt:new Date().toISOString()}
    try{atomicWrite(file(),JSON.stringify(saved,null,2))}
    catch{throw Error(redact('模型配置保存失败，请检查文件权限'))}
    return {...saved,persisted:true}
  }
  return {load,save}
}
