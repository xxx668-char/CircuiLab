import fs from 'node:fs'
import path from 'node:path'
import {randomUUID} from 'node:crypto'
import {atomicWrite,workspaceFile,safeCleanup,errorMessage,redact} from '../runtime/project-store.js'
import {analyzeBoardScope} from './erc-drc.js'
import {sha256} from './modular-edit.js'
import {edaStatus,exportJlcManufactureFiles} from './jlc-bridge.js'
import {box,clearance,edges} from '../../web/js/geometry.js'

// Offline shortlist, in 0402 / 0603 / 0805 order. A suggestion never changes a BOM assignment.
const sizes=['0402','0603','0805']
export const passives={
  '1k':['C11702','C21190','C17513'],'4.7k':['C25900','C23162','C17673'],
  '5.1k':['C25905','C23186','C27834'],'10k':['C25744','C25804','C17414'],
  '100k':['C25741','C25803','C149504'],'100nf':['C1525','C14663','C49678'],
  '10uf':['C15525','C19702','C15850'],'22pf':['C1555','C1653','C1804'],
  '1uf':['C52923','C15849','C28323']
}
export const devices=new Map([
  ['AMS1117-3.3','C6186'],['STM32F103C8T6','C8734'],['TYPE-C-16P','C165948'],
  ['CH340C','C84681'],['1N5819','C110032'],['SS34','C8678'],['LED0603','C2286 / C965799']
])
export const basicParts=new Set([...Object.values(passives).flat(),'C269716','C6186','C2286'])
function suggest(ref,part,value,footprint){
  if(basicParts.has(part))return ''
  const clean=value.toLowerCase().replace(/[\sΩω]/g,'').replace(/[µμ]/g,'u').replace(/^0\.1uf$/,'100nf')
  const parts=Object.hasOwn(passives,clean)?passives[clean]:null
  if(parts&&(/^(R|C)\d/i.test(ref))){
    const i=sizes.findIndex(s=>footprint.includes(s))
    const choices=(i<0?[1,2]:[i]).map(j=>sizes[j]+' '+parts[j])
    return '基础库候选 '+choices.join(' 或 ')+'，请核对封装、精度及额定值'
  }
  const device=devices.get(clean.toUpperCase())||(/led/i.test(value)&&footprint.includes('0603')?devices.get('LED0603'):null)
  if(part==='C8734'||device==='C8734')return 'C8734 为常用扩展库器件，请核对型号和库存'
  if(device)return '候选料号 '+device+'，请核对封装及引脚'
  if(/^[RC]\d/i.test(ref))return '按阻容值及额定值查询 0603 / 0805 基础库，替换前核对封装'
  return part?'扩展库料号，请核对型号和库存':'请补充 LCSC 料号'
}
function analyzeBom(components,bom){
  const byRef=new Map(),groups=new Map()
  for(const row of bom)for(const ref of String(row.ref??'').split(/[,，\s]+/))byRef.set(ref,row)
  const counts={basicCount:0,extendedCount:0,unassignedCount:0}
  for(const c of components){
    const row=byRef.get(c.ref)||{}
    const part=[row.part,c.part].map(v=>String(v||'').trim().toUpperCase()).find(v=>/^C\d+$/.test(v))||''
    const value=String(row.value||c.value||row.name||''),footprint=String(row.footprint||c.footprint||'')
    const tier=!part?'unassigned':basicParts.has(part)?'basic':'extended'
    const key=JSON.stringify([part,value,footprint])
    if(!groups.has(key))groups.set(key,{designators:[],qty:0,part,value,footprint,tier,suggestion:suggest(c.ref,part,value,footprint)})
    const item=groups.get(key)
    item.designators.push(c.ref)
    item.qty++
    counts[tier+'Count']++
  }
  return {items:[...groups.values()],...counts}
}

