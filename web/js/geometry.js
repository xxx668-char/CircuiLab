export function edges({x1,y1,x2,y2}) {
  return [{x1,y1,x2,y2:y1},{x1:x2,y1,x2,y2},{x1,y1:y2,x2,y2},{x1,y1,x2:x1,y2}]
}
export function box(p) {
  const a=(p.angle||0)*Math.PI/180,c=Math.abs(Math.cos(a)),s=Math.abs(Math.sin(a))
  const w=(p.w*c+p.h*s)/2,h=(p.h*c+p.w*s)/2
  return {x1:p.x-w,y1:p.y-h,x2:p.x+w,y2:p.y+h}
}
export const overlaps=(a,b)=>a.x1<=b.x2&&a.x2>=b.x1&&a.y1<=b.y2&&a.y2>=b.y1
export function pointDistance(x,y,t) {
  const dx=t.x2-t.x1,dy=t.y2-t.y1
  const r=Math.max(0,Math.min(1,((x-t.x1)*dx+(y-t.y1)*dy)/(dx*dx+dy*dy||1)))
  return Math.hypot(x-t.x1-r*dx,y-t.y1-r*dy)
}
export function distance(a,b) {
  const ax=a.x2-a.x1,ay=a.y2-a.y1,bx=b.x2-b.x1,by=b.y2-b.y1
  const dx=b.x1-a.x1,dy=b.y1-a.y1,d=ax*by-ay*bx
  if(d) {
    const u=(dx*by-dy*bx)/d,v=(dx*ay-dy*ax)/d
    if(u>=0&&u<=1&&v>=0&&v<=1)return 0
  }
  return Math.min(pointDistance(a.x1,a.y1,b),pointDistance(a.x2,a.y2,b),pointDistance(b.x1,b.y1,a),pointDistance(b.x2,b.y2,a))
}
function lineBox(t,b) {
  if(t.x1>=b.x1&&t.x1<=b.x2&&t.y1>=b.y1&&t.y1<=b.y2)return 0
  return Math.min(...edges(b).map(e=>distance(t,e)))
}
export function clearance(t,p) {
  if('x1' in p)return distance(t,p)-(t.width+p.width)/2
  if(p.round&&p.w===p.h)return pointDistance(p.x,p.y,t)-(p.w+t.width)/2
  const a=-(p.angle||0)*Math.PI/180,c=Math.cos(a),s=Math.sin(a)
  const transform=(x,y)=>[(x-p.x)*c-(y-p.y)*s,(x-p.x)*s+(y-p.y)*c]
  const [x1,y1]=transform(t.x1,t.y1),[x2,y2]=transform(t.x2,t.y2)
  return lineBox({x1,y1,x2,y2},{x1:-p.w/2,y1:-p.h/2,x2:p.w/2,y2:p.h/2})-t.width/2
}
export function inBox(o,b) {
  if(!b)return true
  if('x1' in o)return lineBox(o,b)<=o.width/2
  if(!overlaps(box(o),b))return false
  if(o.round&&o.w===o.h)return Math.hypot(Math.max(0,b.x1-o.x,o.x-b.x2),Math.max(0,b.y1-o.y,o.y-b.y2))<=o.w/2
  if(!o.angle)return true
  return edges(b).some(t=>clearance({...t,width:0},o)<=0)||(o.x>=b.x1&&o.x<=b.x2&&o.y>=b.y1&&o.y<=b.y2)
}
export function selectBox(board,bboxMm) {
  const filter=o=>inBox(o,bboxMm)
  const pads=board.pads.filter(filter), tracks=board.tracks.filter(filter)
  return {bboxMm,components:board.components.filter(filter).map(o=>o.ref),
    nets:[...new Set([...pads,...tracks,...board.vias.filter(filter)].map(o=>o.net).filter(Boolean))],
    trackCount:tracks.length,padCount:pads.length}
}
