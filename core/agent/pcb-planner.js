import {digest} from '../eda/auto-board/native.js'

const round=n=>+n.toFixed(3)
const ground=/^(?:[PAD]?GND|VSS)\d*$/i
const rail=/^(?:[AVDP]?V(?:DD|CC)|VM|VIN|VM_IN|VBAT|VBUS|VOUT|\+?\d+V\d*|\+?\d+\.\d+V)$/i
const dist=(a,b)=>Math.hypot(a.x-b.x,a.y-b.y)
const key=x=>digest(JSON.stringify(x))

// The planner reads the verified netlist, never model-supplied approval flags.
export function planPcb(design,inputHash){
  const parts=design.parts
  const drivers=parts.filter(p=>/^TB6612FNG/i.test(p.device)||
    /电机|马达|motor|H[- ]?bridge/i.test(p.role||'')||
    (Object.values(p.pinNames||{}).some(n=>/^(?:AO|BO|OUT)[12]$/i.test(n))&&
     Object.values(p.pinNames||{}).some(n=>/^VM\d*$/i.test(n))))
  const outputs=new Set(),supply=new Set(),returns=new Set()
  for(const d of drivers)for(const [i,name] of Object.entries(d.pinNames||{})){
    const net=d.pins[i]
    if(!net)continue
    if(/^(?:AO|BO|OUT)[12]$/i.test(name))outputs.add(net)
    if(/^VM\d*$/i.test(name))supply.add(net)
    if(/^(?:P?GND|VSS)\d*$/i.test(name))returns.add(net)
  }
  const inputs=parts.filter(p=>/^D\d/.test(p.ref)&&Object.values(p.pins).some(n=>supply.has(n)))
    .flatMap(p=>Object.values(p.pins)).filter(n=>n&&!ground.test(n)&&!supply.has(n))
  const role=n=>outputs.has(n)?'输出':supply.has(n)?'驱动供电':inputs.includes(n)?'保护前端':
    returns.has(n)||ground.test(n)?'回流':rail.test(n)?'电源':null
  const nets=[...new Set(parts.flatMap(p=>Object.values(p.pins)))].filter(n=>n&&role(n))
  const motor=drivers.length>0||nets.some(n=>/^VM(_IN)?$/i.test(n))
  return {inputHash,motor,layers:design.layers||2,drivers:drivers.map(d=>d.ref),
    fixed:parts.filter(p=>p.locked||p.fixed||!p.autoCoord).map(p=>p.ref),
    groups:[...new Set(parts.map(p=>p.group).filter(Boolean))],
    nets:nets.map(net=>({net,role:role(net)})),
    checks:['原厂引脚、极性、接口方向与电平','机械尺寸、插拔和焊接空间','铜厚、最小线距、孔铜与板厂工艺',
      '参考面连续性、回流与去耦',...(motor?['双电机供电、额定与堵转电流、脉冲、压降及温升']:[])]}
}

function pathStats(board,{net,role}){
  const traces=board.tracks.filter(t=>t.net===net)
  const vias=board.vias.filter(v=>v.net===net)
  const min=traces.length?Math.min(...traces.map(t=>round(t.width))):null
  const narrow=traces.filter(t=>round(t.width)===min)
  const coord=q=>[round(q.x1),round(q.y1),round(q.x2),round(q.y2)]
  const len=t=>Math.hypot(t.x2-t.x1,t.y2-t.y1)
  return {net,role,minMm:min,segments:traces.length,viaCount:vias.length,
    narrowTotalMm:round(narrow.reduce((sum,t)=>sum+len(t),0)),
    narrow:narrow.map(t=>({layer:t.layer,xy:coord(t),lengthMm:round(len(t)),index:t.index})),
    layers:[...new Set(traces.map(t=>t.layer))],viaDrillsMm:[...new Set(vias.map(v=>v.drill?round(v.drill):null))]}
}

