import fs from 'node:fs'
import path from 'node:path'
import JSZip from 'jszip'
import {records} from '../core/eda/board-loader.js'
import {sha256} from '../core/eda/modular-edit.js'
import {atomicWrite,workspaceFile} from '../core/runtime/project-store.js'

// Only inputs that belong to this PCB travel to its disposable native check.
// Never clone the parent of an arbitrary standalone file.
const limit=64*1024*1024
const footprint=/\.efoo(?:t|tprint)?2$/i
const member=/\.(?:eprj3|epcb2|esch2|ecfg|efoo(?:t|tprint)?2|esym2|edevice2|epan(?:el)?2|kicad_pro|kicad_dru|kicad_pcb)$/i
export const pcbPath=format=>format==='kicad'?'source.kicad_pcb':'pcb/PCB1.epcb2'
const inputError='源板或工程资料已变化，请重新打开工程'
function read(file){
  const s=fs.lstatSync(file)
  if(!s.isFile()||s.size>limit||path.relative(file,fs.realpathSync.native(file)))throw Error('工程文件无效或包含链接')
  return fs.readFileSync(file)
}
function collect(root){
  const files=new Map()
  let bytes=0
  function walk(dir,depth){
    if(depth>12||path.relative(dir,fs.realpathSync.native(dir)))throw Error('工程目录异常')
    for(const e of fs.readdirSync(dir,{withFileTypes:true})){
      if(e.isSymbolicLink())throw Error('工程不能包含目录或文件链接')
      const file=path.join(dir,e.name)
      if(e.isDirectory())walk(file,depth+1)
      else if(member.test(e.name)){
        const key=path.relative(root,file).split(path.sep).join('/')
        const data=read(file)
        if((bytes+=data.length)>limit||files.size>=2000)throw Error('工程过大，无法安全预览')
        files.set(key,data)
      }
    }
  }
  walk(root,0)
  return files
}
export function membersDigest(files){
  return sha256(JSON.stringify([...files.keys()].sort().map(k=>[k,sha256(files.get(k))])))
}
export function copyDigest(root){return membersDigest(collect(root))}
export function materialize(root,files){
  for(const [key,bytes] of files)atomicWrite(workspaceFile(root,key),bytes)
}
export async function mentorContext(prior,src,rulesVersion){
  const format=/\.kicad_pcb$/i.test(src.name)?'kicad':'jlceda'
  if(!/\.(epcb2|kicad_pcb)$/i.test(src.name))throw Error('工程导师仅支持 KiCad 或嘉立创板图')
  const target=pcbPath(format)
  let files=new Map(),archiveHash
  // An imported original is read-only. Managed revisions use their own project proof.
  const original=src.board.revision===0&&prior.row.path
  if(format==='kicad'){
    const file=original&&/\.kicad_pcb$/i.test(original)?original:src.file
    if(sha256(read(file))!==src.sha256)throw Error(inputError)
    for(const ext of ['.kicad_pro','.kicad_dru']){
      const sidecar=file.slice(0,-path.extname(file).length)+ext
      if(fs.existsSync(sidecar))files.set('source'+ext,read(sidecar))
    }
  }else{
    let root
    if(src.board.proof?.project)root=workspaceFile(prior.workspace,src.board.proof.project)
    else if(original&&/\.eprj3$/i.test(original)){
      root=fs.lstatSync(original).isDirectory()?original:path.dirname(original)
      if(!fs.existsSync(path.join(root,'Circuit.eprj3')))root=null
    }else if(original&&/\.epcb2$/i.test(original)){
      if(sha256(read(original))!==src.sha256)throw Error(inputError)
      const dir=path.dirname(path.dirname(original))
      if(!path.relative(original,path.join(dir,target))&&fs.existsSync(path.join(dir,'Circuit.eprj3')))root=dir
    }else if(original&&/\.(zip|epro2)$/i.test(original)){
      // Archive members never supply output paths. Embedded libraries are for local geometry only.
      const bytes=read(original)
      archiveHash=sha256(bytes)
      const zip=await JSZip.loadAsync(bytes)
      let total=0,matched=false
      for(const entry of Object.values(zip.files)){
        if(entry.dir||!footprint.test(entry.name)&&!/\.epcb2$/i.test(entry.name))continue
        if((total+=entry._data.uncompressedSize)>limit||files.size>=2000)throw Error('压缩工程过大')
        const data=await entry.async('nodebuffer')
        if(footprint.test(entry.name))files.set('library/'+files.size+'.efoo2',data)
        else if(sha256(data)===src.sha256)matched=true
      }
      if(!matched)throw Error(inputError)
    }
    if(root){
      files=collect(root)
      if(!files.has(target)||sha256(files.get(target))!==src.sha256)throw Error(inputError)
    }
  }
  files.set(target,Buffer.from(src.text))
  const library=new Map()
  for(const [key,data] of files)if(footprint.test(key)){
    const rows=records(data.toString('utf8'))
    library.set(rows.find(r=>r.type==='DOCHEAD')?.data.uuid||path.parse(key).name,rows)
  }
  const binding=sha256(JSON.stringify([format,src.board.revision,src.sha256,rulesVersion,membersDigest(files),archiveHash]))
  const pro=files.get('source.kicad_pro')
  const rules=pro?JSON.parse(pro.toString('utf8').replace(/^\uFEFF/,''))?.board?.design_settings?.rules:undefined
  return {format,target,files,binding,library,rules}
}