const diameter=v=>v.diam??v.diameter??v.w
const drill=v=>v.drill??v.hole
const minimum=(items,metric)=>items.length?items.reduce((min,item)=>Math.min(min,metric(item)),Infinity):null
const asTrace=p=>({x1:p.x,y1:p.y,x2:p.x,y2:p.y,width:p.w})
function padGap(a,b){
  if(a.round&&a.w===a.h)return clearance(asTrace(a),b)
  if(b.round&&b.w===b.h)return clearance(asTrace(b),a)
  // Trace each rotated pad edge against the other pad, including full containment.
  if(clearance({...asTrace(b),width:0},a)===0)return 0
  const angle=(a.angle||0)*Math.PI/180,c=Math.cos(angle),s=Math.sin(angle)
  const point=(x,y)=>[a.x+x*c-y*s,a.y+x*s+y*c]
  return minimum(edges({x1:-a.w/2,y1:-a.h/2,x2:a.w/2,y2:a.h/2}),t=>{
    const [x1,y1]=point(t.x1,t.y1),[x2,y2]=point(t.x2,t.y2)
    return clearance({x1,y1,x2,y2,width:0},b)
  })
}
function padClearance(pads,min){
  const sorted=pads.map(p=>({p,...box(p)})).sort((a,b)=>a.x1-b.x1)
  for(let i=0;i<sorted.length;i++){
    const a=sorted[i]
    for(let j=i+1;j<sorted.length;j++){
      const b=sorted[j],limit=Math.max(0,min??Infinity)
      if(b.x1>a.x2+limit)break
      if(b.y1>a.y2+limit||a.y1>b.y2+limit||a.p.net&&a.p.net===b.p.net)continue
      if(a.p.layer!==b.p.layer&&a.p.layer!=='ALL'&&b.p.layer!=='ALL')continue
      min=Math.min(min??Infinity,padGap(a.p,b.p))
    }
  }
  return min
}
function edgeClearance(board,vias){
  if(board.estimatedBounds)return null
  const lines=[]
  for(const chain of board.outline??[]){
    for(let i=1;i<chain.length;i++){
      const [x1,y1]=chain[i-1],[x2,y2]=chain[i]
      lines.push({x1,y1,x2,y2,width:0})
    }
  }
  if(!lines.length)for(const e of edges({x1:0,y1:0,x2:board.width,y2:board.height}))lines.push({...e,width:0})
  return minimum([...board.tracks,...board.pads,...vias],p=>{
    const x=p.x??p.x1,y=p.y??p.y1
    let inside=false,gap=Infinity
    for(const line of lines){
      const {x1,y1,x2,y2}=line
      if((y1>y)!==(y2>y)&&x<x1+(x2-x1)*(y-y1)/(y2-y1))inside=!inside
      gap=Math.min(gap,clearance(line,p))
    }
    return inside?gap:-Math.abs(gap)
  })
}

