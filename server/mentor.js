import fs from 'node:fs'
import path from 'node:path'
import {randomUUID} from 'node:crypto'
import {atomicWrite,safeCleanup,workspaceFile,redact,errorMessage} from '../core/runtime/project-store.js'
import {parseKicad,parseEpcb2} from '../core/eda/board-loader.js'
import {runDfmCheck} from '../core/eda/manufacture.js'
import {sha256} from '../core/eda/modular-edit.js'
import {mentorContext,copyDigest,materialize,membersDigest,pcbPath} from './mentor-context.js'

const version=JSON.parse(fs.readFileSync(new URL('../package.json',import.meta.url))).version
const idPattern=/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/
const expired='预览已失效，请重新检查并确认修改范围'
const stale='源板、规则或副本已变化，原有检查失效，请重新预览'
const pending='独立副本已保存。原生 DRC 待验证，尚未核实制造和实物。'
const now=()=>new Date().toISOString()
function store(dir,record){
  const data=JSON.stringify(record)
  atomicWrite(workspaceFile(dir,'lesson.json'),JSON.stringify({data,digest:sha256(data)}))
}
function load(root,id){
  if(typeof id!=='string'||!idPattern.test(id))throw Error('副本编号无效')
  const dir=workspaceFile(root,id)
  const {data,digest}=JSON.parse(fs.readFileSync(workspaceFile(dir,'lesson.json'),'utf8'))
  if(sha256(data)!==digest)throw Error('副本记录已损坏')
  const record=JSON.parse(data)
  if(record.revisionId!==id)throw Error('副本记录不匹配')
  return record
}
function paths(root,record){
  const dir=workspaceFile(root,record.revisionId)
  const directory=workspaceFile(dir,'board')
  return {dir,directory,file:workspaceFile(directory,pcbPath(record.format))}
}
function checked(root,record,ctx){
  try{
    const {directory}=paths(root,record)
    if(ctx?.binding===record.binding&&copyDigest(directory)===record.copyHash)return record
  }catch{/* A missing or redirected file must invalidate every prior result. */}
  return {...record,status:'stale',message:stale,native:null}
}
function summary(root,record){
  const {revisionId,kind,createdAt,status,message,native,changes,local}=record
  const location=status==='stale'?{}:paths(root,record)
  return {revisionId,kind,createdAt,status,message,native,changes,local,canRepour:!!record.canRepour,
    file:location.file,directory:location.directory}
}
function localMetrics(ctx,text){
  const board=ctx.format==='kicad'?parseKicad(text,ctx.target):parseEpcb2(text,ctx.target,new Map(ctx.library))
  return runDfmCheck(board).summary
}
function nativeResult(result,hash){
  // A successful process exit alone is insufficient evidence of a clean board.
  if(result?.status==='passed'&&(result.drcCount!==0||result.unconnected!==0||result.readback!==true||
    result.pcbHash!==hash||!result.toolVersion||result.toolVersion==='unknown'))
    return {status:'failed',message:'原生检查证据不完整，未能确认工具版本、违规与未连接数'}
  if(!['passed','pending','failed'].includes(result?.status))return {status:'failed',message:'原生检查未返回有效结果'}
  return redact(result)
}

