import path from 'node:path'
import {loadSource} from '../core/eda/board-loader.js'
import {safeName,redact} from '../core/runtime/project-store.js'
import {sha256} from '../core/eda/modular-edit.js'
import {extractPdfSummary,parseBomAttachment,inspectImageAttachment} from '../core/ecosystem/datasheet-parser.js'

const limit=20*1024*1024
const allowed=/^\.(eprj3|epcb2|kicad_pcb|pcbdoc|prjpcb|schdoc|epro2|zip|stl|step|csv|tsv|net|md|txt|json|pdf|png|jpg|jpeg)$/i
export function metrics(board){
  return {name:board.name,width:board.width,height:board.height,layers:board.layers.length,
    components:board.components.length,nets:board.nets.length,tracks:board.tracks.length}
}

export async function attachments(files=[],keys=[]){
  if(!Array.isArray(files)||files.length>8)throw Error('最多上传 8 个附件')
  const names=new Set(),out=[]
  for(const file of files){
    if(typeof file?.name!=='string'||file.name.length>255)throw Error('附件名无效')
    const ext=path.win32.extname(file.name).toLowerCase()
    if(!allowed.test(ext))throw Error('不支持的附件格式')
    const stem=safeName(redact(file.name.slice(0,-ext.length),keys))
    let name=stem+ext
    for(let i=2;names.has(name.toLowerCase());i++)name=stem+'-'+i+ext
    names.add(name.toLowerCase())
    const encoded=file.base64
    if(typeof encoded!=='string'||encoded.length>4*Math.ceil(limit/3)||encoded.length%4||/[^A-Za-z0-9+/=]/.test(encoded))
      throw Error('附件编码无效或超过 20 MiB')
    const bytes=Buffer.from(encoded,'base64')
    if(bytes.length>limit||bytes.toString('base64')!==encoded)throw Error('附件编码无效或超过 20 MiB')
    const info={name,size:bytes.length,sha256:sha256(bytes)}
    const visionInputs=[]
    if(ext==='.pdf')Object.assign(info,extractPdfSummary(bytes))
    else if(/^\.(png|jpe?g)$/.test(ext)){
      const {base64,...image}=inspectImageAttachment(bytes,ext)
      Object.assign(info,image)
      if(base64)visionInputs.push({mime:image.mime,base64})
      else info.warning='图片格式无效或超过 4 MiB，仅保留附件'
    }else if(/^\.(csv|tsv|json)$/.test(ext)){
      const {count,summaryText}=parseBomAttachment(bytes.toString('utf8'),ext)
      info.bomCount=count
      info.excerpt=summaryText||bytes.subarray(0,8192).toString('utf8').slice(0,1500)
    }else if(/^\.(md|txt|net)$/.test(ext)){
      info.excerpt=bytes.subarray(0,8192).toString('utf8').replace(/[\0-\x08\x0b-\x1f]/g,' ').slice(0,1500)
    }else if(/^\.(epcb2|kicad_pcb|zip|epro2)$/.test(ext)){
      try{info.board=metrics((await loadSource(name,{buffer:bytes})).board)}
      catch{info.warning='未能解析 PCB，仅保留附件'}
    }
    out.push({bytes,info:redact(info,keys),visionInputs})
  }
  return out
}
