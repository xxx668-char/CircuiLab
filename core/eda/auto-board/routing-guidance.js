import {createHash} from 'node:crypto'
import {distance} from '../../../web/js/geometry.js'
import {routeBoard,LayoutConflict} from './router.js'
import {checkLayout} from './measure.js'
import {GuideError,middle,normalizeZone,zoneCheck} from './route-zone.js'

const stamp=v=>createHash('sha256').update(JSON.stringify(v)).digest('hex')
const point=p=>[p.x,p.y]
const equal=(a,b)=>Math.hypot(a[0]-b[0],a[1]-b[1])<1e-6
const clock=n=>/HSE|LSE|OSC|XTAL/i.test(n)
const segment=p=>({x1:p.a[0],y1:p.a[1],x2:p.b[0],y2:p.b[1]})
const span=p=>Math.hypot(p.a[0]-p.b[0],p.a[1]-p.b[1])
const matches=(layer,p)=>p.through||layer===(p.layer??1)

export function captureEditor(layout){
  const {pads,width,height,holes,footprintHoles,labels,plane,clearanceBoostMm,repairAvoid,profile}=layout
  return {pads,width,height,holes,footprintHoles,labels,plane,clearanceBoostMm,repairAvoid,profile}
}
export function openEditor(checkpoint,revision){
  if(!checkpoint.editor)throw new GuideError('旧断点缺少焊盘信息，请恢复布线后重新暂停')
  const {width,height,pads,holes,footprintHoles}=checkpoint.editor
  const {routedPaths:paths,routedVias:vias,remainingNets,branches=[],failure}=checkpoint
  const used=new Set(branches.map(b=>b.from))
  const issue=checkpoint.endpoints?.[0]
  return {revision,width,height,remainingNets,paths,vias,holes,footprintHoles,
    zones:branches.filter(b=>b.zone).map(b=>({...b.zone,net:b.net})),
    pads:Object.values(pads).map(({id,ref,num,x,y,w,h,layer,through,net})=>
      ({id,ref,num,x,y,w,h,layer:layer??1,through,net,unavailable:used.has(id)})),
    ...(failure?.message?{issue:{message:failure.message,x:issue?.x,y:issue?.y}}:{})}
}
function manual(guide,from,to,net,width,board){
  const {points}=guide
  if(!Array.isArray(points)||points.length<1||points.length>129||
    points.some(p=>!Array.isArray(p)||p.length!==3||!p.every(Number.isFinite)||![1,2].includes(p[2])||
      Math.abs(p[0])>board.width/2||Math.abs(p[1])>board.height/2))throw new GuideError('请提交板内、带图层的起点与最多 128 个落点')
  if(!equal(points[0],point(from))||!matches(points[0][2],from))throw new GuideError('起点的层或位置与焊盘不符',point(from))
  if(clock(net)&&points.some(p=>p[2]!==1))throw new GuideError('振荡网络仅允许在顶层布线',point(from))
  const paths=[],vias=[]
  for(let i=1;i<points.length;i++){
    const [x,y,layer]=points[i-1], [u,v,next]=points[i]
    const dx=Math.abs(u-x),dy=Math.abs(v-y)
    if(layer!==next){
      if(dx||dy)throw new GuideError('换层必须在同一坐标放置过孔',[x,y])
      vias.push({net,x,y,hole:.3,diam:.65,manual:true})
    }else{
      if(Math.hypot(dx,dy)<.005||Math.min(dx,dy,Math.abs(dx-dy))>1e-5)
        throw new GuideError('请使用水平、垂直或 45° 走线',[u,v])
      paths.push({net,a:[x,y],b:[u,v],layer,width,manual:true})
    }
    if(i<points.length-1&&equal([u,v],point(to))&&matches(next,to))throw new GuideError('已到目标焊盘，请删除多余分支',[u,v])
  }
  return {paths,vias}
}

