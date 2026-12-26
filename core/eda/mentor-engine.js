import {parseKicad,parseEpcb2,records,sexpr} from './board-loader.js'
import {applyComponentMove,forms,transformEpcb,sha256} from './modular-edit.js'
import {checkBoardInvariants} from './invariants.js'
import {box,overlaps,clearance} from '../../web/js/geometry.js'

// Review floors match manufacture.js. These are local screening rules, not
// a statement of the user's fab capability, current rating or impedance.
export const MENTOR_RULES_VERSION='mentor-3'
const EDGE=.30,RING=.13,DRILL=.2,BYPASS=3
const EPS=1e-7
const round=n=>+n.toFixed(7)
const mm=n=>+n.toFixed(4)+' mm'
const position=p=>'('+round(p.x)+', '+round(p.y)+') mm'
const end=(o,i)=>({x:o['x'+i],y:o['y'+i]})
const dist=(a,b)=>Math.hypot(a.x-b.x,a.y-b.y)
const near=(a,b)=>dist(a,b)<EPS
const onLayer=(a,b)=>!a.layer||!b.layer||a.layer===b.layer||a.layer==='ALL'||b.layer==='ALL'
const sameNet=(a,b)=>a.net&&a.net===b.net
const line=o=>'x1' in o
const disk=p=>({x1:p.x,y1:p.y,x2:p.x,y2:p.y,width:p.w})
const extent=t=>line(t)?{
  x1:Math.min(t.x1,t.x2)-t.width/2,x2:Math.max(t.x1,t.x2)+t.width/2,
  y1:Math.min(t.y1,t.y2)-t.width/2,y2:Math.max(t.y1,t.y2)+t.width/2
}:box(t)
const edges=b=>b.outline.flatMap(chain=>chain.slice(1).map(([x2,y2],i)=>{
  const [x1,y1]=chain[i]
  return {x1,x2,y1,y2,width:0}
}))
function edgeGap(outline,p){
  const x=p.x??p.x1,y=p.y??p.y1
  let inside=false,gap=Infinity
  for(const edge of outline){
    const {x1,x2,y1,y2}=edge
    if((y1>y)!==(y2>y)&&x<x1+(x2-x1)*(y-y1)/(y2-y1))inside=!inside
    gap=Math.min(gap,clearance(edge,p))
  }
  return inside?gap:-Math.abs(gap)
}

// Narrow phase only for pairs whose envelopes approach within the review gap.
function nearestConflicts(b,GAP) {
  const items=[...b.tracks,...b.vias,...b.pads,...b.holes].map(o=>({o,...extent(o)})).sort((a,b)=>a.x1-b.x1)
  const nearest=new Map(),vias=new Set(b.vias)
  function note(o,p,gap){
    if((line(o)||vias.has(o))&&gap<(nearest.get(o)?.gap??GAP)-EPS)nearest.set(o,{p,gap})
  }
  for(let i=0;i<items.length;i++){
    const a=items[i]
    for(let j=i+1;j<items.length;j++){
      const z=items[j]
      if(z.x1>a.x2+GAP)break
      if(a.y1>z.y2+GAP||z.y1>a.y2+GAP||sameNet(a.o,z.o)||!onLayer(a.o,z.o))continue
      const t=line(a.o)?a.o:line(z.o)?z.o:vias.has(a.o)?a.o:vias.has(z.o)?z.o:null
      if(!t)continue
      const p=t===a.o?z.o:a.o,gap=clearance(line(t)?t:disk(t),p)
      note(t,p,gap);note(p,t,gap)
    }
  }
  return nearest
}

