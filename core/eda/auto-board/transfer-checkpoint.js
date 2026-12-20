import fs from 'node:fs'
import {atomicWrite,workspaceFile,redact} from '../../runtime/project-store.js'
import {DESIGN_ATTEMPTS} from '../../agent/task-summary.js'
import {digest,manifest,member,sheet} from './native.js'
import {sealRoutingCheckpoint,readRoutingCheckpoint} from './routing-checkpoint.js'

const stage='jlc_schematic_transferred'
const schema='circuilab.layout-checkpoint.v1'
const projectFiles=[manifest,member,sheet,'sch/Schematic1/Schematic1.ecfg','panel/Panel1.epan2']
const nativeIds=['board','sch','page','pcb']
const records=['prepared.json','schematic-preview.svg']
const files=[...projectFiles.map(name=>'board/'+name),...records]
const checkpointDir=(workspace,revisionDir)=>workspaceFile(workspace,revisionDir,'agent','layout-checkpoint')
const sha=/^[a-f0-9]{64}$/

function readFile(root,...rest){
  const file=workspaceFile(root,...rest)
  const stat=fs.statSync(file)
  if(!stat.isFile()||stat.size>64*1024*1024)throw Error('检查点文件格式或大小无效')
  return fs.readFileSync(file)
}

function checkedIdentity(doc,expected){
  return doc.taskId===expected.taskId&&doc.projectId===expected.projectId&&doc.revision===expected.revision
}

export function sealLayoutCheckpoint({workspace,revisionDir,identity,dir,ids,prepared,schHash,svg}){
  const folder=checkpointDir(workspace,revisionDir)
  // Only these native members and the already reviewed specification are needed.
  // The seal is written last, and the scheduler separately records its hash.
  const boardFiles=projectFiles.map(name=>readFile(workspace,dir,name))
  if(digest(boardFiles[projectFiles.indexOf(sheet)])!==schHash)throw Error('原理图 SHA-256 校验失败')
  const {design,catalog,catalogPreview,plan}=prepared
  const buffers=[...boardFiles,Buffer.from(JSON.stringify(redact({design,catalog,catalogPreview,plan,backend:'JLCEDA'}))),
    Buffer.from(svg)]
  const hashes=Object.fromEntries(files.map((name,index)=>[name,digest(buffers[index])]))
  for(const [index,name] of files.entries())atomicWrite(workspaceFile(workspace,folder,name),buffers[index])
  const payload=JSON.stringify({schema,stage,...identity,ids:Object.fromEntries(nativeIds.map(key=>[key,ids[key]])),schHash,
    repairBudget:{used:0,limit:DESIGN_ATTEMPTS},hashes})
  atomicWrite(workspaceFile(workspace,folder,'seal.json'),payload)
  return digest(payload)
}

export function readLayoutCheckpoint({workspace,revisionDir,identity,sealHash}){
  const folder=checkpointDir(workspace,revisionDir)
  const seal=readFile(workspace,folder,'seal.json')
  if(!sha.test(sealHash)||digest(seal)!==sealHash)throw Error('检查点清单 SHA-256 校验失败')
  const doc=JSON.parse(seal)
  if(doc.schema!==schema||doc.stage!==stage||!checkedIdentity(doc,identity)||
    doc.repairBudget?.used!==0||doc.repairBudget.limit!==DESIGN_ATTEMPTS||
    !nativeIds.every(key=>/^[a-f0-9]{16}$/.test(doc.ids?.[key]))||
    Object.keys(doc.hashes??{}).length!==files.length||doc.schHash!==doc.hashes['board/'+sheet])
    throw Error('检查点版本、阶段或修订不匹配')
  const verified=new Map(files.map(name=>{
    const bytes=readFile(workspace,folder,name)
    if(!sha.test(doc.hashes[name])||digest(bytes)!==doc.hashes[name])throw Error('检查点文件 SHA-256 校验失败')
    return [name,bytes]
  }))
  for(const name of [sheet,member]){
    if(digest(readFile(workspace,revisionDir,'board',name))!==doc.hashes['board/'+name])
      throw Error('原修订与转板检查点的 SHA-256 不符')
  }
  const prepared=JSON.parse(verified.get('prepared.json'))
  if(prepared.backend!=='JLCEDA'||![2,4].includes(prepared.design?.layers)||
    !prepared.design.parts?.length||!Array.isArray(prepared.catalog)||!Array.isArray(prepared.catalogPreview)||!prepared.plan)
    throw Error('检查点设计资料不完整')
  const boardFiles=new Map(projectFiles.map(name=>[name,verified.get('board/'+name)]))
  return {prepared,boardFiles,ids:doc.ids,schHash:doc.schHash,revision:doc.revision,svg:verified.get('schematic-preview.svg').toString('utf8')}
}

export function restoreLayoutBoard(workspace,dir,transfer){
  for(const name of projectFiles){
    const target=workspaceFile(workspace,dir,name)
    if(fs.existsSync(target))throw Error('续跑目标目录已有工程文件')
  }
  for(const name of projectFiles)atomicWrite(workspaceFile(workspace,dir,name),transfer.boardFiles.get(name))
}

// Used only for a guided handoff into a newly allocated revision. Source files
// remain unchanged. Bind both checkpoints to the child before the job is queued.
export function stageGuidedHandoff(target,transfer,checkpoint){
  const dir=workspaceFile(target.workspace,target.revisionDir,'board')
  restoreLayoutBoard(target.workspace,dir,transfer)
  const layoutSeal=sealLayoutCheckpoint({...target,...transfer,dir})
  const {sealHash:routingSeal}=sealRoutingCheckpoint({...checkpoint,...target})
  readLayoutCheckpoint({...target,sealHash:layoutSeal})
  readRoutingCheckpoint({...target,sealHash:routingSeal})
  return {layoutSeal,routingSeal,guided:true}
}