export function runDfmCheck(input,{bom=[]}={}){
  const board={components:[],pads:[],tracks:[],vias:[],nets:[],layers:[],...input}
  const report=analyzeBoardScope(board,{})
  const {width,height,layers}=board
  const copperCount=layers.length>=4||board.pours?.some?.(p=>/^INNER_/i.test(p.layer))||layers.some(l=>/^INNER_/i.test(l))
    ?Math.max(4,layers.length):layers.length
  const vias=board.vias.map(v=>({...v,w:diameter(v),h:diameter(v),round:true,layer:'ALL'}))
  const minWidth=minimum(board.tracks,t=>t.width)
  const minClearance=padClearance(board.pads,report.minClearance)
  const minDrill=minimum(vias,drill),minRing=minimum(vias,v=>(v.w-drill(v))/2)
  const edge=edgeClearance(board,vias),collisions=report.counts['器件边界重叠']||0
  const checks=[]
  const add=(id,label,status,value,detail)=>checks.push({id,label,status,value,detail})
  function metric(id,label,n,pass,limit){
    const status=n===null?'pass':n>=pass-1e-9?'pass':n>=limit-1e-9?'warn':'fail'
    add(id,label,status,n,n===null?'无适用图元':Number(n.toFixed(5))+' mm，建议 ≥ '+pass+' mm，最低 '+limit+' mm')
  }
  const small=width<=100&&height<=100
  add('dimensions','板框尺寸',board.estimatedBounds?'warn':!(width>=5&&height>=5)?'fail':small?'pass':'warn',
    {width,height},width+' × '+height+' mm，'+(board.estimatedBounds?'板框为估算值':width<5||height<5?'最小 5 × 5 mm':small?'100 × 100 mm 内打样范围':'标准板'))
  add('layers','铜箔层数与网络',!copperCount?'fail':!report.netCount?'warn':'pass',copperCount,copperCount+' 层，'+report.netCount+' 个网络')
  metric('traceWidth','最小走线线宽',minWidth,.15,.127)
  metric('clearance','最小走线与焊盘间距',minClearance,.1524,.127)
  metric('viaDrill','过孔孔径',minDrill,.3,.2)
  metric('annularRing','过孔孔环',minRing,.13,.13)
  if(board.estimatedBounds)add('edgeClearance','铜箔与板边间距','warn',null,'板框为估算值，需人工复核')
  else metric('edgeClearance','铜箔与板边间距',edge,.42,.30)
  add('collision','器件碰撞与重叠',collisions?'fail':'pass',collisions,collisions+' 处器件边界重叠')
  const bomAnalysis=analyzeBom(board.components,bom)
  const count=status=>checks.filter(c=>c.status===status).length
  const fail=count('fail'),warn=count('warn'),passed=fail===0,score=Math.max(0,100-fail*20-warn*5)
  const {basicCount,extendedCount,unassignedCount}=bomAnalysis
  const summary={passed,score,pass:count('pass'),warn,fail,width,height,layers:copperCount,netCount:report.netCount,
    minWidth,minClearance,minDrill,minRing,edgeClearance:edge,collisions,basicCount,extendedCount,unassignedCount}
  return {score,passed,summary,checks,bomAnalysis}
}

const xml=s=>String(s).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;').replaceAll("'",'&apos;')
const mm=n=>Number(n.toFixed(4))
export function renderAssemblySvg(board){
  const {width,height}=board
  const svg=['<svg xmlns="http://www.w3.org/2000/svg" viewBox="-1 -1 '+(width+2)+' '+(height+2)+'">',
    '<rect x="-1" y="-1" width="100%" height="100%" fill="#102333"/>',
    '<g fill="none" stroke="#8be3cf" stroke-width=".15">']
  const outline=board.outline?.length?board.outline:[[[0,0],[width,0],[width,height],[0,height],[0,0]]]
  for(const line of outline)svg.push('<polyline points="'+line.map(([x,y])=>mm(x)+','+mm(y)).join(' ')+'"/>')
  svg.push('</g>')
  const transform=p=>'translate('+mm(p.x)+' '+mm(p.y)+') rotate('+mm(p.angle||0)+')'
  const pin1=new Map()
  for(const p of board.pads){
    if(p.layer==='BOTTOM')continue
    if(String(p.num)==='1')pin1.set(p.ref,p)
    svg.push('<g transform="'+transform(p)+'" fill="#f1be68"><rect x="'+(-p.w/2)+'" y="'+(-p.h/2)+'" width="'+p.w+'" height="'+p.h+'" rx="'+(p.round?p.w/2:.04)+'"/></g>')
  }
  for(const v of board.vias)svg.push('<circle cx="'+mm(v.x)+'" cy="'+mm(v.y)+'" r="'+diameter(v)/2+'" fill="#d69a4c"/><circle cx="'+mm(v.x)+'" cy="'+mm(v.y)+'" r="'+drill(v)/2+'" fill="#102333"/>')
  for(const c of board.components){
    if(c.layer==='BOTTOM')continue
    const w=c.w||2,h=c.h||2,pin=pin1.get(c.ref),ref=xml(c.ref)
    svg.push('<g data-ref="'+ref+'" transform="'+transform(c)+'"><rect x="'+(-w/2)+'" y="'+(-h/2)+'" width="'+w+'" height="'+h+'" stroke="#bde6fe" stroke-width=".09" fill="none"/>',
      pin?'':'<circle cx="'+(-w*.35)+'" cy="'+(-h*.35)+'" r=".12" fill="#ff7868"/>','</g>')
    if(pin)svg.push('<circle cx="'+mm(pin.x)+'" cy="'+mm(pin.y)+'" r=".14" fill="#e54438"/>')
    svg.push('<text x="'+mm(c.x)+'" y="'+mm(c.y)+'" text-anchor="middle" dominant-baseline="central" font-family="Arial,sans-serif" font-size="'+Math.max(.48,Math.min(1.35,w*1.5/ref.length,h*.7))+'" font-weight="bold" paint-order="stroke" stroke="#102333" stroke-width=".16" fill="#ffffff">'+ref+'</text>')
  }
  return svg.join('\n')+'\n</svg>'
}

