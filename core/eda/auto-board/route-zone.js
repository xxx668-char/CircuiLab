import {edges,distance} from '../../../web/js/geometry.js'

export class GuideError extends Error {
  constructor(message,point=[],code='GUIDE_INVALID'){
    super(message)
    this.code=code
    this.issue={ok:false,code,message,x:point[0],y:point[1]}
  }
}
export const middle=z=>[(z.x1+z.x2)/2,(z.y1+z.y2)/2]
export const inside=([x,y],z)=>x>z.x1&&x<z.x2&&y>z.y1&&y<z.y2
export function normalizeZone(r,{width,height}){
  if(r==null)return
  const {mode='must',layer=0}=r
  const x1=Math.min(r.x1,r.x2),x2=Math.max(r.x1,r.x2),y1=Math.min(r.y1,r.y2),y2=Math.max(r.y1,r.y2)
  if(![r.x1,r.x2,r.y1,r.y2].every(Number.isFinite)||!['must','prefer','avoid'].includes(mode)||
    ![0,1,2].includes(layer)||x2-x1<.2-1e-8||y2-y1<.2-1e-8||
    x1< -width/2||x2>width/2||y1< -height/2||y2>height/2)
    throw new GuideError('通道需在板内，长宽至少 0.2 mm，选择顶层、底层或双层')
  return {mode,layer,x1,x2,y1,y2}
}

// Clip the centre line to the *open* box. A via or point contact never counts.
export function interiorLength({a,b,layer},z){
  if(z.layer&&layer!==z.layer)return 0
  let lo=0,hi=1
  for(const [i,l,h] of [[0,z.x1,z.x2],[1,z.y1,z.y2]]){
    const d=b[i]-a[i]
    if(!d){if(a[i]<=l||a[i]>=h)return 0;continue}
    const t=(l-a[i])/d,u=(h-a[i])/d
    lo=Math.max(lo,Math.min(t,u));hi=Math.min(hi,Math.max(t,u))
  }
  return Math.max(0,hi-lo)*Math.hypot(b[0]-a[0],b[1]-a[1])
}
export function intersectsCopper(p,z){
  if(!p.a){
    return Math.hypot(Math.max(0,z.x1-p.x,p.x-z.x2),Math.max(0,z.y1-p.y,p.y-z.y2))<=p.diam/2+1e-7
  }
  if(z.layer&&p.layer!==z.layer)return false
  const seg={x1:p.a[0],y1:p.a[1],x2:p.b[0],y2:p.b[1]}
  return inside(p.a,z)||inside(p.b,z)||edges(z).some(edge=>distance(seg,edge)<=p.width/2+1e-7)
}
export function zoneCheck({net,paths,vias,zone}){
  if(!zone)return {met:true}
  if(zone.mode==='avoid'){
    const hit=[...paths,...vias].find(p=>intersectsCopper(p,zone))
    if(hit)throw new GuideError(net+' 的'+(hit.a?'走线外缘':'过孔')+'进入禁布范围，请调整路径或选框',hit.a||[hit.x,hit.y],'GUIDE_AVOID')
    return {met:true}
  }
  let length=0,run=0,previous
  for(const p of paths){
    const insideMm=interiorLength(p,zone)
    // Readback can reverse individual primitives. Continue a run only at a
    // shared endpoint inside the zone, on the same face of the board.
    const joins=previous&&previous.layer===p.layer&&[p.a,p.b].some(a=>inside(a,zone)&&
      [previous.a,previous.b].some(b=>a[0]===b[0]&&a[1]===b[1]))
    run=insideMm+(joins?run:0)
    length=Math.max(length,run)
    previous=p
  }
  // Require at least a short continuous portion of real wire. Native readback
  // has finite precision, so grazing a corner cannot serve as a waypoint.
  const met=length>=.05-1e-8
  if(!met&&zone.mode==='must')throw new GuideError(net+' 的指定分支未从选定图层穿过通道，请调整选框或手绘路径',middle(zone),'GUIDE_MISSED')
  return {met,insideMm:+length.toFixed(4)}
}
