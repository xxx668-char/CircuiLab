import {createHash} from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import {atomicWrite} from '../runtime/project-store.js'
import {analyzeBoardScope,scoped} from './erc-drc.js'
import {parseBoardText} from './board-loader.js'
import {clearance} from '../../web/js/geometry.js'
export const sha256=content=>createHash('sha256').update(content).digest('hex')
export async function applyScopedPatch(input,action,opts={}){
  const isFile=!input.includes('\n')&&fs.existsSync(input)
  const text=isFile?fs.readFileSync(input,'utf8'):input
  const name=opts.name||(isFile?path.basename(input):text.trimStart().startsWith('(')?'board.kicad_pcb':'board.epcb2')
  const before=sha256(text)
  if(opts.expectedHash&&before!==opts.expectedHash)throw Error('源文件校验失败')
  const board=parseBoardText(text,name)
  let width=Number(action.widthMm)
  const scope=opts.scope||{}
  if(!action.net)throw Error('必须指定目标网络')
  const selected=board.tracks.filter(scoped(board,scope)).filter(t=>t.net===action.net&&!t.locked)
  if(!selected.length)throw Error('范围内没有可编辑的目标走线')
  // Preserve centre lines and connectivity. For a clearance request, only
  // reduce copper if the minimum allowed width still satisfies the target.
  if(action.clearanceMm!=null){
    const goal=Number(action.clearanceMm)
    if(!(goal>0&&goal<=10))throw Error('间距目标无效')
    const obstacles=[...board.tracks,...board.pads].filter(o=>o.net!==action.net)
    width=Infinity
    for(const t of selected){
      width=Math.min(width,t.width)
      for(const other of obstacles)if(other.layer===t.layer||other.layer==='ALL'){
        width=Math.min(width,t.width+2*(clearance(t,other)-goal))
      }
    }
    width=Math.floor((width+1e-9)*1e6)/1e6
    if(width<(opts.minWidthMm??.12))throw Error('无法在最小线宽约束内达到目标间距')
  }
  if(!(width>0&&width<=10))throw Error('必须指定有效线宽或目标间距')
  const ids=new Set(selected.map(t=>t.index))
  let i=0
  const updated=/\.kicad_pcb$/i.test(name)?
    text.replace(/\(segment\s+(?:[^()]|\([^()]*\))*\)/g,s=>ids.has(i++)?s.replace(/\(width\s+[^)]+\)/,'(width '+width+')'):s):
    text.split(/(\|\s*(?=\{\s*"type"\s*:)|\r?\n)/).map((s,j)=>j%2===0&&ids.has(j/2)?s.replace(/("width"\s*:\s*)[-+.\deE]+/,(_,k)=>k+(width/.0254).toFixed(7)):s).join('')
  const after=sha256(updated)
  const check=parseBoardText(updated,name)
  if(before===after||check.tracks.length!==board.tracks.length||check.tracks.some((t,i)=>Math.abs(t.width-(ids.has(t.index)?width:board.tracks[i].width))>1e-7))throw Error('修改范围校验失败')
  const pre=analyzeBoardScope(board,scope),post=analyzeBoardScope(check,scope)
  if(Object.entries(post.counts).some(([k,n])=>n>(pre.counts[k]||0))||post.minClearance!==null&&post.minClearance<Math.min(.15,pre.minClearance??.15)-1e-7||
    opts.postCheck&&!(await opts.postCheck(check,post)))throw Error('复核失败，已回滚')
  const file=opts.outputFile|| (opts.workspace&&path.join(opts.workspace,path.basename(name)))
  if(file){
    if(isFile&&path.resolve(file).toLowerCase()===path.resolve(input).toLowerCase())throw Error('不能覆盖源文件')
    const original=fs.existsSync(file)?fs.readFileSync(file):null
    if(isFile&&sha256(fs.readFileSync(input))!==before)throw Error('源文件发生变动')
    atomicWrite(file,updated)
    if(sha256(fs.readFileSync(file))!==after){
      if(original)atomicWrite(file,original)
      else fs.unlinkSync(file)
      throw Error('写入校验失败，已回滚')
    }
  }
  return {before,after,file,text:updated,changed:selected.length}
}
