import {checkLayout} from './measure.js'
import {distance,pointDistance} from '../../../web/js/geometry.js'

const line=p=>({x1:p.a[0],y1:p.a[1],x2:p.b[0],y2:p.b[1]})
const length=p=>Math.hypot(p.b[0]-p.a[0],p.b[1]-p.a[1])
const same=(a,b)=>a[0]===b[0]&&a[1]===b[1]
const round=n=>Number(n.toFixed(3))

// Only simplify newly routed serial chains. Preserve differential tuning,
// exit stubs, branches, vias, pad centres, neck-downs and layer transitions.
export function tidyRoutes(model){
  const paired=new Set((model.diffPairs||[]).flatMap(p=>[p.pos,p.neg]))
  const original=model.paths,paths=original.slice()
  const pads=Object.values(model.pads)
  const onLand=([x,y])=>pads.some(p=>Math.abs(p.x-x)<=p.w/2+0.01&&Math.abs(p.y-y)<=p.h/2+0.01)
  function eligible(i,count){
    const chain=paths.slice(i,i+count),p=chain[0]
    if(chain.length!==count||paired.has(p.net)||!p.net)return
    if(chain.some((s,k)=>s.net!==p.net||s.layer!==p.layer||s.width!==p.width||s.locked||
       k&&(!same(chain[k-1].b,s.a)||onLand(s.a))))return
    const q={...p,b:chain.at(-1).b}
    const dx=Math.abs(q.a[0]-q.b[0]),dy=Math.abs(q.a[1]-q.b[1])
    if(!length(q)||dx&&dy&&Math.abs(dx-dy)>1e-7)return
    const straight=chain.every(s=>Math.abs((s.b[0]-s.a[0])*(q.b[1]-q.a[1])-(s.b[1]-s.a[1])*(q.b[0]-q.a[0]))<1e-8)
    if(!straight&&(onLand(q.a)||onLand(q.b)||length(q)>8))return
    if(model.vias.some(v=>chain.some(s=>pointDistance(v.x,v.y,line(s))<=(v.diam+s.width)/2)))return
    for(let k=0;k<paths.length;k++){
      const s=paths[k]
      if(k>=i&&k<i+count||s.layer!==q.layer)continue
      if(s.net===q.net){
        if(chain.slice(1).some(c=>pointDistance(...c.a,line(s))<=(s.width+c.width)/2))return
        if(!straight&&(distance(line(q),line(s))<=(q.width+s.width)/2||
          chain.some(c=>distance(line(c),line(s))<=(c.width+s.width)/2)))return
      }else if(!straight&&distance(line(s),line(q))<(s.width+q.width)/2+0.25)return
    }
    return q
  }
  let saved=0
  for(let i=0;i<paths.length-1;i++){
    for(const count of [3,2]){
      const q=eligible(i,count)
      if(!q)continue
      saved+=paths.splice(i,count,q).reduce((n,s)=>n+length(s),0)-length(q)
      i--
      break
    }
  }
  // Safe micro-staircase smoothing: replace tiny (<0.45mm) redundant L-jogs
  // between connected segments when an octilinear shortcut preserves DRC clearance.
  const endpointCount=pt=>paths.reduce((n,s)=>n+(same(s.a,pt)?1:0)+(same(s.b,pt)?1:0),0)
  const onVia=pt=>model.vias.some(v=>Math.hypot(v.x-pt[0],v.y-pt[1])<=v.diam/2+0.02)
  const octilinear=(a,b)=>{
    const dx=Math.abs(a[0]-b[0]),dy=Math.abs(a[1]-b[1])
    return dx<1e-6||dy<1e-6||Math.abs(dx-dy)<1e-6
  }
  for(let i=0;i<paths.length-2;i++){
    const s0=paths[i],s1=paths[i+1],s2=paths[i+2]
    if(!s0.net||paired.has(s0.net)||s0.locked||s1.locked||s2.locked)continue
    if(s0.net!==s1.net||s1.net!==s2.net||s0.layer!==s1.layer||s1.layer!==s2.layer)continue
    if(s0.width!==s1.width||s1.width!==s2.width)continue
    if(!same(s0.b,s1.a)||!same(s1.b,s2.a))continue
    if(length(s1)>=0.45)continue
    if(onLand(s0.b)||onLand(s1.b)||onVia(s0.b)||onVia(s1.b))continue
    if(endpointCount(s0.b)!==2||endpointCount(s1.b)!==2)continue
    const origLen=length(s0)+length(s1)+length(s2)
    let replacement=null
    if(octilinear(s0.a,s2.b)&&length({a:s0.a,b:s2.b})>0&&length({a:s0.a,b:s2.b})<=8){
      replacement=[{...s0,b:s2.b}]
    }else{
      const dx=s2.b[0]-s0.a[0],dy=s2.b[1]-s0.a[1]
      const diag=Math.min(Math.abs(dx),Math.abs(dy))
      const corners=[
        [s0.a[0]+Math.sign(dx)*diag,s0.a[1]+Math.sign(dy)*diag],
        [s0.a[0]+(Math.abs(dx)>Math.abs(dy)?Math.sign(dx)*(Math.abs(dx)-diag):0),s0.a[1]+(Math.abs(dy)>Math.abs(dx)?Math.sign(dy)*(Math.abs(dy)-diag):0)]
      ]
      for(const mid of corners){
        if(same(mid,s0.a)||same(mid,s2.b)||!octilinear(s0.a,mid)||!octilinear(mid,s2.b))continue
        const candLen=Math.hypot(mid[0]-s0.a[0],mid[1]-s0.a[1])+Math.hypot(s2.b[0]-mid[0],s2.b[1]-mid[1])
        if(candLen<origLen-1e-4){
          replacement=[{...s0,b:mid},{...s0,a:mid,b:s2.b}]
          break
        }
      }
    }
    if(!replacement)continue
    const clash=paths.some((s,k)=>{
      if(k>=i&&k<i+3||s.layer!==s0.layer||s.net===s0.net)return false
      return replacement.some(q=>distance(line(s),line(q))<(s.width+q.width)/2+0.25)
    })
    if(clash)continue
    const candidate=paths.slice()
    candidate.splice(i,3,...replacement)
    const beforeCheck=checkLayout({...model,paths}),afterCheck=checkLayout({...model,paths:candidate})
    if(!beforeCheck.errors.length&&!afterCheck.errors.length&&afterCheck.clearanceMm+1e-8>=beforeCheck.clearanceMm){
      const candLen=replacement.reduce((n,s)=>n+length(s),0)
      saved+=origLen-candLen
      paths.splice(i,3,...replacement)
      i--
    }
  }
  if(original.length!==paths.length){
    const before=checkLayout(model),after=checkLayout({...model,paths})
    if(!before.errors.length&&!after.errors.length&&after.clearanceMm+1e-8>=before.clearanceMm){
      model.paths=paths
      return {removed:original.length-paths.length,savedMm:round(saved)}
    }
  }
  return {removed:0,savedMm:0}
}

