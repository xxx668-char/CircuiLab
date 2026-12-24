// Preview coordinates are centred in mm, +Y upwards, like the layout engine.
// Guesses may guide placement, but never establish mechanical clearances.
const sides=['left','right','bottom','top']
const valid=n=>Number.isFinite(n)&&n>0
const snap=x=>Math.round(x*20)/20
function extent(item){
  const pads=item?.previewPads||[]
  const measured=valid(item?.bodyWidthMm)&&valid(item?.bodyHeightMm)
  if(measured)return [item.bodyWidthMm,item.bodyHeightMm,item.sizeSource||'unknown']
  if(!pads.length||!pads.every(p=>valid(p.w)&&valid(p.h)&&Number.isFinite(p.x+p.y)))return [0,0,'unknown']
  return [2*Math.max(...pads.map(p=>Math.abs(p.x)+p.w/2)),2*Math.max(...pads.map(p=>Math.abs(p.y)+p.h/2)),'pads']
}
export function overview(prepared){
  const {design:d,catalogPreview:catalog}=prepared
  if(!d?.parts?.length||prepared.backend!=='JLCEDA')return
  const {width,height}=d
  const parts=d.parts.map(c=>{
    const item=catalog?.find(p=>p.ref===c.ref)
    const [w,h,source]=extent(item)
    return {ref:c.ref,group:c.group,edge:c.edge,connector:!!c.edge||/^(?:J|P|CN)\d/.test(c.ref),
      x:c.x,y:c.y,w,h,source,rotation:c.rotation||0,mode:c.userPlacement?.mode,
      protected:!!(d.moduleFit||((c.fixed||c.locked)&&!c.userPlacement)),
      auto:c.autoCoord&&!c.userPlacement}
  })
  const scaled=parts.every(p=>p.source==='library')
  const groups=[...parts].sort((a,b)=>String(a.group).localeCompare(String(b.group))||a.ref.localeCompare(b.ref,'en',{numeric:true}))
  const interior=groups.filter(p=>p.auto&&!sides.includes(p.edge))
  const columns=Math.max(1,Math.min(interior.length,Math.ceil(Math.sqrt(interior.length*width/height))))
  const rows=Math.ceil(interior.length/columns)
  const margin=groups.some(p=>sides.includes(p.edge)) ? .12 : 0
  const slots=[]
  for(let i=0;i<groups.length;i++){
    const p=groups[i]
    if(p.auto){
      const slot=interior.indexOf(p)
      if(slot>=0){
        p.x=snap(width*(1-2*margin)*((slot%columns+.5)/columns-.5))
        p.y=snap(height*(1-2*margin)*(.5-(Math.floor(slot/columns)+.5)/rows))
      }else{
        const a=groups.filter(q=>q.edge===p.edge),t=(a.indexOf(p)+1)/(a.length+1)-.5
        if(['left','right'].includes(p.edge)){p.x=(p.edge==='left'?-1:1)*(width-p.w)/2;p.y=snap(t*height)}
        else {p.y=(p.edge==='bottom'?-1:1)*(height-p.h)/2;p.x=snap(t*width)}
      }
    }
    const [w,h]=p.rotation%180?[p.h,p.w]:[p.w,p.h]
    p.outside=Math.abs(p.x)+w/2>width/2||Math.abs(p.y)+h/2>height/2
    for(const other of slots)if(Math.abs(other.p.x-p.x)<(w+other.w)/2&&Math.abs(other.p.y-p.y)<(h+other.h)/2)p.overlap=other.p.overlap=true
    slots.push({p,w,h})
  }
  return {width,height,scaled,fixed:!!d.fixedSize,parts}
}
export function applyPlacement(prepared,move){
  const preview=overview(prepared),p=preview?.parts.find(p=>p.ref===move?.ref)
  if(!p||p.protected)throw Error('器件不存在或受机械约束保护')
  const {ref,x,y,mode,rotation}=move
  if(!['lock','prefer','edge'].includes(mode)||![x,y,rotation].every(Number.isFinite)||rotation%90||
     rotation<0||rotation>=360||Math.abs(x)>preview.width/2||Math.abs(y)>preview.height/2)
    throw Error('无效位置、角度或约束')
  if(mode==='edge'?!p.connector:mode==='prefer'&&p.connector)throw Error('接口应指定板边')
  const c=prepared.design.parts.find(c=>c.ref===ref)
  if(mode==='lock'&&p.source!=='library')throw Error('缺少可核对的封装外形，暂不能精确锁定')
  if(c.keepRotation&&!c.userPlacement&&rotation!==c.rotation)throw Error('原方向受保护')
  const {width,height}=preview
  const edge=sides[[x+width/2,width/2-x,y+height/2,height/2-y].map((n,i)=>[n,i]).sort((a,b)=>a[0]-b[0])[0][1]]
  const hint={ref,x:snap(x),y:snap(y),rotation,mode,part:c.part,footprint:c.footprint}
  if(mode==='edge')hint.edge=edge
  if(mode==='lock')Object.assign(hint,{width,height})
  attachPlacement(c,hint,prepared.design)
  return hint
}
export function attachPlacement(c,hint,d){
  if(!c||c.part!==hint.part||c.footprint!==hint.footprint||d.moduleFit||((c.fixed||c.locked)&&!c.userPlacement))
    throw Error(hint.ref+' 的封装或机械约束已改变，请重新定位')
  if(hint.mode==='lock'&&(hint.width!==d.width||hint.height!==d.height))throw Error('板框变化，请重新核对锁定位置')
  const {x,y,mode,rotation}=hint
  if(Math.abs(x)>d.width/2||Math.abs(y)>d.height/2)throw Error(hint.ref+' 不在板框内')
  Object.assign(c,{x,y,rotation,autoCoord:false,userPlacement:hint,fixed:mode==='lock',
    keepRotation:mode==='lock'||!!c.keepRotation,autoRotation:false,edge:hint.edge})
}


// A port-only instruction is deterministic and never reassigns pins.
export function movePort(prepared,note){
  const match=note.trim().match(/^(?:请|帮我|将|把|\s)*((?:J|P|CN)\d+)\s*(?:移到|挪到|放到|改到|放在|移动到)(?:板子?|PCB)?([左右上下])(?:边|端|侧)?[。！!\s]*$/i)
  if(!match)return
  if(prepared.backend!=='JLCEDA'||prepared.design?.reviewedPlacement)throw Error('请在原布局接手修改')
  const next=structuredClone(prepared)
  const part=next.design.parts.find(c=>c.ref===match[1].toUpperCase())
  if(!part||part.fixed||part.locked||part.userPlacement?.mode==='lock')throw Error('接口不存在或已锁定')
  const edge=({左:'left',右:'right',上:'top',下:'bottom'})[match[2]]
  if(part.edge===edge)throw Error(part.ref+' 已在指定板边')
  const {width,height}=next.design
  const x=edge==='left'?-width/2:edge==='right'?width/2:0
  const y=edge==='bottom'?-height/2:edge==='top'?height/2:0
  applyPlacement(next,{ref:part.ref,x,y,mode:'edge',rotation:part.rotation||0})
  next.plan.layoutPolicy='compare'
  return next
}