function assembly(design,board,source){
  const groups=Map.groupBy(board.pads,p=>p.ref)
  const rows=[],risks=[],missing=[],sides=new Set()
  let through=0,smd=0
  const parts=new Map(board.components.map(c=>[c.ref,c]))
  const original=new Map((source?.components||[]).map(c=>[c.ref,c]))
  for(const item of design.parts){
    const ref=item.ref,c=parts.get(ref),pads=groups.get(ref)||[],pkg=c?.footprintLabel,base=original.get(ref)
    if(!pads.length||!item.part||!pkg||!c||item.part!==c.part||source&&(!base||base.footprint!==c.footprint||base.footprintLabel!==pkg)||pads.some(p=>!(p.w>0&&p.h>0)))missing.push(ref)
    const drill=pads.filter(p=>p.drill>0).length
    through+=drill
    smd+=pads.length-drill
    if(pads.length>drill)sides.add(c?.layer||'未核对')
    const reasons=[]
    if(pads.length>=16)reasons.push(pads.length+' 个焊盘')
    if(/QFN|DFN|BGA|LGA|WLCSP|[-_]EP\b/i.test(pkg))reasons.push('底部焊盘待核')
    if(/^(?:D|LED|U|J|Q)\d/.test(ref))reasons.push('核对极性或方向')
    if(!drill&&pads.length>1){
      let pitch=Infinity
      for(const [i,p] of pads.entries())for(let j=0;j<i;j++)if(p.num!==pads[j].num)pitch=Math.min(pitch,dist(p,pads[j]))
      if(pitch<0.801)reasons.push('焊盘中心距约 '+round(pitch)+' mm')
    }
    if(reasons.length)risks.push({ref,reasons})
    rows.push({ref,part:item.part,footprint:pkg,device:item.device})
  }
  const byPart=Map.groupBy(rows,p=>p.part)
  const bom=[...byPart].map(([part,group])=>{
    if(new Set(group.map(p=>p.footprint)).size!==1)missing.push(...group.map(p=>p.ref))
    return {part,device:group[0].device,footprint:group[0].footprint,qty:group.length,refs:group.map(p=>p.ref)}
  }).sort((a,b)=>String(a.part).localeCompare(String(b.part)))
  return {bom,parts:rows.length,through,smd,sides:[...sides],risks,missing:[...new Set(missing)],
    testPoints:rows.filter(r=>/^TP\d/.test(r.ref)).map(r=>r.ref)}
}

export function reviewPcb(plan,design,layout,board,report,source){
  const work=assembly(design,board,source)
  const routes=plan.nets.map(n=>pathStats(board,n))
  const access=[]
  const boxes=Object.entries(layout.footprints||{}).filter(([,f])=>f.box)
  for(const [ref,{box:a}] of boxes.filter(([r])=>/^U\d/.test(r))){
    let nearest=null
    for(const [other,{box:b}] of boxes)if(other!==ref){
      const gapMm=round(Math.hypot(Math.max(0,Math.abs(a.x-b.x)-(a.w+b.w)/2),Math.max(0,Math.abs(a.y-b.y)-(a.h+b.h)/2)))
      if(!nearest||nearest.gapMm>gapMm)nearest={ref,other,gapMm}
    }
    if(nearest)access.push(nearest)
  }
  const {pcbHash,schHash,geometry}=report
  const nativeOk=report.readback===true&&[report.ercErrorCount,report.drcCount,report.ratlineCount,geometry.opens].every(n=>n===0)
  const binding=key([plan.inputHash,schHash,pcbHash,work.bom])
  const bypass=geometry.review.bypass.map(b=>{
    const [ref]=b.pin.split('.')
    const grounds=r=>board.pads.filter(p=>p.ref===r&&ground.test(p.net))
    const paths=grounds(ref).flatMap(a=>grounds(b.ref).filter(p=>p.net===a.net).map(p=>dist(a,p)))
    return {...b,returnEstimateMm:paths.length?round(Math.min(...paths)):null}
  })
  return {schema:'pcb.preflight.v1',binding,pcbHash,schHash,plan,nativeOk,work,access,bypass,routes,
    size:[layout.width,layout.height],viaCount:board.vias.length,
    process:{copperOz:null,panelUtilization:null,parallelPaths:null,thermalVerified:false},
    pending:[...plan.checks,...(work.missing.length?['物料或封装不一致 '+work.missing.join('、')]:[]),
      'Gerber、钻孔与丝印复核','实物上电与负载测试']}
}

// Summarize only geometry for the candidate list. No price or ampacity is inferred.
export function candidateMetrics(review){
  const width=role=>review.routes.filter(r=>role.includes(r.role)&&r.minMm!=null).map(r=>r.minMm)
  const drive=width(['驱动供电','保护前端']),output=width(['输出'])
  return {minFeedMm:drive.length?Math.min(...drive):null,minOutputMm:output.length?Math.min(...output):null,
    accessMm:review.access.length?Math.min(...review.access.map(a=>a.gapMm)):null,missing:review.work.missing.length}
}