export const powerNet = /^(?:GND|VBUS|VIN|VOUT|VCC|VDD|VDDA|AVDD|AVCC|PVDD|\+?(?:1V8|2V5|3V3|5V|9V|12V|24V))(?:_[AD])?$/i;

// Try a wider minimum on each supply only where the existing routed
// geometry permits it. The route, topology and vias remain intact.
export function widenPowerRoutes(model) {
  if (model.traceWidth || model.onlyNet) return [];
  const paired = new Set((model.diffPairs ?? []).flatMap(({pos, neg}) => [pos, neg]));
  const rails = [...new Set(model.paths.map(path => path.net))]
    .filter(net => powerNet.test(net) && !paired.has(net));
  if (!rails.length || checkLayout(model).errors.length) return [];
  const changes = [];
  for (const net of rails) {
    const tracks = model.paths.filter(path => path.net === net);
    if (tracks.some(track => track.locked)) continue;
    const minimum = Math.min(...tracks.map(track => track.width));
    const maximum = Math.max(...tracks.map(track => track.width));
    for (const width of [0.25, 0.22, 0.20, 0.18]) {
      if (width <= minimum + 1e-8 || width > maximum + 1e-8) continue;
      const paths = model.paths.map(path => path.net === net && path.width < width
        ? {...path, width} : path);
      if (checkLayout({...model, paths}).errors.length) continue;
      model.paths = paths;
      changes.push({net, fromMm: round(minimum), toMm: width});
      break;
    }
  }
  return changes;
}

