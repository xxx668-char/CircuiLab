import fs from 'node:fs'
import {workspaceFile,atomicWrite,redact} from '../../runtime/project-store.js'
import {digest} from './native.js'

export function repairReferences(parts){
  const used=new Set(),aliases=new Map()
  for(const {ref} of parts){
    if(typeof ref!=='string'||used.has(ref))throw Error('位号重复或无效 '+ref)
    used.add(ref)
  }
  for(const p of parts){
    if(/^[A-Z][A-Z0-9_]{0,12}\d$/.test(p.ref))continue
    const prefix=/^([A-Za-z]{1,5})(?:[_-][A-Za-z0-9_-]{1,28})?$/.exec(p.ref)?.[1]?.toUpperCase()
    if(!prefix||p.fixed||p.locked)throw Error('位号重复或无效 '+p.ref)
    let i=1
    while(used.has(prefix+i))i++
    used.add(prefix+i)
    aliases.set(p.ref,prefix+i)
    p.ref=prefix+i
  }
  for(const p of parts)if(aliases.has(p.near))p.near=aliases.get(p.near)
  return Array.from(aliases,([before,ref])=>({code:'REFERENCE_REPAIRED',before,ref}))
}

// Only merge a single addressed row. Reject out-of-scope model rewrites.
export function patchComponent(input,ref,reply){
  const rows=reply?.parts
  if(!Array.isArray(rows)||rows.length!==1||rows[0]?.ref!==ref||
      !rows[0].pins||typeof rows[0].pins!=='object'||Array.isArray(rows[0].pins))
    throw Error('局部修复只能返回 '+ref+' 的完整引脚表')
  const before=input.parts.filter(p=>p.ref===ref)
  if(before.length!==1)throw Error('局部修复目标不唯一')
  const {part=before[0].part,pins}=rows[0]
  if((before[0].fixed||before[0].locked)&&part!==before[0].part)throw Error('不可替换锁定器件')
  return {...input,parts:input.parts.map(p=>p.ref!==ref?p:{...p,part,pins,nets:undefined})}
}

export function savePlanning(dir,identity,data,clean){
  const text=JSON.stringify(clean(redact({version:1,identity,...data})))
  const hash=digest(text)
  atomicWrite(workspaceFile(dir,'agent','planning-'+hash+'.json'),text)
  return hash
}
export function readPlanning(dir,identity,hash){
  if(!/^[0-9a-f]{64}$/.test(hash))throw Error('无效接线断点')
  const text=fs.readFileSync(workspaceFile(dir,'agent','planning-'+hash+'.json'),'utf8')
  if(digest(text)!==hash)throw Error('接线断点内容已变更，请重新提交')
  const row=JSON.parse(text)
  if(row.version!==1||JSON.stringify(row.identity)!==JSON.stringify(identity)||!row.catalog?.length)
    throw Error('接线断点不属于当前任务')
  return row
}