function readBoard(text,name,options){
  if(typeof text!=='string'||!/\.(kicad_pcb|epcb2)$/i.test(name))throw Error('仅支持 KiCad 和嘉立创专业版 PCB 文档')
  const kicad=/\.kicad_pcb$/i.test(name)
  const parse=raw=>kicad?parseKicad(raw,name):parseEpcb2(raw,name,new Map(options.library))
  const b=parse(text)
  if(b.tracks.some(p=>![p.x1,p.y1,p.x2,p.y2,p.width].every(Number.isFinite)||p.width<=0)||
    [...b.components,...b.pads,...b.vias,...b.holes].some(p=>![p.x,p.y,p.w,p.h].every(Number.isFinite)||p.w<=0||p.h<=0)||
    b.vias.some(p=>!Number.isFinite(p.drill)||p.drill<0))
    throw Error('存在坐标或尺寸不完整的图元，请先在原生编辑器核对')
  const floor=value=>Number.isFinite(value)?Math.max(.127,value):.127
  const WIDTH=floor(options.rules?.min_track_width),GAP=floor(options.rules?.min_clearance)
  const gapRule=(GAP>.127?'KiCad 工程':'本地 DFM')+' · 最小铜距 '+mm(GAP)+'。'
  const outline=edges(b),conflicts=nearestConflicts(b,GAP)
  const viaBlocks=new Set(),keepouts=[]
  let blocked
  if(b.estimatedBounds||outline.length<3)blocked='缺少可靠板框，无法核对板边距离'
  if(kicad){
    let index=0
    for(const row of sexpr(text).slice(1)){
      if(row[0]==='via'){
        const layers=row.find(a=>a[0]==='layers')?.slice(1)
        if(row.includes('blind')||row.includes('micro')||!layers?.includes('F.Cu')||!layers?.includes('B.Cu'))viaBlocks.add(index)
        index++
      }
      if(row[0]==='arc'||row[0]==='zone'||row[0]==='group'||
        (row[0]?.startsWith?.('gr_')&&row.some(a=>a[0]==='layer'&&(/\.Cu$/.test(a[1])||
          a[1]==='Edge.Cuts'&&!['gr_line','gr_rect','gr_poly'].includes(row[0]))))){
        blocked='存在未建模的铜区、弧线、分组或板框，请在原生编辑器复核'
      }
    }
  }else{
    const all=records(text)
    const rows=all.slice(Math.max(0,all.findLastIndex(r=>r.type==='DOCHEAD'&&r.data.docType==='PCB')))
    for(const {type,data} of rows){
      // A polygonal exclusion can be conservatively screened by its envelope.
      // Retain the exclusion on every layer and reject curved/unknown paths.
      if(type==='REGION'&&data.regionType==='PROHIBIT'&&Array.isArray(data.path)){
        const pts=data.path.flat().filter(x=>x!=='L')
        if(pts.length>=6&&pts.length%2===0&&pts.length<10000&&pts.every(Number.isFinite)){
          const xs=pts.filter((_,i)=>i%2===0).map(x=>x*.0254-b.origin.x)
          const ys=pts.filter((_,i)=>i%2===1).map(y=>-y*.0254-b.origin.y)
          const margin=EDGE+Math.abs(data.width||0)*.0254/2
          keepouts.push({x1:Math.min(...xs)-margin,x2:Math.max(...xs)+margin,
            y1:Math.min(...ys)-margin,y2:Math.max(...ys)+margin})
          continue
        }
      }
      if(type==='REGION'||['ARC','FILL'].includes(type)&&[1,2,11].includes(+data.layerId)||
        type==='POLY'&&+data.layerId===11&&data.path?.includes('ARC'))blocked='存在未建模的铜区或弧线，请在原生编辑器复核'
    }
    if(b.components.some(c=>!b.pads.some(p=>p.ref===c.ref)))blocked='缺少封装焊盘，请导入含封装库的原生工程'
  }
  const version=sha256(text+MENTOR_RULES_VERSION+JSON.stringify([WIDTH,GAP])).slice(0,20)
  const findings=[]
  function add(kind,type,index,title,actual,required,reason,rule,advice,restriction,meta={}){
    const p=b[type+'s'][index]
    const target={type,index,layer:p.layer,net:p.net,ref:p.ref,x:round(p.x??(p.x1+p.x2)/2),y:round(p.y??(p.y1+p.y2)/2)}
    if(!kicad&&p.index!=null)target.recordIndex=p.index
    const blockedReason=p.locked?'目标已锁定':blocked||restriction||
      (keepouts.some(area=>overlaps(extent(p),area))?'目标位于禁布区或其安全余量内':null)||
      (type!=='component'&&!p.net?'目标无网络':type==='track'&&!['TOP','BOTTOM'].includes(p.layer)?'只支持顶底层线段':null)
    const finding={id:[version,kind,type,index].join('-'),kind,title,target,actual:round(actual),required,unit:'mm',
      reason,rule,advice,repairable:!blockedReason,blockedReason}
    findings.push({finding,...meta})
  }
  b.tracks.forEach((t,i)=>{
    if(t.width<WIDTH-EPS)add('width','track',i,'线宽不足',t.width,WIDTH,
      '实测 '+mm(t.width)+'，低于检查下限。过细的铜线需要核对蚀刻余量和载流需求。',
      (WIDTH>.127?'KiCad 工程':'本地 DFM')+' · 线宽下限 '+mm(WIDTH)+'，预览目标 '+mm(Math.max(WIDTH,.15))+'。实际要求以工程和生产工艺为准。',
      '加宽选中的线段，空间不足时预览局部绕行。电流与阻抗仍需单独确认。')
    const gap=edgeGap(outline,t)
    if(!b.estimatedBounds&&gap<EDGE-EPS)add('edge','track',i,'铜箔靠近板边',gap,EDGE,
      '走线距板框 '+mm(gap)+'，切割余量不足。','本地 DFM · 板边铜距下限 0.30 mm，建议 0.42 mm。',
      '向板内移动临边线段，保持其两端的外部连接。')
    const obstacle=conflicts.get(t)
    if(obstacle)add('clearance','track',i,'走线间距不足',obstacle.gap,GAP,
      '与 '+(obstacle.p.net||'邻近图元')+' 的铜距为 '+mm(obstacle.gap)+'，有短接风险。',
      gapRule,'从冲突侧绕行，保留线宽和原接点。')
    const skew=Math.min(Math.abs(t.x1-t.x2),Math.abs(t.y1-t.y2),Math.abs(Math.abs(t.x1-t.x2)-Math.abs(t.y1-t.y2)))
    if(skew>.001||obstacle&&obstacle.gap<=0)add('reroute','track',i,'局部走线复核',obstacle?.gap??round(skew),obstacle?GAP:0,
      obstacle?'走线与异网铜箔相交或靠得过近。':'线段偏离水平、垂直和 45° 方向 '+mm(skew)+'。',
      obstacle?gapRule:'布线风格建议 · 非 45° 不代表电气错误。',
      '保留起点、终点、层和线宽，只尝试有限的局部折线。')
  })
  b.vias.forEach((v,i)=>{
    const ring=(v.w-v.drill)/2,obstacle=conflicts.get(v)
    const restriction=viaBlocks.has(i)?'只能调整普通通孔':v.drill<DRILL-EPS?'孔径不足或未知，需先核对钻孔工艺':null
    if(ring<RING-EPS||v.drill<DRILL-EPS)add('via','via',i,'过孔孔环或钻孔不足',
      v.drill<DRILL-EPS?v.drill:ring,v.drill<DRILL-EPS?DRILL:RING,
      '孔环 '+mm(ring)+'，钻孔 '+mm(v.drill)+'。请复核钻偏余量。',
      '本地 DFM · 孔环下限 0.13 mm，钻孔下限 0.20 mm。','只放大铜环，保留孔位和钻孔直径。',restriction)
    else if(obstacle)add('via','via',i,'过孔邻近异网铜箔',obstacle.gap,GAP,
      '过孔铜环间距 '+mm(obstacle.gap)+'，可能短接。',gapRule,
      '小幅移动普通通孔，跟随重接原有走线。',restriction,{moveVia:true})
  })
  componentFindings(b,add)
  return {b,text,name,parse,kicad,outline,findings,keepouts,minGap:GAP,minWidth:WIDTH}
}

