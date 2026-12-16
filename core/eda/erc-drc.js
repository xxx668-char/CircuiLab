import {box,overlaps,clearance,inBox} from '../../web/js/geometry.js'
export function scoped(board,scope={}) {
  const {nets,refs,bboxMm}=scope
  const related=new Set(board.pads.filter(p=>refs?.includes(p.ref)).map(p=>p.net).filter(Boolean))
  return o=>inBox(o,bboxMm)&&(!nets?.length||nets.includes(o.net))&&(!refs?.length||refs.includes(o.ref)||related.has(o.net))
}
export function analyzeBoardScope(board,scope={},rules={}){
  scope??={}
  const accept=scoped(board,scope)
  const tracks=board.tracks.filter(accept),pads=board.pads.filter(accept)
  const refs=new Set(pads.map(p=>p.ref))
  const components=board.components.filter(c=>inBox(c,scope.bboxMm)&&
    (scope.refs?.length?scope.refs.includes(c.ref):!scope.nets?.length||refs.has(c.ref)))
  const selected=new Set([...pads,...tracks])
  const widths=new Map(),layers={},issues=[],counts={},pins=new Map()
  let minClearance=null,powerLength=0
  function flag(type,item,other,gap) {
    counts[type]=(counts[type]||0)+1
    if(issues.length<100)issues.push({type,target:item.net||item.ref,other:other?.net||other?.ref,
      x:item.x??item.x1,y:item.y??item.y1,clearance:gap})
  }
  for(const p of board.pads)if(p.net)pins.set(p.net,(pins.get(p.net)||0)+1)
  const names=new Set([...pads,...tracks].map(o=>o.net).filter(Boolean))
  if(!scope.bboxMm&&!scope.refs?.length)for(const n of scope.nets?.length?scope.nets:board.nets)names.add(n)
  for(const n of names)if(!(pins.get(n)>1))flag(pins.has(n)?'单引脚网络':'缺少焊盘',{net:n})
  for(const p of pads)if(!p.net)flag('未连接焊盘',p)
  for(const t of tracks){
    const metric=widths.get(t.net)||{min:Infinity,max:0,length:0,count:0}
    const len=Math.hypot(t.x2-t.x1,t.y2-t.y1)
    metric.min=Math.min(metric.min,t.width);metric.max=Math.max(metric.max,t.width)
    metric.length+=len;metric.count++
    widths.set(t.net,metric)
    layers[t.layer]=(layers[t.layer]||0)+len*t.width
    if(/GND|VCC|VDD|VIN|\dV/i.test(t.net))powerLength+=len
    if(t.width<(rules.width??.12))flag('线宽不足',t)
  }
  // X sweep with an expanding search bound until the first candidate is found.
  const items=[...board.tracks,...board.pads].map(o=>({o,...('x1' in o?{
    x1:Math.min(o.x1,o.x2)-o.width/2,x2:Math.max(o.x1,o.x2)+o.width/2,
    y1:Math.min(o.y1,o.y2)-o.width/2,y2:Math.max(o.y1,o.y2)+o.width/2}:box(o))})).sort((a,b)=>a.x1-b.x1)
  const limit=rules.clearance??.15
  for(let i=0;i<items.length;i++){
    const a=items[i]
    for(let j=i+1;j<items.length;j++){
      const b=items[j],range=Math.max(limit,minClearance??Infinity)
      if(b.x1>a.x2+range)break
      if(a.y1>b.y2+range||b.y1>a.y2+range)continue
      const t='x1' in a.o?a.o:b.o,p=t===a.o?b.o:a.o
      if(!('x1' in t)||(!selected.has(t)&&!selected.has(p))||t.net&&t.net===p.net||t.layer!==p.layer&&p.layer!=='ALL')continue
      const gap=clearance(t,p)
      if(minClearance===null||gap<minClearance)minClearance=gap
      if(gap<limit)flag('x1' in p?'线间距不足':'走线与焊盘间距不足',t,p,gap)
    }
  }
  const targets=new Set(components)
  board.components.forEach((c,i)=>{
    for(let j=i+1;j<board.components.length;j++){
      const d=board.components[j]
      if((targets.has(c)||targets.has(d))&&c.layer===d.layer&&overlaps(box(c),box(d)))flag('器件边界重叠',c,d)
    }
  })
  return {trackCount:tracks.length,padCount:pads.length,componentCount:components.length,netCount:names.size,
    widths:Object.fromEntries(widths),copperAreaMm2:layers,powerLength,minClearance,counts,issues,
    issueCount:Object.values(counts).reduce((a,b)=>a+b,0)}
}
