import fs from 'node:fs'
import path from 'node:path'
import {execFile} from 'node:child_process'
import {promisify} from 'node:util'
import {sexpr} from './board-loader.js'
import {safeCleanup} from '../runtime/project-store.js'

export function kicadStatus(){
  const base='C:/Program Files/KiCad'
  const bin=process.platform==='win32'?'kicad-cli.exe':'kicad-cli'
  const dirs=(process.env.PATH||'').split(path.delimiter).filter(path.isAbsolute)
  if(fs.existsSync(base))dirs.push(...fs.readdirSync(base).sort((a,b)=>b.localeCompare(a,undefined,{numeric:true})).map(v=>path.join(base,v,'bin')))
  dirs.push('/Applications/KiCad/KiCad.app/Contents/MacOS','/usr/bin')
  const exe=[process.env.KICAD_CLI_PATH,...dirs.map(d=>path.join(d,bin))].find(f=>f&&fs.statSync(f,{throwIfNoEntry:false})?.isFile())
  return {available:!!exe,exe}
}
export async function runKicadDrc(pcbFile,{signal,dataDir=path.dirname(pcbFile)}={}){
  const {exe}=kicadStatus()
  if(!exe)return {available:false,passed:false,message:'未检测到 kicad-cli'}
  const dir=fs.mkdtempSync(path.resolve(dataDir,'drc-')),report=path.join(dir,'report.json')
  try{
    await promisify(execFile)(exe,['pcb','drc','--format','json','-o',report,path.resolve(pcbFile)],
      {signal,windowsHide:true,timeout:120000,env:{...process.env,KICAD_CONFIG_HOME:dir}})
    const r=JSON.parse(fs.readFileSync(report,'utf8'))
    const issues=[...r.violations,...(r.schematic_parity||[])],rats=r.unconnected_items
    return {available:true,passed:issues.length+rats.length===0,drcCount:issues.length,ratlineCount:rats.length,
      groups:Object.entries(Object.groupBy(issues,v=>v.type)).map(([name,g])=>({name,count:g.length})),
      sampleViolations:[...issues,...rats].slice(0,12).map(v=>({...v,...v.items?.[0]?.pos}))}
  }finally{safeCleanup(dir)}
}
export function parseKicadFootprint(source){
  const text=source.trimStart().startsWith('(')?source:fs.readFileSync(source,'utf8')
  const root=sexpr(text,'footprint')
  const values=(o,k)=>o.find(i=>Array.isArray(i)&&i[0]===k)?.slice(1)||[]
  const pads=root.filter(o=>o[0]==='pad').map(o=>{
    const [x,y,angle=0]=values(o,'at').map(Number),[w,h]=values(o,'size').map(Number)
    if(!Number.isFinite(x+y+w+h)||w<=0||h<=0)throw Error('KiCad 焊盘尺寸异常')
    return {num:o[1],shape:o[3],x,y,w,h,angle:-angle,drill:+values(o,'drill')[0]||0,plated:o[2]==='thru_hole',layers:values(o,'layers')}
  })
  const outlines=root.filter(o=>/^fp_(line|rect|arc|circle|poly)$/.test(o[0])).map(o=>({
    type:o[0],layer:values(o,'layer')[0],points:[...['start','center','mid','end'].map(k=>values(o,k)),
      ...values(o,'pts').map(v=>v.slice(1))].filter(a=>a.length).map(a=>a.map(Number))}))
  return {name:root[1],pads,previewPads:pads,outlines}
}