export function inspectMentor(text,name,options={}){
  const {findings}=readBoard(text,name,options)
  return {findings:findings.map(f=>f.finding),total:findings.length}
}

function componentFindings(b,add){
  const grouped=Map.groupBy(b.pads,p=>p.ref)
  const icPins=b.pads.filter(p=>/^U\d/i.test(p.ref))
  b.components.forEach((c,i)=>{
    const pins=grouped.get(c.ref)??[]
    const restriction=!/^[CRL]\d/i.test(c.ref)||pins.length!==2||pins.some(p=>p.drill||!p.net||p.layer!==c.layer)
      ?'仅自动移动有两枚明确联网焊盘的贴片无源器件':null
    const other=b.components.find(o=>o!==c&&onLayer(c,o)&&overlaps(box(c),box(o)))
    if(other){
      const a=box(c),z=box(other)
      const depth=Math.min(Math.min(a.x2,z.x2)-Math.max(a.x1,z.x1),Math.min(a.y2,z.y2)-Math.max(a.y1,z.y1))
      add('collision','component',i,'器件边界重叠',depth,0,
        c.ref+' 与 '+other.ref+' 的估算边界重叠 '+mm(depth)+'。','本地 DFM · 按焊盘范围估算器件边界，仍需核对实物尺寸。',
        '暂移一个贴片元件，保持焊盘接线并核对新间距。',restriction,{other})
    }
    if(!/^C\d/i.test(c.ref)||pins.length!==2||!pins.some(p=>/^(A|D|P)?GND$/i.test(p.net)))return
    const cap=pins.find(p=>/^(?:VCC|VDD|VDDA|AVDD|DVDD|\+?\d+V\d*)$/i.test(p.net))
    if(!cap)return
    const chips=icPins.filter(p=>sameNet(cap,p))
    if(!chips.length)return
    const pin=chips.reduce((a,z)=>dist(cap,a)<dist(cap,z)?a:z)
    const distance=dist(cap,pin)
    if(distance<=BYPASS+EPS)return
    const ambiguous=chips.length!==1||pin.layer!==cap.layer?'有多个潜在供电脚或需换层，请先指定目标':
      typeof c.value!=='string'||!/^(?:100\s*n|0?\.1\s*[uμµ])f?$/i.test(c.value.trim())?'请先确认电容取值与用途':null
    add('decoupling','component',i,'去耦距离复核',distance,BYPASS,
      c.ref+' 距同网 '+pin.ref+'.'+pin.num+' 约 '+mm(distance)+'，需复核旁路电流回路。',
      '布局建议 · 供电焊盘中心距 3 mm，仅作筛查。实际回流和容值按器件手册核对。',
      '确认用途后向供电脚靠拢，保持供电和地线连接。',restriction||ambiguous,{cap,pin})
  })
}