// A directed, simple chain from the stated pad to the target. Never give credit
// to another branch, a floating segment or a dead-end return along the same trace.
function checkChain(branch,from,to){
  let cursor=point(from),layer=branch.startLayer,v=0,prev
  const {paths,vias}=branch
  for(const [i,p] of paths.entries()){
    if(p.layer!==layer){
      const hole=vias[v++]
      if(!hole||!equal(point(hole),cursor))throw new GuideError('线头缺少换层过孔',cursor)
      layer=3-layer
    }
    if(!equal(cursor,p.a)||layer!==p.layer)throw new GuideError('分支不连续，请调整线头',cursor)
    if(prev&&prev.layer===layer){
      const ax=prev.b[0]-prev.a[0],ay=prev.b[1]-prev.a[1],bx=p.b[0]-p.a[0],by=p.b[1]-p.a[1]
      if(ax*bx+ay*by<0&&Math.abs(ax*by-ay*bx)<1e-8)throw new GuideError('路径原路折返，请移动线头或通道',cursor)
    }
    for(let j=0;j<i-1;j++){
      const q=paths[j]
      if(q.layer!==layer)continue
      const gap=distance(segment(p),segment(q))
      const dot=(q.b[0]-q.a[0])*(p.b[0]-p.a[0])+(q.b[1]-q.a[1])*(p.b[1]-p.a[1])
      const returning=dot<0&&Math.min(span(p),span(q))>=.005
      if(gap<1e-7||returning&&gap<=(q.width+p.width)/2)
        throw new GuideError('分支铜箔折返重叠或出现回环，请调整线头或选框',p.a)
    }
    cursor=p.b;prev=p
  }
  if(!paths.length||!equal(cursor,point(to))||!matches(layer,to)||v!==vias.length)
    throw new GuideError('未连续接通目标焊盘',cursor)
}

function clear(board,existing,added){
  const {paths,vias}=existing
  const test={...board,paths:[...paths,...added.paths],vias:[...vias,...added.vias]}
  const error=checkLayout(test).errors.find(e=>e[0]!=='open')
  if(!error)return
  const obj=id=>{
    if(!id)return
    if(board.pads[id])return board.pads[id]
    const i=Number(id.slice(1))
    if(id[0]==='H'&&board.holes?.[i])return {a:board.holes[i]}
    if(id[0]==='S'&&board.footprintHoles?.[i]){
      const h=board.footprintHoles[i]
      return h.kind==='disc'?h:{x:(h.x0+h.x1)/2,y:(h.y0+h.y1)/2}
    }
    return id[0]==='L'?test.paths[i]:id[0]==='V'?test.vias[i]:undefined
  }
  const first=obj(error[0]),second=obj(error[4])
  const at=first&&!first.net?(first.a||point(first)):second?.a??(second&&point(second))??first?.a??(first&&point(first))
  const reason=error[1]==='edge'?'距板边不足':error[2]==='via on pad'?'过孔与 '+error[1]+' 太近':
    '与 '+error[4]+' '+(error[5]||'孔槽')+' 间距仅 '+error[8]+' mm'
  throw new GuideError((first?.net||'走线')+' '+error[0]+' '+reason,at,'GUIDE_CLEARANCE')
}
const signature=(paths,vias)=>stamp([paths.map(p=>[p.net,p.a,p.b,p.layer,p.width]),vias.map(v=>[v.net,v.x,v.y,v.diam,v.hole])])

