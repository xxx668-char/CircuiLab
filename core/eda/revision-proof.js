import fs from 'node:fs'
import path from 'node:path'
import {atomicWrite,workspaceFile,safeCleanup} from '../runtime/project-store.js'
import {sha256} from './modular-edit.js'
import {runNativeJlcDrc,edaStatus} from './jlc-bridge.js'
import {runKicadDrc} from './kicad-bridge.js'

const members=['bom.json','part-evidence.json','schematic-preview.svg','connectivity.json','design.json','pcb-plan.json','pcb-preflight.json','erc-report.json','drc-report.json','drc-repair-log.json']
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
export function snapshot(root,dir,file,{parent,design=false,check={},project,preflight}={}){
  const hash=sha256(fs.readFileSync(file)),files={}
  const base=design?dir:Object.keys(parent?.proof?.files||{}).length?revisionPath(root,parent.revision):root
  const sub=workspaceFile(root,dir,'agent')
  fs.mkdirSync(sub,{recursive:true})
  for(const name of members){
    if(!design&&(name.startsWith('drc-')||name==='pcb-preflight.json'))continue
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
  // A parent review describes only its original copper. Never rebind it by copying.
  const reviewName='pcb-preflight.json'
  const parentReview=parent?.proof?.files?.[reviewName]
  const reviewRequired=!!(preflight||files[reviewName]||parentReview||parent?.proof?.reviewRequired)
  if(!design&&reviewRequired){
    let current=preflight
    if(!current&&parentReview&&parent.proof.hash===hash){
      const bytes=fs.readFileSync(workspaceFile(root,base,'agent',reviewName))
      if(sha256(bytes)!==parentReview)throw Error('原预审记录已变化')
      current=JSON.parse(bytes)
    }
    const sheet=project&&workspaceFile(root,dir,'board','sch','Schematic1','P1.esch2')
    if(current&&current.pcbHash===hash&&sheet&&current.schHash===sha256(fs.readFileSync(sheet))){
      const bytes=JSON.stringify(current,null,2)
      atomicWrite(path.join(sub,reviewName),bytes)
      files[reviewName]=sha256(bytes)
    }else if(preflight)throw Error('预审与本版工程不匹配')
  }
  const sch=workspaceFile(root,dir,'board','module.kicad_sch')
  if(!design&&parent?.proof&&file.endsWith('.kicad_pcb')){
    const src=workspaceFile(root,revisionPath(root,parent.revision),'board','module.kicad_sch')
    if(fs.existsSync(src))atomicWrite(sch,fs.readFileSync(src))
  }
  if(fs.existsSync(sch))projectFiles[path.relative(dir,sch)]=sha256(fs.readFileSync(sch))
  const verified=check.passed===true&&check.drcCount===0&&check.ratlineCount===0&&(!check.pcbHash||check.pcbHash===hash)
  const nativeStatus=check.available===false?'not_run':verified?'passed':'failed'
  const ercStatus=check.erc==='passed'?'passed':check.erc==='failed'?'failed':check.ercPassed===true?'passed':'not_run'
  const verification={
    native:{
      status:nativeStatus,
      erc:ercStatus,
      ercErrorCount:check.ercErrorCount??null,
      ercWarningCount:check.ercWarningCount??null,
      drcCount:check.drcCount??null,
      ratlineCount:check.ratlineCount??null,
      edaVersion:check.edaVersion||'unknown',
      checkedAt:check.checkedAt||new Date().toISOString()
    },
    manufacturing:{
      status:check.manufacturing?.status||'not_run',
      checkedAt:check.manufacturing?.checkedAt??null
    },
    hardware:{
      status:check.hardware?.status||'not_run',
      checkedAt:check.hardware?.checkedAt??null
    }
  }
  const proof={schema:'circuilab.revision-proof.v2',hash,verified,files,project,projectFiles,reviewRequired,from:parent?.revision,
    drcCount:check.drcCount??null,ratlineCount:check.ratlineCount??null,edaVersion:verification.native.edaVersion,
    checkedAt:verification.native.checkedAt,verification}
  atomicWrite(path.join(dir,'proof.json'),JSON.stringify(proof,null,2))
  return proof
}
export function recordManufacturingCheck(workspace,revision,fileSha256,{passed,score,nativeGerber,step3D,packId}){
  if(!/^[a-f0-9]{64}$/.test(fileSha256))throw Error('板图 SHA-256 无效')
  const file=workspaceFile(workspace,revisionPath(workspace,revision),'proof.json')
  const proof=fs.existsSync(file)?JSON.parse(fs.readFileSync(file,'utf8')):
    {schema:'circuilab.revision-proof.v2',hash:fileSha256,verified:false,files:{},projectFiles:{}}
  if(proof.hash!==fileSha256)throw Error('制造检查与修订 SHA-256 不匹配')
  proof.verification={
    ...verifyProofBinding(proof,fileSha256).verification,
    manufacturing:{status:passed?'passed':'failed',score,nativeGerber:Boolean(nativeGerber),step3D:Boolean(step3D),
      packId:packId||null,checkedAt:new Date().toISOString()}
  }
  atomicWrite(file,JSON.stringify(proof,null,2))
  return proof.verification
}
export function verifyProofBinding(proof,actualSha256){
  if(!proof)return {valid:false,status:'missing',reason:'缺少验收报告',verification:{
    native:{status:'not_run',erc:'not_run',drcCount:null,ratlineCount:null,edaVersion:'unknown',checkedAt:null},
    manufacturing:{status:'not_run',checkedAt:null},
    hardware:{status:'not_run',checkedAt:null}
  }}
  const verification=proof.verification??{
    native:{status:proof.verified?'passed':proof.drcCount==null?'not_run':'failed',erc:'not_run',
      drcCount:proof.drcCount??null,ratlineCount:proof.ratlineCount??null,edaVersion:proof.edaVersion||'unknown',checkedAt:proof.checkedAt??null},
    manufacturing:{status:'not_run',checkedAt:null},
    hardware:{status:'not_run',checkedAt:null}
  }
  if(proof.hash!==actualSha256){
    return {valid:false,status:'invalidated',reason:'候选文件已改动，原验收报告已失效',expectedHash:proof.hash,actualHash:actualSha256,
      verification:{
        native:{...verification.native,status:'invalidated'},
        manufacturing:{...verification.manufacturing,status:'invalidated'},
        hardware:{...verification.hardware,status:verification.hardware.status==='not_run'?'not_run':'invalidated'}
      },proof}
  }
  return {valid:true,status:verification.native.status,proof,verification}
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
  if(r.available!==false&&!r.passed)throw Object.assign(Error('原生检查未通过，拒绝修改 DRC '+r.drcCount+' 飞线 '+r.ratlineCount),{native:r})
  if(hash!==sha256(fs.readFileSync(file)))throw Error('检查期间文件已改变')
  return {...r,pcbHash:hash}
}