function csv(header,rows){
  function cell(v){
    if(typeof v==='number')return String(v)
    const s=String(v??'').replace(/^(\s*[=+@-])/,"'$1")
    return /[",\r\n]/.test(s)?'"'+s.replaceAll('"','""')+'"':s
  }
  return '\uFEFF'+[header,...rows.map(row=>row.map(cell).join(',')),''].join('\r\n')
}
function markdown({score,passed,checks,bomAnalysis:b}){
  const clean=s=>String(s).replace(/[<>|\r\n]/g,' ')
  return ['# DFM 本地预检','',(passed?'通过':'未通过')+' · '+score+' / 100',
    '','| 检查 | 状态 | 结果 |','|---|---|---|',...checks.map(c=>'| '+[c.label,c.status,c.detail].join(' | ')+' |'),
    '','## 物料核对','','基础库 '+b.basicCount+' 件，扩展库 '+b.extendedCount+' 件，未分配 '+b.unassignedCount+' 件。',
    ...b.items.filter(i=>i.suggestion).map(i=>'- '+clean(i.designators.join(', '))+' · '+i.suggestion),
    '','按本地规则和静态料号表估算。请在制造前复核原生 DRC、板框、贴片方向与最新物料规格。',''].join('\n')
}
async function nativeFiles({workspace,projectDir,name,text,includeNativeGerber,includeStep3D,exportDir,withEdaLock,signal,dataDir}){
  const skip=nativeNote=>({nativeGerber:false,step3D:false,gerberFiles:[],nativeNote})
  if(!includeNativeGerber&&!includeStep3D)return skip('已跳过原生 Gerber 导出')
  if(!/\.epcb2$/i.test(name))return skip('当前板图不是嘉立创 PCB')
  try{
    if(!edaStatus().available)return skip('未检测到嘉立创专业版 CLI')
    const dir=[projectDir,workspaceFile(workspace,'board')].filter(Boolean).find(d=>
      fs.statSync(d,{throwIfNoEntry:false})?.isDirectory()&&fs.readdirSync(d).some(f=>/\.eprj3$/i.test(f)))
    if(!dir)return skip('未找到嘉立创 .eprj3 工程')
    const {gerberFiles,gerberZip,step3DFile,stepNote}=await exportJlcManufactureFiles(dir,exportDir,
      {withEdaLock,signal,dataDir,pcbText:text,includeNativeGerber,includeStep3D})
    return {nativeGerber:Boolean(gerberZip),step3D:Boolean(step3DFile),gerberFiles,nativeNote:stepNote||'嘉立创本地原生导出'}
  }catch(e){
    signal?.throwIfAborted()
    for(const f of ['Gerber_JLCEDA.zip','CPL_JLCEDA.csv','BOM_JLCEDA.csv','Board_3D.step'])safeCleanup(workspaceFile(workspace,exportDir,f))
    return skip('原生导出失败，'+redact(errorMessage(e)))
  }
}

export async function exportManufacturingPack({workspace,board,text,name=board.name,projectDir,bom=[],
  includeNativeGerber=true,includeStep3D=false,withEdaLock=fn=>fn(),signal,dataDir,assertCurrent}){
  signal?.throwIfAborted()
  const createdAt=new Date().toISOString(),packId='pack-'+Date.now()+'-'+randomUUID().slice(0,8)
  const root=workspaceFile(workspace,'exports')
  fs.mkdirSync(root,{recursive:true})
  const exportDir=workspaceFile(workspace,root,packId)
  fs.mkdirSync(exportDir)
  try{
    const file=n=>workspaceFile(workspace,exportDir,n)
    const dfm=runDfmCheck(board,{bom}),items=dfm.bomAnalysis.items
    const byRef=new Map(items.flatMap(i=>i.designators.map(ref=>[ref,i])))
    atomicWrite(file('BOM_JLCPCB.csv'),csv('Comment,Designator,Footprint,LCSC Part #',
      items.map(i=>[i.value,i.designators.join(','),i.footprint,i.part])))
    atomicWrite(file('CPL_JLCPCB.csv'),csv('Designator,Val,Package,Mid X,Mid Y,Rotation,Layer',
      board.components.map(c=>{
        const {value,footprint}=byRef.get(c.ref)
        // Viewer space is top-left, Y down and clockwise. Output is bottom-left, Y up and CCW.
        return [c.ref,value,footprint,mm(c.x),mm(board.height-c.y),mm((360-(c.angle||0)%360)%360),c.layer==='BOTTOM'?'Bottom':'Top']
      })))
    atomicWrite(file('Assembly_Top.svg'),renderAssemblySvg(board))
    atomicWrite(file('DFM_Report.json'),JSON.stringify(dfm,null,2))
    atomicWrite(file('DFM_Report.md'),markdown(dfm))
    const native=await nativeFiles({workspace,projectDir,name,text,includeNativeGerber,includeStep3D,exportDir,withEdaLock,signal,dataDir})
    signal?.throwIfAborted()
    const files=fs.readdirSync(exportDir).map(name=>{
      const bytes=fs.readFileSync(file(name))
      return {name,size:bytes.length,sha256:sha256(bytes)}
    })
    assertCurrent?.()
    const manifest={packId,createdAt,review:board.deliveryReview,revision:board.revision,pcbHash:text?sha256(text):null,verified:!!text&&board.proof?.verified===true&&board.proof.hash===sha256(text),boardName:path.basename(name),...native,dfmSummary:dfm.summary,files}
    const serialized=JSON.stringify(manifest,null,2),manifestSha256=sha256(serialized)
    atomicWrite(file('manifest.json'),serialized)
    if(sha256(fs.readFileSync(file('manifest.json')))!==manifestSha256)throw Error('制造包清单校验失败')
    return {exportDir,packId,files,manifestSha256,dfm,review:board.deliveryReview,...native}
  }catch(e){safeCleanup(exportDir);throw e}
}
export function listExportPacks(workspace){
  const root=workspaceFile(workspace,'exports')
  if(!fs.existsSync(root))return []
  const packs=[]
  for(const id of fs.readdirSync(root)){
    if(!/^pack-[\w-]+$/.test(id))continue
    const exportDir=workspaceFile(workspace,root,id),file=workspaceFile(workspace,exportDir,'manifest.json')
    if(!fs.existsSync(file))continue
    const manifest=JSON.parse(fs.readFileSync(file,'utf8'))
    if(manifest.packId===id)packs.push({...manifest,exportDir})
  }
  return packs.sort((a,b)=>b.createdAt.localeCompare(a.createdAt))
}