export async function planBranch(checkpoint,revision,guide,{signal}={}){
  signal?.throwIfAborted()
  if(!guide||typeof guide!=='object'||!revision||guide.revision!==revision)
    throw new GuideError('布线断点已变化，请重新载入','', 'GUIDE_STALE')
  if(Object.keys(guide).some(k=>!['revision','from','to','points','zone'].includes(k)))throw new GuideError('仅可提交端点、手绘路径与通道')
  const board=checkpoint.editor
  if(!board)throw new GuideError('缺少布线底图，请重新暂停')
  const prior=checkpoint.branches||[]
  const land=id=>typeof id==='string'&&Object.hasOwn(board.pads,id)&&!prior.some(b=>b.from===id)&&board.pads[id]
  const from=land(guide.from),to=land(guide.to),net=from?.net
  if(!from||!to||from===to||!net||to.net!==net||!checkpoint.remainingNets.includes(net)||checkpoint.routedNets.includes(net))
    throw new GuideError('请选择尚未完成的同一网络的两个不同焊盘')
  const zone=normalizeZone(guide.zone,board)
  const fine=from.fine||to.fine
  const power=/^(?:GND|VCC|VDD|VBUS|VIN|3V3|5V|\+\d)/.test(net)
  const width=clock(net) ? 0.18 : power ? 0.25 : fine ? 0.15 : 0.20
  const user=manual(guide,from,to,net,width,board)
  if(!zone&&!user.paths.length)throw new GuideError('请至少手绘一段或框选通道')
  const existing={paths:checkpoint.routedPaths,vias:checkpoint.routedVias}
  clear(board,existing,user)
  const [x,y,layer]=guide.points.at(-1)
  const previous=guide.points.at(-2)
  const start=!previous?{...from,through:false,layer}:
    {id:from.id,net,x,y,layer,wireTip:true,direction:[x-previous[0],y-previous[1]]}
  const done=equal([x,y],point(to))&&matches(layer,to)
  if(zone?.mode==='avoid')zoneCheck({...user,net,zone})
  const build=async constraint=>{
    const extra=done?{paths:[],vias:[]}:await routeBoard({...board,onlyNet:net,paths:[...existing.paths,...user.paths],
      vias:[...existing.vias,...user.vias]},{signal,branch:{start,end:to,zone:constraint,width},expandedLimit:140000,seenLimit:400000})
    const paths=[...user.paths,...extra.paths],vias=[...user.vias,...extra.vias]
    const branch={net,from:from.id,to:to.id,startLayer:guide.points[0][2],zone}
    checkChain({...branch,paths,vias},from,to)
    clear(board,existing,{paths,vias})
    Object.assign(branch,zoneCheck({...branch,paths,vias}))
    return {branch,paths,vias}
  }
  const reason=e=>{
    if(e instanceof GuideError)return e
    if(!(e instanceof LayoutConflict))throw e
    const code=e.diagnostics.failureCode
    return new GuideError(code==='SEARCH_BUDGET_EXCEEDED'?net+' 本轮搜索预算已用完，未找到合规路径':e.message,
      zone?middle(zone):[x,y],code)
  }
  let candidate
  const hit=zone&&zone.mode!=='avoid'&&zoneCheck({...user,net,zone:{...zone,mode:'prefer'}}).met
  try{candidate=await build(hit?undefined:zone)}
  catch(err){
    const blocked=reason(err)
    if(zone?.mode!=='prefer')throw blocked
    try{candidate=await build()}catch(e){throw reason(e)}
    if(!candidate.branch.met)candidate.branch.bypass=blocked.message
  }
  const {branch,paths,vias}=candidate
  if(!branch.met&&!branch.bypass)branch.bypass='已画到目标，所选通道未经过'
  const index=prior.length
  for(const p of [...paths,...vias])Object.assign(p,{locked:true,branch:index})
  Object.assign(branch,{signature:signature(paths,vias),manualLines:user.paths.length,manualVias:user.vias.length})
  const branches=[...prior,branch]
  const taken=new Set(branches.map(b=>b.from))
  const complete=Object.values(board.pads).filter(p=>p.net===net&&!taken.has(p.id)).length===1
  const next={...checkpoint,branches,routedPaths:[...existing.paths,...paths],routedVias:[...existing.vias,...vias],
    remainingNets:checkpoint.remainingNets.filter(n=>!complete||n!==net),
    routedNets:complete?[...checkpoint.routedNets,net]:checkpoint.routedNets}
  return {next,preview:{ok:true,paths,vias,met:branch.met,bypass:branch.bypass,message:branch.bypass?'已绕行 · '+branch.bypass:
    net+' 分支预检通过 · '+paths.length+' 段 · '+vias.length+' 个过孔 · 待整板检查'}}
}
export function verifyGuides(model,branches=[],native){
  return branches.map((branch,index)=>{
    const select=items=>items.filter(p=>p.branch===index)
    const paths=select(model.paths),vias=select(model.vias)
    if(signature(paths,vias)!==branch.signature||[...paths,...vias].some(p=>!p.locked))
      throw new GuideError(branch.net+' 已确认的分支发生变化，拒绝交付')
    const copper=items=>native?items.map(p=>native.get(p)):items
    const report=zoneCheck({...branch,paths:copper(paths),vias:copper(vias)})
    return {...branch,...report,readback:!!native}
  })
}