// Geometry-only width candidates, not a current rating. Keep the centerlines,
// all locks and all other nets. Roll back each conflicting segment, then
// check the complete batch again before accepting it.
export function widenDrivePaths(model){
  if(!model.driveNets?.length||model.traceWidth||model.onlyNet||model.branches?.length)return []
  const enabled=new Set(model.driveNets)
  for(const {pos,neg} of model.diffPairs??[]){enabled.delete(pos);enabled.delete(neg)}
  for(const p of model.paths)if(p.locked)enabled.delete(p.net)
  const original=model.paths
  if(!enabled.size||checkLayout(model).errors.length)return []
  let paths=original
  for(const width of [.6,.45,.35,.28,.22,.18]){
    const trial=paths.map(p=>enabled.has(p.net)&&p.width<width?{...p,width}:p)
    if(!trial.some((p,i)=>p!==paths[i]))continue
    const report=checkLayout({...model,paths:trial})
    for(const error of report.errors){
      for(const id of [error[0],error[4]]){
        if(typeof id!=='string'||!/^L\d+$/.test(id))continue
        const index=Number(id.slice(1))
        if(paths[index])trial[index]=paths[index]
      }
    }
    if(!report.errors.length||!checkLayout({...model,paths:trial}).errors.length)paths=trial
  }
  model.paths=paths
  return paths.flatMap((p,i)=>p===original[i]?[]:[{net:p.net,index:i,fromMm:original[i].width,toMm:p.width}])
}

