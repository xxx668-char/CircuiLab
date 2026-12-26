import {createHash} from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import {atomicWrite} from '../runtime/project-store.js'
import {analyzeBoardScope,scoped} from './erc-drc.js'
import {parseBoardText,parseEpcb2} from './board-loader.js'
import {checkLayout} from './auto-board/measure.js'
import {routeBoard} from './auto-board/router.js'
import {records,sexpr} from './board-loader.js'
import {box,overlaps,clearance} from '../../web/js/geometry.js'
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

// Locate direct children without reserializing unrelated KiCad objects or quoted strings.
export function forms(text,fn){
  let depth=0,start=0,last=0,result=''
  for(const {0:s,index} of text.matchAll(/"(?:\\.|[^"\\])*"|;[^\n]*|[()]/g)){
    if(s==='('&&depth++===1)start=index
    if(s===')'&&--depth===1){
      const raw=text.slice(start,index+1)
      result+=text.slice(last,start)+fn(raw,raw.match(/^\(\s*([^\s()]+)/)?.[1])
      last=index+1
    }
  }
  return result+text.slice(last)
}
const num=n=>+n.toFixed(7)
const inside=(b,r)=>b.x1>=r.x1-1e-7&&b.x2<=r.x2+1e-7&&b.y1>=r.y1-1e-7&&b.y2<=r.y2+1e-7
const region=b=>({x1:0,y1:0,x2:b.width,y2:b.height})
export function transformEpcb(text,fn){
  const rows=new Map(records(text).map(r=>[r.index,r]))
  return text.split(/(\|\s*(?=\{\s*"type"\s*:)|\r?\n)/).map((s,i)=>{
    if(i%2||!rows.has(i/2))return s
    const value=fn(rows.get(i/2))
    if(value===false)return ''
    return value?s.slice(0,s.indexOf('||')+2)+JSON.stringify(value)+(s.endsWith('|')?'|':''):s
  }).join('') // An empty payload ends with || plus the record delimiter.
}
async function isolated(input,opts,modify){
  const from=!input.includes('\n')&&fs.existsSync(input)?input:null
  const text=from?fs.readFileSync(from,'utf8'):input,before=sha256(text)
  if(opts.expectedHash&&before!==opts.expectedHash)throw Error('源文件校验失败')
  const name=path.basename(opts.name||from||(text.trimStart().startsWith('(')?'board.kicad_pcb':'board.epcb2'))
  if(!/\.(kicad_pcb|epcb2)$/i.test(name))throw Error('板图格式无效')
  const read=raw=>opts.library&&/\.epcb2$/i.test(name)
    ?parseEpcb2(raw,name,new Map(opts.library)):parseBoardText(raw,name)
  const board=read(text)
  const {updated,changed,validate}=await modify(board,text,/\.kicad_pcb$/i.test(name),opts.scope||{})
  const after=sha256(updated),check=read(updated)
  if(after===before||opts.expectedAfterHash&&opts.expectedAfterHash!==after||!validate(check)||
    opts.postCheck&&!await opts.postCheck(check,analyzeBoardScope(check,opts.scope)))throw Error('复核失败，已回滚')
  opts.signal?.throwIfAborted()
  if(from&&sha256(fs.readFileSync(from))!==before)throw Error('源文件发生变动')
  let file
  if(opts.workspace||opts.workspaceDir||opts.outputFile){
    const dir=path.resolve(opts.workspaceDir||opts.workspace||path.dirname(opts.outputFile))
    if(opts.revision!==undefined&&(!Number.isSafeInteger(opts.revision)||opts.revision<1))throw Error('修订编号无效')
    const rev=/^rev-\d{3,}$/.test(path.basename(dir))&&path.basename(path.dirname(dir))==='revisions'?dir:
      path.join(dir,'revisions','rev-'+String(opts.revision||1).padStart(3,'0'))
    file=path.resolve(opts.outputFile||path.join(rev,name))
    if(path.dirname(file)!==rev||from&&!path.relative(from,file)||!/^rev-\d{3,}$/.test(path.basename(rev)))throw Error('修订路径越界')
    let existing=rev
    while(!fs.existsSync(existing))existing=path.dirname(existing)
    if(path.relative(existing,fs.realpathSync.native(existing))||fs.lstatSync(file,{throwIfNoEntry:false})?.isSymbolicLink())throw Error('禁止链接修订路径')
    const original=fs.existsSync(file)?fs.readFileSync(file):null
    atomicWrite(file,updated)
    try{
      if(sha256(fs.readFileSync(file))!==after)throw Error('写入校验失败，已回滚')
    }catch(e){if(original)atomicWrite(file,original);else fs.unlinkSync(file);throw e}
  }
  return {before,after,file,text:updated,changed}
}
export function applyComponentMove(input,{ref,dxMm=0,dyMm=0,rotateDeg=0},opts={}){
  return isolated(input,opts,async(b,text,kicad,scope)=>{
    const c=b.components.find(c=>c.ref===ref)
    if(!c||b.components.filter(a=>a.ref===ref).length!==1||c.locked)throw Error('位号无效或器件已锁定')
    const refs=scope.refs||scope.components
    if(refs&&!refs.includes(ref)||scope.nets?.length&&!b.pads.some(p=>p.ref===ref&&scope.nets.includes(p.net))||
      scope.bboxMm&&!inside(box(c),scope.bboxMm))throw Error('器件超出范围')
    if(![dxMm,dyMm,rotateDeg].every(Number.isFinite))throw Error('位移或角度无效')
    const x=c.x+b.origin.x+dxMm,y=c.y+b.origin.y+dyMm,angle=-c.angle+rotateDeg
    let i=0
    let updated=kicad?forms(text,(s,key)=>{
      if(!['footprint','module'].includes(key)||b.components[i++]!==c)return s
      return forms(s,(raw,type)=>{
        if(type==='at')return '(at '+[x,y,angle].map(num).join(' ')+')'
        if(type==='pad'&&rotateDeg)return forms(raw,(p,k)=>k==='at'?p.replace(/^\(at\s+(\S+)\s+([^\s)]+)(?:\s+([-+.\deE]+))?/,(_,u,v,a)=>'(at '+u+' '+v+' '+num(Number(a||0)+rotateDeg)):p)
        return raw
      })
    }):transformEpcb(text,({type,id,data:d})=>{
      if(type==='COMPONENT'&&id===c.id)return {...d,x:num(x/.0254),y:num(-y/.0254),angle}
      if(type==='ATTR'&&d.parentId===c.id&&Number.isFinite(d.x+d.y)){
        const a=rotateDeg*Math.PI/180,u=d.x-(x-dxMm)/.0254,v=d.y+(y-dyMm)/.0254
        return {...d,x:x/.0254+u*Math.cos(a)-v*Math.sin(a),y:-y/.0254+u*Math.sin(a)+v*Math.cos(a),angle:(d.angle||0)+rotateDeg}
      }
    })
    if(opts.follow){
      const next=parseBoardText(updated,opts.name||'revision.epcb2')
      const moves=b.pads.filter(p=>p.ref===ref&&p.net).flatMap(p=>{
        const q=next.pads.find(q=>q.ref===ref&&q.num===p.num&&q.net===p.net)
        return q?[{p,q}]:[]
      })
      const replacements=new Map()
      for(const t of b.tracks){
        const hit=i=>moves.find(({p})=>p.net===t.net&&(p.layer==='ALL'||p.layer===t.layer)&&Math.hypot(p.x-t['x'+i],p.y-t['y'+i])<.001)
        const a=hit(1),z=hit(2)
        if(!a&&!z)continue
        if(t.locked||!['TOP','BOTTOM'].includes(t.layer))throw Error('跟线涉及锁定或内层走线')
        const x1=a?.q.x??t.x1,y1=a?.q.y??t.y1,x2=z?.q.x??t.x2,y2=z?.q.y??t.y2
        const d=Math.min(Math.abs(x2-x1),Math.abs(y2-y1))
        const u=x1+Math.sign(x2-x1)*d,v=y1+Math.sign(y2-y1)*d
        const paths=[{...t,x1,y1,x2:u,y2:v},{...t,x1:u,y1:v,x2,y2}].filter(p=>Math.hypot(p.x2-p.x1,p.y2-p.y1)>.001)
        if(!paths.length)throw Error('跟线后端点重合')
        replacements.set(t.index,paths)
      }
      const ids=new Set(replacements.keys()),paths=[...replacements.values()].flat()
      const obs=[...b.tracks.filter(p=>!ids.has(p.index)),...next.pads,...next.holes,...next.vias,...paths]
      for(const p of paths)if(obs.some(o=>o.net!==p.net&&(!o.layer||o.layer==='ALL'||o.layer===p.layer)&&clearance(p,o)<.18))
        throw Error('跟线路径与相邻铜箔冲突，请先调整走线')
      for(const net of new Set(paths.map(p=>p.net))){
        updated=serializeRoute(updated,kicad,b,ids,paths.filter(p=>p.net===net),[],net)
        ids.clear()
      }
    }
    return {updated,changed:1,validate(post){
      const moved=post.components.find(p=>p.ref===ref),gap=opts.clearanceMm??.15
      if(!moved||Math.hypot(moved.x+post.origin.x-x,moved.y+post.origin.y-y)>1e-5||Math.abs(moved.angle+angle)>1e-5)return false
      const pads=post.pads.filter(p=>p.ref===ref)
      for(const p of [moved,...pads]){
        const r=box(p)
        if(!post.estimatedBounds&&!inside(r,{x1:.42,y1:.42,x2:b.width-.42,y2:b.height-.42})||scope.bboxMm&&!inside(r,scope.bboxMm))
          throw Error('器件超出范围或距板边不足 0.42 mm，已回滚')
        const margin={x1:r.x1-gap,x2:r.x2+gap,y1:r.y1-gap,y2:r.y2+gap}
        if([...post.components,...post.pads,...post.holes,...post.vias].some(a=>a.ref!==ref&&
          (a.layer==='ALL'||a.layer===p.layer||p.layer==='ALL')&&overlaps(margin,box(a))))throw Error('器件与其他器件、焊盘或孔发生碰撞或间距不足，已回滚')
        if(p!==moved&&post.tracks.some(t=>(t.layer===p.layer||p.layer==='ALL')&&(!p.net||t.net!==p.net)&&clearance(t,p)<gap))throw Error('焊盘与走线发生碰撞或间距不足，已回滚')
      }
      return true
    }}
  })
}
function serializeRoute(text,kicad,b,ids,paths,vias,net){
  const x=v=>num(v+b.origin.x),y=v=>num(v+b.origin.y)
  if(kicad){
    const code=sexpr(text).find(o=>o[0]==='net'&&o[2]===net)?.[1]
    const netId=code&&/^\d+$/.test(code)?code:JSON.stringify(net)
    const extra=paths.map(t=>'(segment (start '+x(t.x1)+' '+y(t.y1)+')(end '+x(t.x2)+' '+y(t.y2)+')(width '+t.width+')(layer "'+(t.layer==='TOP'?'F':'B')+'.Cu")(net '+netId+'))')
    for(const v of vias)extra.push('(via (at '+x(v.x)+' '+y(v.y)+')(size '+v.diam+')(drill '+v.hole+')(layers "F.Cu" "B.Cu")(net '+netId+'))')
    let i=0
    return forms(text,(s,k)=>k==='segment'&&ids.has(i++)?'':s).replace(/\)\s*$/,'\n'+extra.join('\n')+'\n)')
  }
  const m=n=>num(n/.0254),extra=[]
  let ticket=Math.max(0,...Array.from(text.matchAll(/"ticket"\s*:\s*(\d+)/g),m=>+m[1]))
  function add(type,d){
    const id=sha256(net+type+ ++ticket).slice(0,16)
    extra.push(JSON.stringify({type,id,ticket})+'||'+JSON.stringify({partitionId:'',groupId:'',locked:false,zIndex:ticket,netName:net,...d}))
  }
  for(const t of paths)add('LINE',{startX:m(x(t.x1)),startY:m(-y(t.y1)),endX:m(x(t.x2)),endY:m(-y(t.y2)),width:m(t.width),layerId:t.layer==='TOP'?1:2})
  for(const v of vias)add('VIA',{centerX:m(x(v.x)),centerY:m(-y(v.y)),holeDiameter:m(v.hole),viaDiameter:m(v.diam),viaType:'NORMAL',ruleName:'',unusedInnerLayers:[],topSolderExpansion:null,bottomSolderExpansion:null,propagationDelay:0})
  return text.split(/(?:\|\s*(?=\{\s*"type"\s*:)|\r?\n)/).filter((s,i)=>s.trim()&&!ids.has(i)).map(s=>s.trim().replace(/(?<!\|)\|$/,'')).concat(extra).join('|\n')
}
export function applyScopedReroute(input,{net,widthMm,layer},opts={}){
  return isolated(input,opts,async(b,text,kicad,scope)=>{
    if(!net||scope.nets?.length&&!scope.nets.includes(net)||scope.refs?.length&&!b.pads.some(p=>scope.refs.includes(p.ref)&&p.net===net))throw Error('网络超出范围')
    if(layer!=null&&!['TOP','BOTTOM','F.Cu','B.Cu',1,2].includes(layer))throw Error('仅支持顶层和底层')
    const r=scope.bboxMm||region(b)
    if(!inside(r,region(b))||!(r.x2>r.x1&&r.y2>r.y1))throw Error('布线范围无效')
    const include=(x,y)=>x>=r.x1&&x<=r.x2&&y>=r.y1&&y<=r.y2
    const removed=b.tracks.filter(t=>t.net===net&&!t.locked&&include(t.x1,t.y1)&&include(t.x2,t.y2))
    const ids=new Set(removed.map(t=>t.index)),fixed=b.tracks.filter(t=>!ids.has(t.index))
    const width=widthMm??removed[0]?.width??.2
    if(!Number.isFinite(width)||width<.12||width>3)throw Error('走线宽度无效')
    const ox=(r.x1+r.x2)/2,oy=(r.y1+r.y2)/2
    const l=v=>['BOTTOM','B.Cu',2].includes(v)?2:1
    const pads=[...b.pads,...b.holes,...b.vias].map((p,i)=>{
      const a=box(p)
      return {...p,id:String(i),net:p.net===net&&!include(p.x,p.y)?'':p.net,layer:l(p.layer),through:p.layer==='ALL',
        x:p.x-ox,y:p.y-oy,w:a.x2-a.x1,h:a.y2-a.y1}
    })
    // Preserve the boundary connections to locked or out-of-scope segments.
    const anchors=new Map()
    for(const t of b.tracks.filter(t=>t.net===net)){
      for(const [x,y] of [[t.x1,t.y1],[t.x2,t.y2]]){
        if(!include(x,y))continue
        const key=[x,y,t.layer].join(',')
        const a=anchors.get(key)||{id:key,x:x-ox,y:y-oy,layer:l(t.layer),w:.01,h:.01,net,count:0}
        a.count++;if(!ids.has(t.index))a.fixed=true
        anchors.set(key,a)
      }
    }
    const terminals=pads.filter(p=>p.net===net).length
    for(const a of anchors.values())if((a.fixed||terminals<2&&a.count===1)&&!pads.some(p=>p.net===net&&Math.hypot(a.x-p.x,a.y-p.y)<.001))pads.push(a)
    if(pads.filter(p=>p.net===net).length<2)throw Error('范围内缺少可连接的端点')
    const model={width:r.x2-r.x1,height:r.y2-r.y1,onlyNet:net,traceWidth:width,preferredLayer:l(layer||removed[0]?.layer),
      pads,labels:{},holes:[],vias:[],paths:fixed.map(t=>({a:[t.x1-ox,t.y1-oy],b:[t.x2-ox,t.y2-oy],net:t.net,width:t.width,layer:l(t.layer)}))}
    await routeBoard(model,{signal:opts.signal})
    const connection=checkLayout({...model,pads:pads.filter(p=>p.net===net),paths:model.paths.slice(fixed.length)})
    if(connection.errors.length)throw Error('布线连通或板边检查失败，已回滚')
    const paths=model.paths.slice(fixed.length).map(p=>({x1:p.a[0]+ox,y1:p.a[1]+oy,x2:p.b[0]+ox,y2:p.b[1]+oy,layer:p.layer===1?'TOP':'BOTTOM',width:p.width,net}))
    const vias=model.vias.map(v=>({...v,x:v.x+ox,y:v.y+oy}))
    const updated=serializeRoute(text,kicad,b,ids,paths,vias,net)
    return {updated,changed:paths.length,validate(post){
      if(!paths.length||post.tracks.length!==fixed.length+paths.length||post.vias.length!==b.vias.length+vias.length)return false
      for(const [i,t] of paths.entries()){
        const actual=post.tracks[fixed.length+i]
        if(actual.net!==net||actual.layer!==t.layer||['x1','y1','x2','y2','width'].some(k=>Math.abs(t[k]-actual[k])>1e-5))return false
      }
      const obs=[...fixed,...b.pads,...b.holes,...b.vias].filter(p=>p.net!==net)
      const gap=opts.clearanceMm??.15
      return paths.every(t=>include(t.x1,t.y1)&&include(t.x2,t.y2)&&obs.every(p=>p.layer!==t.layer&&p.layer!=='ALL'||clearance(t,p)>=gap-1e-6))&&
        vias.every(v=>obs.every(p=>clearance({x1:v.x,y1:v.y,x2:v.x,y2:v.y,width:v.diam},p)>=gap))
    }}
  })
}

import {planCopper} from '../../web/js/copper.js'
export function applyCopper(input,action,opts){
  return isolated(input,opts,(b,text,kicad)=>{
    const {paths,vias,ids,via}=planCopper(b,action)
    const deleted=new Set(ids)
    if(via!==null){
      let i=0
      if(kicad)text=forms(text,(s,k)=>k==='via'&&i++===via?'':s)
      else deleted.add(b.vias[via].index)
    }
    const nets=new Set(paths.map(t=>t.net))
    if(!nets.size)throw Error('没有有效走线')
    for(const net of nets){
      text=serializeRoute(text,kicad,b,deleted,paths.filter(t=>t.net===net),vias.filter(v=>v.net===net),net)
      deleted.clear()
    }
    return {updated:text,changed:paths.length,validate(post){
      return post.tracks.length===b.tracks.length-ids.length+paths.length&&post.vias.length===b.vias.length+vias.length-Number(via!==null)&&
        paths.every(t=>post.tracks.some(q=>q.layer===t.layer&&q.net===t.net&&['x1','y1','x2','y2','width'].every(k=>Math.abs(q[k]-t[k])<.0001)))
    }}
  })
}


// Only transplant regenerated fill data. Never import unrelated editor changes.
export function withFreshFills(text,rebuilt){
  const source=records(text),next=records(rebuilt)
  const original=source.filter(r=>r.type==='POUR')
  const before=source.filter(r=>r.type==='POURED')
  const fills=new Map(next.filter(r=>r.type==='POURED').map(r=>[r.id,r.data.pourFill]))
  if(!original.length||before.length!==original.length||fills.size!==original.length||
    next.filter(r=>r.type==='POUR').length!==original.length)throw Error('铺铜数量不匹配')
  for(const r of original){
    const pour=next.find(p=>p.id===r.id&&p.type==='POUR')
    const id=JSON.stringify(['POURED',r.id])
    if(!pour||!before.some(p=>p.id===id)||!fills.get(id)?.length||
      ['layerId','netName','path','order','pourType'].some(k=>JSON.stringify(r.data[k])!==JSON.stringify(pour.data[k])))
      throw Error('铺铜边界、网络或回读结果不匹配')
  }
  return transformEpcb(text,r=>r.type==='POURED'?{...r.data,pourFill:fills.get(r.id)}:undefined)
}
