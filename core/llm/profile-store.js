import {currentProfile} from './deepseek.js'
import {spawnSync} from 'node:child_process'
import {join} from 'node:path'
import {randomBytes,createCipheriv,createDecipheriv} from 'node:crypto'
const wrapped=new Map()
function dpapi(bytes,protect){
  const fn=protect?'Protect':'Unprotect'
  const script="Add-Type -AssemblyName System.Security; $a=[Convert]::FromBase64String([Console]::In.ReadToEnd()); [Convert]::ToBase64String([Security.Cryptography.ProtectedData]::"+fn+"($a,$null,'CurrentUser'))"
  const exe=join(process.env.SystemRoot,'System32/WindowsPowerShell/v1.0/powershell.exe')
  const out=spawnSync(exe,['-NoProfile','-NonInteractive','-Command',script],{input:bytes.toString('base64'),windowsHide:true,timeout:10000,encoding:'utf8'})
  if(out.status!==0||!out.stdout.trim())throw Error('Windows 凭据保护失败')
  return out.stdout.trim()
}
function seal(data,cache){
  if(process.platform!=='win32'||!data.profiles.some(p=>p.apiKey))return data
  if(!cache.key){
    const key=randomBytes(32)
    cache.id=dpapi(key,true)
    cache.key=key
    wrapped.set(cache.id,cache.key)
  }
  const iv=randomBytes(12),cipher=createCipheriv('aes-256-gcm',cache.key,iv)
  const body=Buffer.concat([cipher.update(JSON.stringify(data)),cipher.final(),cipher.getAuthTag()])
  return {format:'dpapi-v1',id:cache.id,iv:iv.toString('base64'),body:body.toString('base64')}
}
function unseal(row,cache){
  if(row?.format!=='dpapi-v1')return row
  const key=(cache.id===row.id&&cache.key)||wrapped.get(row.id)||Buffer.from(dpapi(Buffer.from(row.id,'base64'),false),'base64')
  const data=Buffer.from(row.body,'base64'),d=createDecipheriv('aes-256-gcm',key,Buffer.from(row.iv,'base64'))
  d.setAuthTag(data.subarray(-16))
  const value=JSON.parse(Buffer.concat([d.update(data.subarray(0,-16)),d.final()]).toString())
  Object.assign(cache,{id:row.id,key})
  return value
}
export function publicProfiles(data){
  return {...data,profiles:data.profiles.map(p=>({...p,hasKey:!!p.apiKey,apiKey:''}))}
}
export function restoreProfile(body,saved){
  const old=saved.profiles.find(p=>p.id===(body.profileId||body.id))
  if((body.apiKey==null||body.apiKey==='')&&old&&old.provider===body.provider&&old.baseUrl===body.baseUrl)return {...body,apiKey:old.apiKey}
  return body
}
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
    return currentProfile({id,provider,model,label,group,baseUrl,apiKey,fetchedModels,lastLatencyMs,active})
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
  const cache={}
  const file=()=>workspaceFile(dataDir,'providers.json')
  function load(){
    let data
    try{data=unseal(JSON.parse(fs.readFileSync(file(),'utf8')),cache)}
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
    try{atomicWrite(file(),JSON.stringify(seal(saved,cache),null,2))}
    catch{throw Error(redact('模型配置保存失败，请检查文件权限'))}
    return {...saved,persisted:true}
  }
  return {load,save}
}