// Rewrite direct children only. Keep existing UUIDs, nets, layers, locks,
// arbitrary attributes and untouched records, including same-net siblings.
function writeCopper(ctx,edit){
  const {b,kicad}=ctx,{tracks,via,text=ctx.text}=edit
  const x=u=>u+b.origin.x,y=v=>v+b.origin.y
  if(kicad){
    let t=0,v=0
    return forms(text,(raw,type)=>{
      if(type==='via'&&v++===via?.index)return forms(raw,(field,key)=>{
        if(key==='size')return '(size '+via.w+')'
        if(key==='at')return '(at '+round(x(via.x))+' '+round(y(via.y))+')'
        return field
      })
      if(type!=='segment')return raw
      const next=tracks.get(b.tracks[t++])
      if(!next)return raw
      return next.map((p,j)=>forms(raw,(field,key)=>{
        if(key==='width')return '(width '+p.width+')'
        if(key==='start')return '(start '+round(x(p.x1))+' '+round(y(p.y1))+')'
        if(key==='end')return '(end '+round(x(p.x2))+' '+round(y(p.y2))+')'
        if(j&&['uuid','tstamp'].includes(key))return ''
        return field
      })).join('\n')
    })
  }
  const mil=n=>round(n/.0254)
  const replacements=new Map([...tracks].map(([t,paths])=>[t.index,paths]))
  const extras=[]
  let ticket=0
  if([...tracks.values()].some(paths=>paths.length>1)){
    for(const m of text.matchAll(/"ticket"\s*:\s*(\d+)/g))ticket=Math.max(ticket,+m[1])
  }
  const result=transformEpcb(text,({type,id,index,data})=>{
    if(type==='VIA'&&via&&index===b.vias[via.index].index){
      if(data.groupId)throw Error('分组过孔不能单独修改')
      return {...data,centerX:mil(x(via.x)),centerY:mil(-y(via.y)),viaDiameter:mil(via.w)}
    }
    const paths=replacements.get(index)
    if(type!=='LINE'||!paths)return
    if(data.groupId)throw Error('分组走线不能单独修改')
    const lineData=p=>({...data,startX:mil(x(p.x1)),startY:mil(-y(p.y1)),endX:mil(x(p.x2)),endY:mil(-y(p.y2)),width:mil(p.width)})
    for(const part of paths.slice(1)){
      const header={type,id:sha256(id+'-'+ ++ticket).slice(0,16),ticket}
      extras.push(JSON.stringify(header)+'||'+JSON.stringify(lineData(part)))
    }
    return lineData(paths[0])
  })
  if(!extras.length)return result
  return result.trimEnd()+(result.trimEnd().endsWith('|')?'':'|')+'\n'+extras.join('|\n')+'|\n'
}

