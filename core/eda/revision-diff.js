import fs from 'node:fs'
import path from 'node:path'
import {workspaceFile,redact} from '../runtime/project-store.js'
import {sha256} from './modular-edit.js'

const round=n=>Math.round(Number(n??0)*1000)/1000||0
const position=c=>({x:round(c.x),y:round(c.y),angle:round(c.angle)})
function trackKey(t){
  const ends=[[round(t.x1),round(t.y1)],[round(t.x2),round(t.y2)]].sort(([x,y],[u,v])=>x-u||y-v)
  return JSON.stringify([t.net,t.layer,ends])
}
const viaKey=v=>JSON.stringify([v.net,v.layer,round(v.x),round(v.y),round(v.w??v.diam??v.diameter),round(v.drill??v.hole)])

// Match identical members first so reordering coincident tracks never reports a width change.
function compare(before,after,key){
  const groups=Map.groupBy(before,key),added=[],changed=[]
  for(const [id,items] of Map.groupBy(after,key)){
    const prev=groups.get(id)??[],pending=[]
    for(const item of items){
      const i=prev.findIndex(p=>key===viaKey||Math.abs(p.width-item.width)<=1e-3+1e-12)
      if(i<0)pending.push(item)
      else prev.splice(i,1)
    }
    for(const to of pending){
      if(!prev.length){added.push(to);continue}
      const from=prev.reduce((a,b)=>Math.abs(a.width-to.width)<=Math.abs(b.width-to.width)?a:b)
      prev.splice(prev.indexOf(from),1)
      changed.push({from,to})
    }
  }
  return {added,removed:[...groups.values()].flat(),changed}
}
export function diffBoards(beforeBoard,afterBoard){
  const byRef=b=>new Map((b.components??[]).map(c=>[c.ref,c]))
  const before=byRef(beforeBoard),after=byRef(afterBoard),movedComponents=[],addedComponents=[]
  for(const [ref,c] of after){
    if(!before.has(ref)){addedComponents.push(c);continue}
    const from=position(before.get(ref)),to=position(c)
    const dxMm=round(to.x-from.x),dyMm=round(to.y-from.y),dAngle=round(to.angle-from.angle)
    if(dxMm||dyMm||dAngle)movedComponents.push({ref,from,to,dxMm,dyMm,dAngle})
  }
  const removedComponents=[...before.values()].filter(c=>!after.has(c.ref))
  const tracks=compare(beforeBoard.tracks??[],afterBoard.tracks??[],trackKey)
  const vias=compare(beforeBoard.vias??[],afterBoard.vias??[],viaKey)
  const changes={addedComponents,removedComponents,addedTracks:tracks.added,removedTracks:tracks.removed,
    changedTracks:tracks.changed,addedVias:vias.added,removedVias:vias.removed}
  const summary={movedCount:movedComponents.length}
  for(const [key,items] of Object.entries(changes))summary[key]=items.length
  return {movedComponents,...changes,summary}
}

const validId=/^rev-\d{3,}$/
export function listProjectRevisions(workspace){
  const local=(...parts)=>workspaceFile(workspace,...parts)
  const read=(...parts)=>{
    const f=local(...parts)
    return fs.existsSync(f)?fs.readFileSync(f,'utf8'):null
  }
  const result=[]
  function add(id,file,meta={},task={}){
    const stat=fs.statSync(file)
    if(stat.size>64*1024*1024)throw Error('修订文件超过 64 MiB')
    const revision=Number(id.slice(4)),hash=sha256(fs.readFileSync(file))
    const artifact=task.result?.artifact
    if([meta.sha256,artifact?.sha256].some(expected=>expected!=null&&expected!==hash))
      throw Error(id+' 修订文件 SHA-256 校验失败')
    const note=revision?null:read('agent','report.md')||read('agent','plan.md')
    const summary=meta.summary||task.result?.summary||note?.split(/\r?\n/)[0].replace(/^#+\s*/,'')||(revision?'板图修订 '+id:'原始板图')
    result.push({id,revision,file,name:path.basename(file),sha256:hash,
      timestamp:meta.timestamp??new Date(task.ended??stat.mtimeMs).toISOString(),
      source:meta.source||(revision?'task':'baseline'),summary:redact(String(summary).slice(0,500)),
      fromRevision:meta.fromRevision??null})
  }
  const boardNames=['module.kicad_pcb','pcb/PCB1.epcb2']
  const findBoard=(dir,names)=>names.map(n=>local(dir,n)).find(f=>fs.statSync(f,{throwIfNoEntry:false})?.isFile())
  const base=findBoard('board',['source.kicad_pcb','source.epcb2',...boardNames])
  if(base)add('rev-000',base)
  const root=local('revisions')
  if(!fs.existsSync(root))return result
  for(const id of fs.readdirSync(root)){
    if(!validId.test(id)||!Number.isSafeInteger(+id.slice(4))||!+id.slice(4))continue
    const dir=local(root,id)
    if(!fs.statSync(dir).isDirectory())continue
    const names=fs.readdirSync(dir).filter(n=>/\.(epcb2|kicad_pcb)$/i.test(n)&&!/^check\.kicad_pcb$/i.test(n))
    const file=findBoard(dir,[...names,...boardNames.map(n=>'board/'+n)])
    const metadata=read(dir,'revision.json')
    if(!file){
      if(metadata!==null)throw Error(id+' 修订文件缺失')
      continue
    }
    const task=JSON.parse(read(dir,'project.circuilab.json')??'{}')
    if(task.status&&task.status!=='completed'||!task.status&&!metadata&&read(dir,'pending'))continue
    add(id,file,JSON.parse(metadata??'{}'),task)
  }
  return result.sort((a,b)=>a.revision-b.revision)
}
export function resolveRevisionFile(workspace,revisionId){
  if(typeof revisionId!=='string'||!validId.test(revisionId))throw Error('修订编号无效')
  const entry=listProjectRevisions(workspace).find(r=>r.id===revisionId)
  if(!entry)throw Error('未找到指定修订')
  const {id,revision,file,name,sha256}=entry
  return {id,revision,file:workspaceFile(workspace,file),name,sha256}
}
