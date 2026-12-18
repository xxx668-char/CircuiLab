import {clearance,pointDistance} from './geometry.js'
const at=(a,b)=>Math.hypot(a.x-b.x,a.y-b.y)<.001
const end=(t,i)=>({x:t['x'+i],y:t['y'+i]})
function elbow(a,b){
  const dx=b.x-a.x,dy=b.y-a.y,m=Math.min(Math.abs(dx),Math.abs(dy))
  return {x:a.x+Math.sign(dx)*m,y:a.y+Math.sign(dy)*m}
}
function segments(points,t){
  return points.slice(1).flatMap((b,i)=>{
    const a=points[i]
    return at(a,b)?[]:[{x1:a.x,y1:a.y,x2:b.x,y2:b.y,width:t.width,net:t.net,layer:t.layer}]
  })
}
function jog(t,dx,dy){
  const a=end(t,1),b=end(t,2),h=a.y===b.y
  if(!h&&a.x!==b.x)throw Error('仅支持平移水平或垂直线段')
  const d=h?dy:dx,u=h?'x':'y',v=h?'y':'x',run=Math.sign(b[u]-a[u])*Math.abs(d)
  if(!d||Math.abs(run)*2>=Math.abs(b[u]-a[u]))throw Error('移动距离超出可用长度')
  return segments([a,{[u]:a[u]+run,[v]:a[v]+d},{[u]:b[u]-run,[v]:b[v]+d},b],t)
}
export function planCopper(b,op){
  const {kind,index,dx=0,dy=0}=op
  if(b.estimatedBounds||![dx,dy].every(Number.isFinite))throw Error('板框或位移无效')
  const edits=new Map(),vias=[]
  const edit=(t,paths)=>{
    if(!t?.net||t.locked||!['TOP','BOTTOM'].includes(t.layer))throw Error('不能移动锁定、无网或内层走线')
    for(const p of [...b.pads,...b.vias])if(p.net===t.net&&pointDistance(p.x,p.y,t)<.001&&!at(p,end(t,1))&&!at(p,end(t,2)))throw Error('线段中间存在连接')
    for(const q of b.tracks)if(q!==t&&q.net===t.net&&q.layer===t.layer&&[1,2].some(i=>{const p=end(q,i);return pointDistance(p.x,p.y,t)<.001&&!at(p,end(t,1))&&!at(p,end(t,2))}))throw Error('存在分支连接')
    edits.set(t.index,paths)
  }
  if(kind==='wire'){
    const a=b.pads[index],z=b.pads[op.to],w=op.width??.2
    if(!a?.net||a.net!==z?.net||a===z||!Number.isFinite(w)||w<.12||w>3)throw Error('请连接同网的两个不同焊盘')
    const layer=a.layer==='ALL'?(z.layer==='BOTTOM'?'BOTTOM':'TOP'):a.layer
    if(!['TOP','BOTTOM'].includes(layer))throw Error('不支持内层起线')
    const t={net:a.net,layer,width:w}
    if(op.via){
      const {x,y}=op.via
      if(![x,y].every(Number.isFinite))throw Error('过孔位置无效')
      const other=layer==='TOP'?'BOTTOM':'TOP'
      if(![other,'ALL'].includes(z.layer))throw Error('换层后与目标焊盘不匹配')
      vias.push({x,y,net:t.net,diam:.65,hole:.3})
      edits.set(-1,[...segments([a,elbow(a,op.via),op.via],t),...segments([op.via,elbow(op.via,z),z],{...t,layer:other})])
    }else{
      if(![layer,'ALL'].includes(z.layer))throw Error('请按 V 放置换层过孔')
      edits.set(-1,segments([a,elbow(a,z),z],t))
    }
  }else if(kind==='via'){
    const v=b.vias[index]
    if(!v?.net||v.locked||!v.drill||!v.w)throw Error('不能移动该过孔')
    const p={x:v.x+dx,y:v.y+dy,net:v.net,diam:v.w,hole:v.drill}
    for(const t of b.tracks)if(t.net===v.net&&pointDistance(v.x,v.y,t)<.001){
      const a=end(t,1),z=end(t,2)
      if(!at(a,v)&&!at(z,v))throw Error('过孔穿过线段中部')
      const fixed=at(a,v)?z:a
      edit(t,segments([fixed,elbow(fixed,p),p],t))
    }
    if(!edits.size)throw Error('仅可移动已接走线的通孔')
    vias.push(p)
  }else if(kind==='track'){
    const t=b.tracks[index]
    if(!t)throw Error('请选择走线')
    edit(t,jog(t,dx,dy))
    if(op.shove)for(const q of b.tracks){
      if(q.net===t.net||q.layer!==t.layer||!edits.get(t.index).some(s=>clearance(s,q)<.2))continue
      if(edits.size>3)throw Error('推挤范围过大')
      edit(q,jog(q,dx,dy))
    }
  }else throw Error('未知布线操作')
  const paths=[...edits.values()].flat()
  const obstacles=[...b.pads,...b.holes,...b.vias.filter((v,i)=>kind!=='via'||i!==index),...b.tracks.filter(t=>!edits.has(t.index)),...paths]
  for(const t of [...paths,...vias.map(v=>({x1:v.x,y1:v.y,x2:v.x,y2:v.y,width:v.diam,layer:'ALL',net:v.net}))]){
    for(const i of [1,2]){
      const {x,y}=end(t,i)
      if(!(Math.min(x,y,b.width-x,b.height-y)>=.35+t.width/2))throw Error('板边余量不足')
    }
    if(obstacles.some(o=>o.layer===t.layer||!o.layer||o.layer==='ALL'||t.layer==='ALL'? (o.net!==t.net||t.layer==='ALL'&&!('x1' in o))&&clearance(t,o)<.18:false))throw Error('铜距或孔距不足')
  }
  return {paths,vias,ids:[...edits.keys()].filter(n=>n>=0),via:kind==='via'?index:null}
}