const describe=t=>position(end(t,1))+' → '+position(end(t,2))+' · '+mm(t.width)
const equivalent=(a,b,keys)=>keys.every(key=>typeof a[key]==='number'?Math.abs(a[key]-b[key])<EPS:a[key]===b[key])
const trackKeys=['x1','y1','x2','y2','layer','net','width','locked']
// Equal net labels alone cannot detect a broken tee or a lost pad contact.
// Compare contacts with the original object identities, even if one trace
// was split into several bends. Never infer a new connection from a pour.
function verifyContacts(b,next,tracks,via,component){
  const replacements=new Map(tracks)
  if(via)replacements.set(b.vias[via.index],[next.vias[via.index]])
  if(component)b.pads.forEach((p,i)=>{
    if(p.ref===component.ref)replacements.set(p,[next.pads[i]])
  })
  const all=[...b.tracks,...b.vias,...b.pads]
  function touching(a,z){
    if(line(a))return clearance(a,z)<=EPS
    if(line(z))return clearance(z,a)<=EPS
    if(a.round)return clearance(disk(a),z)<=EPS
    if(z.round)return clearance(disk(z),a)<=EPS
    return overlaps(box(a),box(z))
  }
  for(const [source,paths] of replacements){
    for(const o of all){
      if(source===o||!sameNet(source,o)||!onLayer(source,o))continue
      const counterparts=replacements.get(o)??[o]
      if(touching(source,o)&&!paths.some(a=>counterparts.some(z=>touching(a,z))))
        throw Error('调整会丢失已有焊盘、过孔或分支连接')
    }
  }
}
function checkCandidate(ctx,edit){
  const {b,outline}=ctx,{tracks,via,component}=edit
  const text=writeCopper(ctx,edit),next=ctx.parse(text)
  const expected=[],extras=[],changes=[],nets=new Set()
  for(const t of b.tracks){
    const paths=tracks.get(t)
    if(!paths){expected.push(t);continue}
    if(!t.net||t.locked||!['TOP','BOTTOM'].includes(t.layer))throw Error('涉及锁定、无网或内层走线')
    nets.add(t.net)
    changes.push({label:t.net+' · '+t.layer+' · 线段 '+(expected.length+1),before:describe(t),after:paths.map(describe).join(' / ')})
    expected.push(paths[0])
    ;(ctx.kicad?expected:extras).push(...paths.slice(1))
  }
  expected.push(...extras)
  if(expected.length!==next.tracks.length||expected.some((p,i)=>!equivalent(p,next.tracks[i],trackKeys)))
    throw Error('走线回读不一致')
  if(via){
    const old=b.vias[via.index]
    if(old.locked||!old.net)throw Error('过孔已锁定或无网络')
    nets.add(via.net)
    changes.push({label:via.net+' · 过孔 '+(via.index+1),before:position(old)+' · 外径 '+mm(old.w),after:position(via)+' · 外径 '+mm(via.w)})
  }
  if(next.vias.length!==b.vias.length||b.vias.some((v,i)=>!equivalent(i===via?.index?via:v,next.vias[i],['x','y','w','drill','locked','net'])))
    throw Error('过孔回读不一致')
  if(component)changes.unshift({label:component.ref,before:position(component),after:position(next.components.find(c=>c.ref===component.ref))})
  const integrity=checkBoardInvariants(b,next,{scope:{nets:[...nets]},allowedMoveRefs:component?[component.ref]:[]})
  if(!integrity.ok)throw Error(integrity.violations[0].detail)
  verifyContacts(b,next,tracks,via,component)
  if(component){
    for(const moved of [...next.components,...next.pads].filter(p=>p.ref===component.ref))
      if(edgeGap(outline,moved)<EDGE-EPS)throw Error('移动后器件或焊盘距板边、开槽不足')
  }
  const obstacles=[...next.pads,...next.holes,...next.vias,...next.tracks]
  if(ctx.keepouts.length){
    const touched=[...tracks.keys(),...[...tracks.values()].flat()]
    if(via)touched.push(b.vias[via.index],via)
    if(component)for(const board of [b,next])
      touched.push(...[...board.components,...board.pads].filter(o=>o.ref===component.ref))
    if(touched.some(p=>ctx.keepouts.some(area=>overlaps(extent(p),area))))throw Error('候选路径进入禁布区或其安全余量')
  }
  for(const t of [...tracks.values()].flat().concat(via?[{...disk(via),net:via.net,layer:'ALL'}]:[])){
    if(edgeGap(outline,t)<EDGE-EPS)throw Error('板边铜距不足')
    if(obstacles.some(o=>onLayer(t,o)&&!sameNet(t,o)&&clearance(t,o)<ctx.minGap-EPS))throw Error('与邻线、孔或焊盘的铜距不足')
  }
  if(text===ctx.text||!changes.length)throw Error('没有有效改动')
  return {text,changes}
}

