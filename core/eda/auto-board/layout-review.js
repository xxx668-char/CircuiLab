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
  if(original.length!==paths.length){
    const before=checkLayout(model),after=checkLayout({...model,paths})
    if(!before.errors.length&&!after.errors.length&&after.clearanceMm+1e-8>=before.clearanceMm){
      model.paths=paths
      return {removed:original.length-paths.length,savedMm:round(saved)}
    }
  }
  return {removed:0,savedMm:0}
}

const powerNet = /^(?:GND|VBUS|VIN|VOUT|VCC|VDD|VDDA|AVDD|PVDD|\+?(?:1V8|2V5|3V3|5V|9V|12V|24V))$/i;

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
  return {nets:rows,bypass,warnings,minGapMm:Number.isFinite(geometry.clearanceMm)&&geometry.clearanceMm<100?round(geometry.clearanceMm):null,
    parts:bom.length,knownHeights:bom.filter(c=>Number.isFinite(c.heightMm)&&c.heightMm>0).length,
    modelLinks:bom.filter(c=>c.has3DModel).length}
}