// Mentor candidates deliberately never become delivery revisions. Only an explicit
// review of the exact bytes may create a copy, never a browser-supplied path or patch.
export function createMentor({project,editable,revising,withEdaLock,verify}){
  const previews=new Map()
  async function run(op,body,signal){
    if(!body||typeof body.projectId!=='string'||!body.projectId)throw Error('请先打开工程')
    const prior=project(body.projectId)
    const {workspace}=prior
    if(revising.has(workspace))throw Error('正在保存或核验副本，请稍后再试')
    revising.add(workspace)
    try{
      const root=workspaceFile(workspace,'agent','mentor')
      const token=previews.get(body.previewId)
      if(op==='cancel'||op==='apply'){
        if(!token||token.workspace!==workspace)throw Error(expired)
        previews.delete(body.previewId)
        if(op==='cancel')return {cancelled:true}
        if(Date.now()>=token.until)throw Error(expired)
      }
      const {inspectMentor,previewMentor,MENTOR_RULES_VERSION}=await import('../core/eda/mentor-engine.js')
      const src=editable(prior)
      const context=()=>mentorContext(prior,src,MENTOR_RULES_VERSION)
      let ctx
      try{ctx=await context()}catch(e){
        if(op!=='inspect'&&op!=='report')throw e
        ctx={warning:errorMessage(e),format:/\.kicad_pcb$/i.test(src.name)?'kicad':'jlceda'}
      }
      const confirmSource=async()=>{
        signal.throwIfAborted()
        if((await mentorContext(prior,editable(prior),MENTOR_RULES_VERSION)).binding!==ctx.binding)throw Error(expired)
      }
      const options={library:new Map(ctx.library),signal,rules:ctx.rules}
      const diagnose=()=>inspectMentor(src.text,src.name,options)
      if(op==='inspect'){
        const revisions=[]
        for(const id of fs.existsSync(root)?fs.readdirSync(root).filter(id=>idPattern.test(id)):[]){
          try{revisions.push(summary(root,checked(root,load(root,id),ctx)))}
          catch{revisions.push({revisionId:id,status:'stale',message:'副本记录损坏，请重新检查',changes:[]})}
        }
        const scan=ctx.warning?{findings:[],warning:ctx.warning}:diagnose()
        return {...scan,format:ctx.format,version,sourceHash:src.sha256,
          revisions:revisions.sort((a,b)=>String(b.createdAt).localeCompare(String(a.createdAt)))}
      }
      if(op==='preview'||op==='apply'){
        if((token?.sourceHash??body.sourceHash)!==src.sha256||token&&token.binding!==ctx.binding)throw Error(expired)
        const findingId=token?.findingId??body.findingId
        const finding=diagnose().findings.find(f=>f.id===findingId)
        if(!finding?.repairable)throw Error('问题已经变化或需要人工复核，不能自动修改')
        const {text,changes}=await previewMentor(src.text,src.name,findingId,options)
        const hash=sha256(text)
        if(hash===src.sha256||!changes?.length)throw Error('缺少有效改动')
        const local={before:localMetrics(ctx,src.text),after:localMetrics(ctx,text)}
        const stamp=sha256(JSON.stringify([hash,changes,local]))
        await confirmSource()
        if(op==='preview'){
          const previewId=randomUUID()
          for(const [id,p] of previews)if(p.until<=Date.now()||p.workspace===workspace)previews.delete(id)
          if(previews.size>=64)previews.delete(previews.keys().next().value)
          previews.set(previewId,{workspace,sourceHash:src.sha256,binding:ctx.binding,stamp,findingId,until:Date.now()+900000})
          return {previewId,changes,local}
        }
        if(token.stamp!==stamp)throw Error(expired)
        const revisionId=randomUUID(),files=new Map(ctx.files)
        files.set(ctx.target,Buffer.from(text))
        let canRepour=false
        if(ctx.format==='jlceda'&&files.has('Circuit.eprj3')&&/"type"\s*:\s*"POURED"/.test(text)){
          const {mergeJlcFills}=await import('../core/eda/mentor-native.js')
          try{canRepour=mergeJlcFills(text,text).count>0}catch{ /* leave unsupported fills for native manual review */ }
        }
        const record={schema:'mentor.lesson.v1',version,revisionId,createdAt:now(),kind:finding.kind,finding,
          changes,local,status:'pending',message:pending,format:ctx.format,revision:src.board.revision,
          sourceHash:src.sha256,hash,binding:ctx.binding,rulesVersion:MENTOR_RULES_VERSION,
          canRepour,
          copyHash:membersDigest(files),native:null,checks:[]}
        fs.mkdirSync(root,{recursive:true})
        const stage=fs.mkdtempSync(path.join(root,'.writing-'))
        try{
          const dir=path.join(stage,'board')
          materialize(dir,files)
          if(copyDigest(dir)!==record.copyHash||sha256(fs.readFileSync(src.file))!==src.sha256)
            throw Error('副本回读失败，已取消保存')
          store(stage,record)
          fs.renameSync(stage,path.join(root,revisionId))
        }finally{safeCleanup(stage)}
        return summary(root,record)
      }
      const record=checked(root,load(root,body.revisionId),ctx)
      if(op==='report'){
        return {...record,checks:record.checks,manufacturing:'not_run',hardware:'not_run',
          notice:'局部检查与原生 DRC 分开记录。制造、装配和实物功能仍需核实。'}
      }
      if(record.status==='stale'||record.status==='undone')throw Error(record.status==='stale'?stale:'已撤销的副本不能重复使用')
      const {dir,file}=paths(root,record)
      if(op==='undo'){
        await confirmSource()
        if(checked(root,record,ctx).status==='stale')throw Error(stale)
        atomicWrite(file,src.text)
        if(sha256(fs.readFileSync(file))!==src.sha256)throw Error('撤销后校验失败')
        Object.assign(record,{status:'undone',message:'已撤销副本改动，原工程未变',native:null,
          hash:src.sha256,copyHash:membersDigest(ctx.files),undoneAt:now()})
      }else if(op==='verify'){
        const repour=body.repour===true
        if(repour&&(!record.canRepour||record.format!=='jlceda'||record.status==='passed'))
          throw Error('此副本不支持自动重铺铜')
        const projectRoot=fs.mkdtempSync(path.join(dir,'.checking-'))
        const original=fs.readFileSync(file)
        let result,refill,candidateHash=record.hash,candidateDigest=record.copyHash
        try{
          const files=new Map(ctx.files)
          files.set(ctx.target,original)
          if(membersDigest(files)!==record.copyHash)throw Error(stale)
          if(repour){
            const scratch=fs.mkdtempSync(path.join(dir,'.pour-'))
            try{
              materialize(scratch,files)
              const {rebuildMentorFills}=await import('../core/eda/mentor-native.js')
              const rebuilt=await rebuildMentorFills({projectRoot:scratch,file:path.join(scratch,ctx.target),signal,withEdaLock})
              if(rebuilt.status)result=rebuilt
              else{
                refill=rebuilt
                files.set(ctx.target,Buffer.from(refill.text))
                candidateHash=sha256(refill.text)
                candidateDigest=membersDigest(files)
              }
            }finally{safeCleanup(scratch)}
          }
          if(!result){
            materialize(projectRoot,files)
            const check=verify??(await import('../core/eda/mentor-native.js')).verifyMentorNative
            result=nativeResult(await check({file:path.join(projectRoot,ctx.target),projectRoot,signal,withEdaLock}),candidateHash)
            if(copyDigest(projectRoot)!==candidateDigest)result={status:'failed',message:'原生检查改变了输入文件，结果无效'}
          }
        }catch(e){
          result={status:'failed',message:redact(errorMessage(e))}
        }finally{safeCleanup(projectRoot)}
        await confirmSource()
        if(checked(root,record,ctx).status==='stale')throw Error(stale)
        const native={...result,checkedAt:now(),hash:candidateHash,copyHash:candidateDigest}
        if(refill){
          native.repour={count:refill.count,previousHash:record.hash,saved:result.status==='passed'}
          if(result.status==='passed'){
            const entries=record.changes.concat({label:'重铺铜',before:'原有填充',after:refill.count+' 个铜区已重新计算'})
            const updated={...record,hash:candidateHash,copyHash:candidateDigest,changes:entries,
              native,status:result.status,message:result.message,checks:record.checks.concat(native)}
            try{
              atomicWrite(file,refill.text)
              if(checked(root,updated,ctx).status==='stale')throw Error('保存后副本校验失败')
              store(dir,updated)
            }catch(e){
              if(sha256(fs.readFileSync(file))===candidateHash)atomicWrite(file,original)
              throw e
            }
            return summary(root,updated)
          }
          native.message+='。未保存重铺结果，副本保持原样'
        }
        record.checks.push(native)
        Object.assign(record,{native,status:result.status,message:native.message})
      }else throw Error('未知导师操作')
      store(dir,record)
      return summary(root,record)
    }finally{revising.delete(workspace)}
  }
  return run
}