// Bounded local paths. Keep the two original connection points unless the
// preview explicitly lists the incident traces and their shared new joint.
const shift=(p,dx,dy)=>({...p,x:round(p.x+dx),y:round(p.y+dy)})
function segments(t,points){
  const result=[]
  for(let i=1;i<points.length;i++){
    const a=points[i-1],z=points[i]
    if(!near(a,z))result.push({...t,x1:a.x,y1:a.y,x2:z.x,y2:z.y})
  }
  if(!result.length)throw Error('调整后走线端点重合')
  return result
}
function bend(a,z,reverse=false){
  const x=z.x-a.x,y=z.y-a.y,d=Math.min(Math.abs(x),Math.abs(y))
  if(d<EPS||Math.abs(Math.abs(x)-Math.abs(y))<EPS)return []
  const m=reverse?-d:d
  return [shift(reverse?z:a,Math.sign(x)*m,Math.sign(y)*m)]
}
const offsets=[.15,.3,.5,.8,1.2,2,3]
const directions=[[0,-1],[0,1],[-1,0],[1,0]]
function* alternatives(t){
  const a=end(t,1),z=end(t,2)
  for(const reverse of [false,true]){
    const middle=bend(a,z,reverse)
    if(middle.length)yield segments(t,[a,...middle,z])
  }
  const vertical=Math.abs(z.y-a.y)>Math.abs(z.x-a.x)
  const u=vertical?'y':'x',v=vertical?'x':'y'
  for(const gap of offsets)for(const sign of [1,-1]){
    const lane=round((sign>0?Math.max(a[v],z[v]):Math.min(a[v],z[v]))+gap*sign)
    const d=Math.sign(z[u]-a[u])
    if(Math.abs(lane-a[v])+Math.abs(lane-z[v])>Math.abs(z[u]-a[u])+EPS)continue
    const p={ [u]:round(a[u]+Math.abs(lane-a[v])*d),[v]:lane }
    const q={ [u]:round(z[u]-Math.abs(lane-z[v])*d),[v]:lane }
    yield segments(t,[a,p,q,z])
  }
}
function attached(b,anchors,except,jlcPad=false){
  const joints=new Map()
  for(const p of anchors){
    const hits=[]
    for(const t of b.tracks){
      if(t===except||!onLayer(t,p)||!sameNet(t,p)||clearance(t,p)>EPS)continue
      const k=[1,2].find(i=>jlcPad?
        Math.abs(t['x'+i]-p.x)<.000053&&Math.abs(t['y'+i]-p.y)<.000053:near(end(t,i),p))
      if(!k)throw Error('存在偏心或穿过焊盘的接线，请先明确接点')
      if(t.locked||!['TOP','BOTTOM'].includes(t.layer))throw Error('跟线会涉及锁定或内层走线')
      hits.push([t,k])
    }
    if(!hits.length)throw Error('缺少可确认的接线端点，不能自动移位')
    joints.set(p,hits)
  }
  return joints
}
function follow(joints,dx,dy,reverse){
  const tracks=new Map()
  for(const [p,hits] of joints){
    for(const [t,i] of hits){
      if(tracks.has(t))throw Error('多个移动目标共享同一线段')
      const a=i===1?shift(p,dx,dy):end(t,1)
      const z=i===2?shift(p,dx,dy):end(t,2)
      tracks.set(t,segments(t,[a,...bend(a,z,reverse),z]))
    }
  }
  return tracks
}
function* shifts(){
  for(const d of offsets)for(const [u,v] of directions)yield [u*d,v*d]
}
function trackRepair(ctx,t,kind){
  const candidate=kind==='width'?{...t,width:Math.max(.15,ctx.minWidth)}:t
  let failure
  const attempt=tracks=>{
    try{return checkCandidate(ctx,{tracks})}
    catch(e){failure=e}
  }
  if(kind==='width'){
    const wider=attempt(new Map([[t,[candidate]]]))
    if(wider)return wider
  }
  const a=end(t,1),z=end(t,2)
  const anchors=[a,z].map(p=>({...p,w:t.width,h:t.width,round:true,layer:t.layer,net:t.net}))
  if(anchors.some(p=>edgeGap(ctx.outline,p)<EDGE-EPS)){
    if(kind!=='edge')throw Error('线段端点离板边过近，请先处理板边距离')
    // Only a free corner on each side may be translated. A fixed pad, via
    // or branching joint needs a separate placement decision.
    const joints=attached(ctx.b,anchors,t)
    if([...joints.values()].some(hits=>hits.length!==1)||
      [...ctx.b.pads,...ctx.b.vias].some(p=>onLayer(t,p)&&anchors.some(q=>clearance(disk(q),p)<=EPS)))
      throw Error('板边线段连接固定焊盘、过孔或分支，无法单独内移')
    for(const [dx,dy] of shifts()){
      const moved=segments(t,[shift(a,dx,dy),shift(z,dx,dy)])
      if(edgeGap(ctx.outline,moved[0])<EDGE-EPS)continue
      for(const reverse of [false,true]){
        const tracks=follow(joints,dx,dy,reverse)
        tracks.set(t,moved)
        const found=attempt(tracks)
        if(found)return found
      }
    }
  }else for(const paths of alternatives(candidate)){
    const found=attempt(new Map([[t,paths]]))
    if(found)return found
  }
  throw failure??Error('局部空间不足，请调整固定接点或扩大可布区域')
}
function viaRepair(ctx,item){
  const index=item.finding.target.index
  const via={...ctx.b.vias[index],index}
  if(!item.moveVia){
    const size=round(via.drill+2*RING)
    return checkCandidate(ctx,{tracks:new Map(),via:{...via,w:size,h:size}})
  }
  const joints=attached(ctx.b,[via])
  if(new Set(joints.get(via).map(([t])=>t.layer)).size!==2)
    throw Error('需要核实过孔在顶底层的原接点')
  let failure
  for(const [dx,dy] of shifts())for(const reverse of [false,true]){
    try{return checkCandidate(ctx,{tracks:follow(joints,dx,dy,reverse),via:shift(via,dx,dy)})}
    catch(e){failure=e}
  }
  throw failure
}
async function moveRepair(ctx,item,options){
  const component=ctx.b.components[item.finding.target.index]
  const pins=ctx.b.pads.filter(p=>p.ref===component.ref)
  // JLC's routed coordinates round to 0.0001 mm before mil serialization.
  // Match a half-step per axis only for these pad centers. Existing copper
  // contact, branch, lock, clearance and post-move checks still apply.
  const joints=attached(ctx.b,pins,null,!ctx.kicad)
  const positions=item.pin?[1.75,2.25,2.9].flatMap(r=>directions.map(([u,v])=>[
    round(item.pin.x+u*r-item.cap.x),round(item.pin.y+v*r-item.cap.y)
  ])).sort(([x,y],[s,t])=>Math.hypot(x,y)-Math.hypot(s,t)):shifts()
  let failure
  for(const [dx,dy] of positions){
    try{
      const {text}=await applyComponentMove(ctx.text,{ref:component.ref,dxMm:dx,dyMm:dy},
        {name:ctx.name,library:options.library,clearanceMm:Math.max(.15,ctx.minGap),scope:{refs:[component.ref]},signal:options.signal})
      for(const reverse of [false,true]){
        try{return checkCandidate(ctx,{text,component,tracks:follow(joints,dx,dy,reverse)})}
        catch(e){failure=e}
      }
    }catch(e){failure=e}
    options.signal?.throwIfAborted()
  }
  throw failure??Error('未找到可以保留原连接的器件位置')
}

export async function previewMentor(text,name,findingId,options={}){
  const ctx=readBoard(text,name,options)
  const item=ctx.findings.find(f=>f.finding.id===findingId)
  if(!item)throw Error('发现已失效，请重新检查')
  const {target,kind,blockedReason}=item.finding
  if(blockedReason)throw Error(blockedReason)
  if(target.type==='track')return trackRepair(ctx,ctx.b.tracks[target.index],kind)
  if(target.type==='via')return viaRepair(ctx,item)
  if(target.type==='component')return moveRepair(ctx,item,options)
  throw Error('未找到安全调整方案')
}
