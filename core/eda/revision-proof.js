import fs from 'node:fs'
import path from 'node:path'
import {atomicWrite,workspaceFile,safeCleanup} from '../runtime/project-store.js'
import {sha256} from './modular-edit.js'
import {runNativeJlcDrc,edaStatus} from './jlc-bridge.js'
import {runKicadDrc} from './kicad-bridge.js'

const members=['bom.json','part-evidence.json','schematic-preview.svg','connectivity.json','design.json','erc-report.json','drc-report.json','drc-repair-log.json']
export function revisionPath(root,n){
  return workspaceFile(root,'revisions','rev-'+String(n).padStart(3,'0'))
}
export function evidence(root,n,hash){
  const dir=revisionPath(root,n),file=workspaceFile(root,dir,'proof.json')
  if(!fs.existsSync(file))return null
  const data=JSON.parse(fs.readFileSync(file,'utf8'))
  if(data.hash!==hash)throw Error('修订与检查凭证不匹配')
  for(const [name,digest] of Object.entries(data.files)){
    if(!members.includes(name)||sha256(fs.readFileSync(workspaceFile(root,dir,'agent',name)))!==digest)
      throw Error('修订资料校验失败')
  }
  for(const [name,digest] of Object.entries(data.projectFiles||{})){
    if(sha256(fs.readFileSync(workspaceFile(root,dir,name)))!==digest)throw Error('工程快照校验失败')
  }
  return data
}
export function snapshot(root,dir,file,{parent,design=false,check={},project}={}){
  const hash=sha256(fs.readFileSync(file)),files={}
  const base=design?dir:Object.keys(parent?.proof?.files||{}).length?revisionPath(root,parent.revision):root
  const sub=workspaceFile(root,dir,'agent')
  fs.mkdirSync(sub,{recursive:true})
  for(const name of members){
    if(!design&&name.startsWith('drc-'))continue
    const src=workspaceFile(root,base,'agent',name)
    if(!fs.existsSync(src))continue
    const content=fs.readFileSync(src)
    if(!design)atomicWrite(path.join(sub,name),content)
    files[name]=sha256(content)
  }
  const projectFiles={}
  project=project||parent?.proof?.project
  if(project){
    const src=workspaceFile(root,project),dest=workspaceFile(root,dir,'board')
    if(src!==dest){
      if(!fs.existsSync(workspaceFile(root,src,'Circuit.eprj3')))throw Error('缺少原生项目')
      fs.cpSync(src,dest,{recursive:true,filter:f=>!fs.lstatSync(f).isSymbolicLink()})
      atomicWrite(workspaceFile(root,dest,'pcb','PCB1.epcb2'),fs.readFileSync(file))
    }
    project=path.relative(root,dest)
    for(const member of ['Circuit.eprj3','sch/Schematic1/P1.esch2','pcb/PCB1.epcb2']){
      const entry=workspaceFile(root,dest,member)
      projectFiles[path.relative(dir,entry)]=sha256(fs.readFileSync(entry))
    }
  }
  const sch=workspaceFile(root,dir,'board','module.kicad_sch')
  if(!design&&parent?.proof&&file.endsWith('.kicad_pcb')){
    const src=workspaceFile(root,revisionPath(root,parent.revision),'board','module.kicad_sch')
    if(fs.existsSync(src))atomicWrite(sch,fs.readFileSync(src))
  }
  if(fs.existsSync(sch))projectFiles[path.relative(dir,sch)]=sha256(fs.readFileSync(sch))
  const verified=check.passed===true&&check.drcCount===0&&check.ratlineCount===0&&(!check.pcbHash||check.pcbHash===hash)
  const proof={hash,verified,files,project,projectFiles,from:parent?.revision,
    drcCount:check.drcCount??null,ratlineCount:check.ratlineCount??null}
  atomicWrite(path.join(dir,'proof.json'),JSON.stringify(proof))
  return proof
}
export async function checkEdit({root,file,dir,project,withEdaLock,signal}){
  const hash=sha256(fs.readFileSync(file))
  let r
  if(file.endsWith('.kicad_pcb'))r=await runKicadDrc(file,{signal})
  else if(project&&edaStatus().available){
    const src=workspaceFile(root,project)
    const copy=fs.mkdtempSync(path.join(dir,'check-'))
    try{
      fs.cpSync(src,copy,{recursive:true,filter:f=>!fs.lstatSync(f).isSymbolicLink()})
      const pcb=path.join(copy,'pcb','PCB1.epcb2')
      atomicWrite(pcb,fs.readFileSync(file))
      r=await runNativeJlcDrc(copy,{signal,dataDir:dir,withEdaLock})
      if(sha256(fs.readFileSync(pcb))!==hash)throw Error('验收期间板图变化')
    }finally{safeCleanup(copy)}
  }else return {passed:false,available:false}
  if(r.available!==false&&!r.passed)throw Error('原生检查未通过，拒绝修改 DRC '+r.drcCount+' 飞线 '+r.ratlineCount)
  if(hash!==sha256(fs.readFileSync(file)))throw Error('检查期间文件已改变')
  return {...r,pcbHash:hash}
}