const segIntersectsBox=({a:[x1,y1],b:[x2,y2]},{x,y,w,h})=>{
  const minX=x-w/2,maxX=x+w/2,minY=y-h/2,maxY=y+h/2
  const steps=Math.max(4,Math.ceil(Math.hypot(x2-x1,y2-y1)/0.2))
  for(let i=0;i<=steps;i++){
    const px=x1+(x2-x1)*i/steps,py=y1+(y2-y1)*i/steps
    if(px>minX&&px<maxX&&py>minY&&py<maxY)return true
  }
  return false
}
function computeAesthetics(layout){
  const entries=Object.entries(layout.footprints??{}).filter(([,fp])=>fp?.box)
  if(!entries.length){
    return {boardUtilization:null,centroidOffsetMm:null,minEdgeClearanceMm:null,
      underBodyCrossings:0,alignedRatio:null,score:100,issues:[]}
  }
  const boxes=entries.map(([ref,fp])=>({ref,...fp.box,isEdgeConnector:!!fp.isEdgeConnector,edge:fp.edge}))
  const left=Math.min(...boxes.map(b=>b.x-b.w/2)),right=Math.max(...boxes.map(b=>b.x+b.w/2))
  const bottom=Math.min(...boxes.map(b=>b.y-b.h/2)),top=Math.max(...boxes.map(b=>b.y+b.h/2))
  // Legacy envelope metric. An overhanging connector is not extra board area.
  const span=(lo,hi,size)=>Math.max(0,Math.min(size/2,hi)-Math.max(-size/2,lo))
  const boardUtilization=layout.width>0&&layout.height>0
    ?Number((span(left,right,layout.width)*span(bottom,top,layout.height)/(layout.width*layout.height)).toFixed(3)):null
  const centroidOffsetMm=round(Math.hypot((left+right)/2,(bottom+top)/2))
  const nonEdge=boxes.filter(b=>!b.isEdgeConnector&&!b.edge)
  const minEdgeClearanceMm=nonEdge.length&&layout.width>0&&layout.height>0
    ?round(Math.min(...nonEdge.map(b=>Math.min(
      layout.width/2-Math.abs(b.x)-b.w/2,
      layout.height/2-Math.abs(b.y)-b.h/2
    )))):null
  const pads=Object.values(layout.pads??{})
  let underBodyCrossings=0
  for(const seg of layout.paths??[]){
    if(seg.layer!==1)continue
    for(const b of nonEdge){
      const refPads=pads.filter(p=>p.ref===b.ref)
      const onNet=refPads.some(p=>p.net===seg.net)
      if(!onNet){
        const inner={x:b.x,y:b.y,w:b.w*0.7,h:b.h*0.7}
        if(inner.w>0.1&&inner.h>0.1&&segIntersectsBox(seg,inner)){underBodyCrossings++;break}
      }else if(/^[RCDL]\d/i.test(b.ref)&&refPads.length===2){
        const inner={x:b.x,y:b.y,w:b.w*0.4,h:b.h*0.4}
        if(inner.w>0.1&&inner.h>0.1&&segIntersectsBox(seg,inner)){underBodyCrossings++;break}
      }
    }
  }
  const passives=boxes.filter(b=>/^[RCDL]\d/i.test(b.ref))
  let alignedCount=0
  for(const a of passives){
    if(passives.some(b=>b!==a&&(Math.abs(a.x-b.x)<=0.15||Math.abs(a.y-b.y)<=0.15)))alignedCount++
  }
  const alignedRatio=passives.length>1?Number((alignedCount/passives.length).toFixed(2)):(passives.length?1:null)
  let score=100
  const issues=[]
  if(boardUtilization!==null&&boardUtilization<0.35){
    score-=15
    issues.push('器件包围框占比较低 ('+Math.round(boardUtilization*100)+'%)')
  }
  if(centroidOffsetMm!==null&&centroidOffsetMm>3){
    score-=Math.min(20,Math.round((centroidOffsetMm-3)*2.5))
    issues.push('器件重心偏离板中心 '+centroidOffsetMm+' mm')
  }
  if(minEdgeClearanceMm!==null&&minEdgeClearanceMm<1.5){
    score-=minEdgeClearanceMm<0.8?25:12
    issues.push('非贴边器件距板边仅 '+minEdgeClearanceMm+' mm')
  }
  if(underBodyCrossings>0){
    score-=Math.min(30,underBodyCrossings*10)
    issues.push('发现 '+underBodyCrossings+' 段顶层走线穿越器件腹下')
  }
  if(alignedRatio!==null&&passives.length>2&&alignedRatio<0.5){
    score-=10
    issues.push('阻容对齐比例偏低 ('+Math.round(alignedRatio*100)+'%)')
  }
  return {boardUtilization,centroidOffsetMm,minEdgeClearanceMm,underBodyCrossings,alignedRatio,
    score:Math.max(0,score),issues}
}
export function layoutReview(layout,design,geometry,bom=[]){
  const pads=Object.values(layout.pads)
  const caps=new Set(pads.filter(p=>/^C\d/.test(p.ref)&&p.net==='GND').map(p=>p.ref))
  const bypass=[],warnings=[]
  for(const c of design.parts){
    for(const [pin,name] of Object.entries(c.pinNames||{})){
      if(!/^(VDD|VDDA|AVDD|VCC|PVDD|VIN)(?:_?\d+)?$/i.test(name))continue
      const pad=layout.pads[c.ref+'.'+pin]
      if(!pad?.net)continue
      const candidates=pads.filter(p=>p.net===pad.net&&caps.has(p.ref))
        .map(p=>({ref:p.ref,mm:round(Math.hypot(p.x-pad.x,p.y-pad.y))})).sort((a,b)=>a.mm-b.mm)
      const near=candidates[0]
      bypass.push({pin:pad.id,net:pad.net,ref:near?.ref??null,mm:near?.mm??null})
      if(!near||near.mm>3)warnings.push(pad.id+' '+pad.net+(near?' 至 '+near.ref+' '+near.mm+' mm，复核去耦回路':' 未识别到对地电容'))
    }
  }
  const nets=new Map()
  for(const p of layout.paths){
    if(!nets.has(p.net))nets.set(p.net,{net:p.net,segments:0,lengthMm:0,minWidthMm:p.width,vias:0})
    const row=nets.get(p.net)
    row.lengthMm+=length(p)
    row.minWidthMm=Math.min(row.minWidthMm,p.width)
    row.segments++
  }
  for(const v of layout.vias)if(!v.stitch&&nets.has(v.net))nets.get(v.net).vias++
  const rows=Array.from(nets.values()).sort((a,b)=>b.lengthMm-a.lengthMm)
  for(const row of rows)row.lengthMm=round(row.lengthMm)
  if(layout.driveNets?.length){
    const drive=rows.filter(r=>layout.driveNets.includes(r.net))
    if(drive.length)warnings.push('电机供电与输出最窄 '+round(Math.min(...drive.map(r=>r.minWidthMm)))+' mm。待核对堵转电流、铜厚、过孔和温升，尚未验证载流能力。')
  }
  return {nets:rows,bypass,warnings,aesthetics:computeAesthetics(layout),minGapMm:Number.isFinite(geometry.clearanceMm)&&geometry.clearanceMm<100?round(geometry.clearanceMm):null,
    parts:bom.length,knownHeights:bom.filter(c=>Number.isFinite(c.heightMm)&&c.heightMm>0).length,
    modelLinks:bom.filter(c=>c.has3DModel).length}
}
