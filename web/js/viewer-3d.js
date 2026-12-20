import * as THREE from '/vendor/three/three.module.js'
import {silkStrokes} from './silkscreen-3d.js'

const masks={green:'#0F5C3A',black:'#15181E',blue:'#16468C',white:'#D8DEE6',purple:'#4F2169'}
const gold='#D7AA54',silver='#C8CED3',dark='#151923',alert='#EF4444',cyan='#38BDF8'
const rad=Math.PI/180,clamp=(n,min,max)=>Math.max(min,Math.min(max,n))
const vector=(...args)=>new THREE.Vector3(...args)
const chipSizes={'0402':[1,.5],'0603':[1.6,.8],'0805':[2,1.25],'1206':[3.2,1.6]}

// Join disconnected Edge.Cuts segments in either direction before extrusion.
function contour({outline,center:[cx,cy],width,height}){
  const paths=outline.filter(p=>p.length>1).map(p=>p.slice())
  const same=(a,b)=>Math.hypot(a[0]-b[0],a[1]-b[1])<.001
  let best=[],area=0
  while(paths.length){
    const line=paths.pop()
    while(!same(line[0],line.at(-1))){
      const end=line.at(-1),i=paths.findIndex(p=>same(p[0],end)||same(p.at(-1),end))
      if(i<0)break
      const [next]=paths.splice(i,1)
      if(!same(next[0],end))next.reverse()
      for(let j=1;j<next.length;j++)line.push(next[j])
    }
    const points=line.map(([x,y])=>new THREE.Vector2(x-cx,cy-y))
    const size=Math.abs(THREE.ShapeUtils.area(points))
    if(size>area){best=points;area=size}
  }
  return area?best:[[-1,-1],[1,-1],[1,1],[-1,1]].map(([x,y])=>new THREE.Vector2(x*width/2,y*height/2))
}

// Local package coordinates are in the footprint plane, height outward from the copper.
function buildPackage(c,pads,part,boardThickness){
  const {color,kind,heightMm:t}=c,w=c.w||1,d=c.h||1
  const footprint=[c.footprintLabel,c.footprint].join(' ')
  const namedSize=footprint.match(/\bL(\d+(?:\.\d+)?)-W(\d+(?:\.\d+)?)/i)
  const body=(width,depth,low,high,paint=color,x=0,z=0,shape='box',finish='matte')=>
    part(shape,finish,paint,x,(low+high)/2,z,width,high-low,depth)
  const metal=(a,b,lo,hi,x=0,z=0,paint=silver,shape='box')=>body(a,b,lo,hi,paint,x,z,shape,'metal')
  const angle=(c.angle||0)*rad,cos=Math.cos(angle),sin=Math.sin(angle)
  function local(p){
    const dx=p.x-c.x,dz=p.y-c.y
    return [dx*cos+dz*sin,dz*cos-dx*sin]
  }
  function markPinOne(width,depth,pin){
    if(!pin)return
    const [x,z]=local(pin),size=clamp(Math.min(width,depth)*.11,.35,.9)
    if(x===0||z===0)return
    body(size,size,.985*t,t+.02,'#D2D6DC',Math.sign(x)*width*.32,Math.sign(z)*depth*.32,'round')
  }
  function dualRowLeads(bodyW,bodyD,dipMode=false){
    const locals=pads.map(p=>({p,xz:local(p)}))
    const maxAbsX=Math.max(0,...locals.map(o=>Math.abs(o.xz[0])))
    const maxAbsZ=Math.max(0,...locals.map(o=>Math.abs(o.xz[1])))
    const alongX=maxAbsX>=maxAbsZ
    const half=(alongX?bodyW:bodyD)/2
    for(const {p,xz:[x,z]} of locals){
      const across=alongX?x:z
      if(Math.abs(across)<half*.7)continue
      const side=Math.sign(across)||1
      const rotation=((p.angle||0)-(c.angle||0))*rad
      const landW=Math.abs(p.w*Math.cos(rotation))+Math.abs(p.h*Math.sin(rotation))
      const landD=Math.abs(p.w*Math.sin(rotation))+Math.abs(p.h*Math.cos(rotation))
      const leadW=dipMode?.52:clamp((alongX?landD:landW)*.76,.22,.56)
      const put=(from,to,lo,hi)=>{
        const mid=(from+to)/2*side,len=Math.max(.08,Math.abs(to-from))
        if(alongX)metal(len,leadW,lo,hi,mid,z)
        else metal(leadW,len,lo,hi,x,mid)
      }
      if(dipMode){
        const end=Math.abs(across)
        put(half*.92,end+.12,.38*t,.52*t)
        if(alongX)metal(.46,leadW,-boardThickness-.45,.52*t,end*side,z)
        else metal(leadW,.46,-boardThickness-.45,.52*t,x,end*side)
      }else{
        const toe=Math.max(half+.18,Math.abs(across)+(alongX?landW:landD)*.34)
        const knee=half+Math.max(.12,(toe-half)*.42)
        put(half*.92,knee,.36*t,.5*t)
        put(Math.max(half*.9,knee-.14),knee+.04,.06*t,.5*t)
        put(knee-.08,toe,0,.14*t)
      }
    }
    return alongX
  }
  function dualRowBody(defaultAlongRatio=.68){
    const locals=pads.map(p=>({p,xz:local(p)}))
    const maxAbsX=Math.max(0,...locals.map(o=>Math.abs(o.xz[0])))
    const maxAbsZ=Math.max(0,...locals.map(o=>Math.abs(o.xz[1])))
    const alongX=maxAbsX>=maxAbsZ
    const rowSpanAlong=alongX?Math.max(0,...locals.map(o=>Math.abs(o.xz[0]))):Math.max(0,...locals.map(o=>Math.abs(o.xz[1])))
    const pinSpread=alongX?Math.max(0,...locals.map(o=>Math.abs(o.xz[1]))):Math.max(0,...locals.map(o=>Math.abs(o.xz[0])))
    const nL=namedSize?Number(namedSize[1]):0,nW=namedSize?Number(namedSize[2]):0
    const acrossMax=Math.max(.8,rowSpanAlong*1.58)
    const across=c.bodyWidthMm&&alongX?c.bodyWidthMm:c.bodyHeightMm&&!alongX?c.bodyHeightMm:
      nW?Math.min(nW,acrossMax):Math.max(1.2,rowSpanAlong*2*defaultAlongRatio)
    const length=c.bodyHeightMm&&alongX?c.bodyHeightMm:c.bodyWidthMm&&!alongX?c.bodyWidthMm:
      nL?Math.max(nL,pinSpread*2+1.0):Math.max(pinSpread*2+1.15,alongX?d:w)
    return alongX?[across,length]:[length,across]
  }
  switch(kind){
    case 'micro-b':{
      const width=c.visualWidthMm,depth=c.visualDepthMm,center=.85
      const lip=.22
      metal(width,depth,0,lip,0,center,'#B7C0C7')
      metal(width,depth,t-lip,t,0,center,'#B9C4CE','bevel')
      for(const side of [-1,1]){
        metal(.32,depth,lip,t-lip,side*(width/2-.16),center)
        body(.63,1.02,t,t+.05,'#7A8891',side*width*.26,center+1.2,'bevel')
      }
      body(width-.64,depth*.68,lip,t-lip,'#20252B',0,center-depth*.16)
      body(width*.68,1.45,t*.40,t*.55,'#171D22',0,center+depth*.31)
      for(let i=-2;i<=2;i++)metal(.23,.83,t*.55,t*.58,i*.65,center+depth*.33,gold)
      break
    }
    case 'right-angle-header':{
      body(c.visualWidthMm,c.visualDepthMm,0,t,color,0,1.45,'bevel')
      for(const p of pads){
        if(!p.drill)continue
        const [x,z]=local(p)
        metal(.64,.64,.05,t*.58,x,z,gold)
        metal(.64,8.8,t*.44,t*.70,x,z+4.3,gold)
      }
      break
    }
    case 'tactile-switch':{
      const width=c.visualWidthMm,depth=c.visualDepthMm
      body(width,depth,0,t*.66,color,0,0,'bevel')
      metal(width*.88,depth*.9,t*.66,t*.79,0,0,'#ABB6BA','bevel')
      body(depth*.55,depth*.55,t*.77,t,'#252830',0,0,'round')
      for(const p of pads){const [x,z]=local(p);metal(.77,1.34,.02,.16,x,z)}
      break
    }
    case 'hc49s':{
      const w=c.visualWidthMm,d=c.visualDepthMm
      metal(w,d,.04,t*.24,0,0,'#A7B0B8','stadium')
      metal(w*.97,d*.92,t*.24,t*.88,0,0,'#CAD3D9','stadium')
      metal(w*.96,d*.9,t*.88,t,0,0,'#BBC4CB','stadium')
      break
    }
    case 'mc306':{
      body(c.visualWidthMm,c.visualDepthMm,.1*t,.98*t,color,0,0,'bevel')
      for(const p of pads){
        const [x,z]=local(p)
        metal(.85,.94,0,t*.62,x,z)
      }
      break
    }
    case 'chip-led':{
      const width=c.visualWidthMm,depth=c.visualDepthMm
      body(width,depth,0,t*.46,'#D6CCB4')
      body(width*.64,depth*.88,t*.46,t,color,0,0,'bevel')
      for(const side of [-1,1])metal(width*.16,depth,0,t*.34,side*.42*width)
      break
    }
    case 'usb-c':
      // Open shroud at +Z, with a recessed insulator and contact tongue.
      metal(w,d,0,.09*t)
      metal(w,d,.91*t,.995*t,0,0,'#AEBAC5')
      for(const side of [-1,1]){
        metal(.055*w,d,.09*t,.91*t,side*.4725*w)
        body(w*.13,d*.22,.995*t,t,dark,w*.29*side,-d*.13)
      }
      body(.89*w,.68*d,.09*t,.91*t,'#090C12',0,-.16*d)
      body(.7*w,.3*d,.4*t,.6*t,dark,0,.325*d)
      for(let i=0;i<12;i++)metal(w*.025,d*.23,.6*t,.62*t,(i-5.5)*w*.05,.34*d,gold)
      break
    case 'header':{
      const shroud=/XH|PH2|JST/i.test([footprint,c.device,c.name,c.role].join(' '))
      if(shroud){
        const hw=Math.max(w+1.4,4.8),hd=Math.max(d+2.2,5.0)
        const base=Math.max(1.2,t*.22)
        body(hw,hd,0,base,'#EAE6DC',0,0,'bevel')
        const wall=.55
        body(hw,wall,base,t,'#EAE6DC',0,-hd/2+wall/2)
        body(wall,hd,base,t,'#EAE6DC',-hw/2+wall/2,0)
        body(wall,hd,base,t,'#EAE6DC',hw/2-wall/2,0)
        body(hw*.68,wall,base,t*.85,'#EAE6DC',0,hd/2-wall/2)
        body(hw-wall*2,hd-wall*2,base-.05,base+.06,'#CBC5B8',0,0)
        for(const p of pads){
          const [x,z]=local(p)
          metal(.64,.64,base,t*.82,x,z,silver)
          metal(.64,.64,t*.82,t*.88,x,z,gold,'bevel')
          if(p.drill)metal(.64,.64,-boardThickness-.48,base,x,z,silver)
        }
        break
      }
      const base=Math.max(.15*t,t-5.5)
      body(w,d,0,base,dark,0,0,'bevel')
      const pin=(x,z)=>{
        const tip=Math.min(t-base,.45)
        metal(.64,.64,base,t-tip,x,z,gold)
        metal(.64,.64,t-tip,t,x,z,gold,'bevel')
      }
      if(pads.length){
        for(const p of pads){
          const [x,z]=local(p)
          pin(x,z)
          if(p.drill)metal(.64,.64,-boardThickness-.48,base,x,z,silver)
        }
      }else{
        const nx=clamp(Math.round(w/2.54),1,60),nz=clamp(Math.round(d/2.54),1,6)
        for(let i=0;i<nx;i++)for(let j=0;j<nz;j++)pin((i-(nx-1)/2)*2.54,(j-(nz-1)/2)*2.54)
      }
      if(!c.isBottom&&pads.length===6&&/HEADER-2X3-2D54-ZHICHA/i.test(footprint)){
        const localPads=pads.map(p=>({net:p.net,local:local(p)}))
        const boot=localPads.filter(p=>p.net==='BOOT0'||p.net==='PB2')
        const ground=localPads.filter(p=>p.net==='GND')
        const shunts=boot.map(({local:[x,z]})=>{
          const mate=ground.find(({local:[gx,gz]})=>Math.abs(gz-z)<.05&&Math.abs(Math.abs(gx-x)-2.54)<.05)
          return mate&&[(x+mate.local[0])/2,z]
        })
        // Visualize the usual boot-from-flash configuration for this header.
        if(shunts.length===2&&new Set(boot.map(p=>p.net)).size===2&&shunts.every(Boolean)){
          for(const [x,z] of shunts){
            body(4.8,2.35,base+.08,t+.24,'#DAA735',x,z,'bevel')
            body(2.85,.82,t+.24,t+.26,'#674715',x,z)
            metal(1.96,.46,t+.26,t+.29,x,z,gold)
          }
        }
      }
      break
    }
    case 'qfp':case 'qfn':{
      const qfn=kind==='qfn',ratio=qfn ? .91 : .78
      // Use the molded dimensions when stated by the footprint, leaving the lands outside the body.
      const namedBody=namedSize??footprint.match(/Q(?:FP|FN)[^()]*?[( _-](\d+(?:\.\d+)?)\s*[x×]\s*(\d+(?:\.\d+)?)/i)
      const width=c.bodyWidthMm??(Number(namedBody?.[1])||w*ratio)
      const depth=c.bodyHeightMm??(Number(namedBody?.[2])||d*ratio)
      body(width,depth,.11*t,.99*t,color,0,0,'bevel')
      markPinOne(width,depth,pads.find(p=>String(p.num)==='1'))
      for(const p of pads){
        const [x,z]=local(p),alongX=Math.abs(x)/width>=Math.abs(z)/depth
        const across=alongX?x:z,half=(alongX?width:depth)/2
        if(Math.abs(across)<half*.82)continue  // Exposed thermal pad is underneath.
        const side=Math.sign(across),rotation=((p.angle||0)-(c.angle||0))*rad
        const landWidth=Math.abs(p.w*Math.cos(rotation))+Math.abs(p.h*Math.sin(rotation))
        const landDepth=Math.abs(p.w*Math.sin(rotation))+Math.abs(p.h*Math.cos(rotation))
        const leadWidth=clamp((alongX?landDepth:landWidth)*.78,.12,.48)
        const toe=Math.max(half+.08,Math.abs(across)+(alongX?landWidth:landDepth)*.24)
        const lead=(from,to,lo,hi)=>{
          const middle=(from+to)/2*side,length=to-from
          if(alongX)metal(length,leadWidth,lo,hi,middle,z)
          else metal(leadWidth,length,lo,hi,x,middle)
        }
        if(qfn)lead(half*.86,Math.min(toe,half+.11),0,.1*t)
        else{
          const heel=half+(toe-half)*.4
          lead(half*.96,heel,.12*t,.28*t)
          lead(heel,toe,0,.14*t)
        }
      }
      break
    }
    case 'sot223':case 'sot23':
      body(.86*w,.56*d,.1*t,t)
      metal(.56*w,.32*d,0,.21*t,0,-.34*d)
      for(const i of kind==='sot223'?[-1,0,1]:[-1,1]){
        metal(.13*w,.12*d,.07*t,.43*t,i*.32*w,.31*d)
        metal(.13*w,.18*d,0,.13*t,i*.32*w,.41*d)
      }
      break
    case 'crystal':{
      const width=c.bodyWidthMm??(Number(namedSize?.[1])||w),depth=c.bodyHeightMm??(Number(namedSize?.[2])||d)
      body(width,depth,0,t*.26,dark)
      metal(width,depth,.26*t,.7*t,0,0,'#ABB5C1','bevel')
      metal(.94*width,.92*depth,.7*t,t,0,0,'#DFE5EC','bevel')
      break
    }
    case 'soic':{
      const [bw,bd]=dualRowBody(.68)
      body(bw,bd,.1*t,t,color,0,0,'bevel')
      markPinOne(bw,bd,pads.find(p=>String(p.num)==='1'))
      dualRowLeads(bw,bd,false)
      break
    }
    case 'dip':{
      const [bw,bd]=dualRowBody(.78)
      body(bw,bd,.32*t,t,color,0,0,'bevel')
      markPinOne(bw,bd,pads.find(p=>String(p.num)==='1'))
      dualRowLeads(bw,bd,true)
      break
    }
    case 'led':{
      const ledText=[c.value,c.footprintLabel,c.footprint,c.role,c.name].join(' ')
      const lensColor=/RED|\bRD\b|红/i.test(ledText)?'#E53935':/GREEN|GRN|绿/i.test(ledText)?'#43A047':/BLUE|蓝/i.test(ledText)?'#1E88E5':'#FFA31F'
      const [x1,z1]=pads.length?local(pads[0]):[-1,0],[x2,z2]=pads.length>1?local(pads[1]):[1,0]
      const alongX=Math.abs(x2-x1)>=Math.abs(z2-z1)
      const lw=alongX?Math.max(w,1.6):Math.max(w,.85)
      const ld=alongX?Math.max(d,.85):Math.max(d,1.6)
      body(lw,ld,0,.4*t,'#EAE4CD')
      for(const side of [-1,1]){
        metal(alongX?lw*.17:lw,alongX?ld:ld*.17,0,.44*t,alongX?side*.415*lw:0,alongX?0:side*.415*ld)
      }
      // Pin 1 cathode polarity band (green marking on cathode end).
      const p1=pads.find(p=>String(p.num)==='1')
      if(p1){
        const [px,pz]=local(p1)
        const s=alongX?(Math.sign(px)||-1):(Math.sign(pz)||-1)
        body(alongX?lw*.12:lw*.92,alongX?ld*.92:ld*.12,.39*t,.48*t,'#2E7D32',alongX?s*.28*lw:0,alongX?0:s*.28*ld)
      }
      body(alongX?lw*.62:lw*.86,alongX?ld*.86:ld*.62,.38*t,t,lensColor,0,0,'lens','amber')
      break
    }
    case 'ecap':{
      const size=Math.min(w,d)
      body(w,d,0,t*.1,dark)
      metal(size,size,.1*t,t*.99,0,0,color,'round')
      body(.17*size,.74*size,.99*t,t,dark,.22*size)
      break
    }
    case 'smd-passive':{
      const size=footprint.match(/(?<!\d)(0402|0603|0805|1206)(?!\d|Metric)/i)?.[1]
      const [length,short]=chipSizes[size]??[Math.max(w,d),Math.min(w,d)]
      const [x1,z1]=pads.length?local(pads[0]):[0,0], [x2,z2]=pads.length>1?local(pads[1]):[1,0]
      const alongX=Math.abs(x2-x1)>=Math.abs(z2-z1)
      const width=c.bodyWidthMm??(alongX?length:short),depth=c.bodyHeightMm??(alongX?short:length)
      body(width*(alongX?.72:.94),depth*(alongX?.94:.72),.04*t,.96*t)
      for(const side of [-1,1])metal(width*(alongX?.16:1),depth*(alongX?1:.16),0,t,alongX?side*.42*width:0,alongX?0:side*.42*depth)
      break
    }
    case 'inductor':
      body(w,d,0,t*.86)
      body(w*.8,d*.8,.86*t,t,'#505765',0,0,'round')
      break
    default:{
      const twoRow=pads.length>=4&&(()=>{
        const locals=pads.map(p=>local(p))
        const mx=Math.max(0,...locals.map(o=>Math.abs(o[0]))),mz=Math.max(0,...locals.map(o=>Math.abs(o[1])))
        if(mx>=mz)return locals.some(o=>o[0]<-mx*.4)&&locals.some(o=>o[0]>mx*.4)
        return locals.some(o=>o[1]<-mz*.4)&&locals.some(o=>o[1]>mz*.4)
      })()
      if(twoRow){
        const [bw,bd]=dualRowBody(.68)
        body(bw,bd,.1*t,t,color,0,0,'bevel')
        markPinOne(bw,bd,pads.find(p=>String(p.num)==='1'))
        dualRowLeads(bw,bd,false)
      }else{
        metal(w,.89*d,0,t*.18)
        body(.82*w,d,.13*t,.99*t)
        markPinOne(.82*w,d,pads.find(p=>String(p.num)==='1'))
      }
    }
  }
}

function primitive(shape){
  if(shape==='box')return new THREE.BoxGeometry()
  if(shape==='lens')return new THREE.SphereGeometry(.5,20,12)
  if(shape==='stadium'){
    const s=new THREE.Shape()
    s.moveTo(-.31,-.5)
    s.lineTo(.31,-.5)
    s.quadraticCurveTo(.5,-.5,.5,0)
    s.quadraticCurveTo(.5,.5,.31,.5)
    s.lineTo(-.31,.5)
    s.quadraticCurveTo(-.5,.5,-.5,0)
    s.quadraticCurveTo(-.5,-.5,-.31,-.5)
    return new THREE.ExtrudeGeometry(s,{depth:1,steps:1,bevelEnabled:false}).rotateX(-Math.PI/2).center()
  }
  if(shape==='bevel'){
    const profile=new THREE.Shape([[-.46,-.46],[.46,-.46],[.46,.46],[-.46,.46]].map(p=>new THREE.Vector2(...p)))
    const geo=new THREE.ExtrudeGeometry(profile,{depth:.78,bevelSize:.04,bevelThickness:.11,bevelSegments:2})
    return geo.rotateX(-Math.PI/2).center()
  }
  return new THREE.CylinderGeometry(.5,.5,1,32)
}

function boardMesh(scene){
  const group=new THREE.Group(),batches=new Map(),byRef=new Map()
  const {center:[cx,cy],thicknessMm:t}=scene
  const geometry=new THREE.ExtrudeGeometry(new THREE.Shape(contour(scene)),{depth:t,bevelEnabled:false})
  geometry.rotateX(-Math.PI/2).translate(0,-t,0)
  const mask=new THREE.MeshStandardMaterial({roughness:.56})
  const fr4=new THREE.MeshStandardMaterial({color:'#897044',roughness:.88})
  group.add(new THREE.Mesh(geometry,[mask,fr4]))

  // Batch identical primitives. Keep per-instance references for picking and alerts.
  const transform=new THREE.Object3D()
  function add(shape,finish,color,x,y,z,w,h,d,angle=0,ref){
    if(!Number.isFinite(x+y+z+w+h+d+angle)||Math.min(w,h,d)<=0)return
    const key=shape+finish
    if(!batches.has(key))batches.set(key,{shape,finish,items:[]})
    transform.position.set(x,y,z)
    transform.rotation.y=-angle
    transform.scale.set(w,h,d)
    transform.updateMatrix()
    batches.get(key).items.push({matrix:transform.matrix.clone(),color,ref})
  }
  const joints=new Map()
  for(const {x1,y1,x2,y2,width,layer} of scene.tracks){
    if(layer!=='TOP'&&layer!=='BOTTOM')continue
    const y=layer==='TOP' ? .01 : -t-.01
    add('box','trace',null,(x1+x2)/2-cx,y,(y1+y2)/2-cy,
      Math.hypot(x2-x1,y2-y1),.02,width,Math.atan2(y2-y1,x2-x1))
    for(const [jx,jy] of [[x1,y1],[x2,y2]]){
      const key=layer+':'+Math.round(jx*1000)+':'+Math.round(jy*1000)
      const prev=joints.get(key)
      if(!prev||width>prev.w)joints.set(key,{x:jx,y:jy,layer,w:width})
    }
  }
  for(const j of joints.values()){
    add('round','trace',null,j.x-cx,j.layer==='TOP' ? .01 : -t-.01,j.y-cy,j.w,.0202,j.w)
  }
  function pad(p,unplated=false){
    const x=p.x-cx,z=p.y-cy,w=p.w||p.drill,d=p.h||w
    if(!unplated){
      for(const side of p.drill||p.layer==='ALL'?[1,-1]:[p.layer==='BOTTOM'?-1:1]){
        add(p.round?'round':'box','metal',gold,x,side>0 ? .045 : -t-.045,z,w,.07,d,(p.angle||0)*rad)
      }
    }
    if(p.drill)add('round','matte','#080B10',x,-t/2,z,p.drill,t+.18,p.drill)
  }
  for(const p of scene.pads){
    pad(p)
    if(!byRef.has(p.ref))byRef.set(p.ref,[])
    byRef.get(p.ref).push(p)
  }
  for(const p of scene.vias)pad(p)
  for(const p of scene.holes)pad(p,true)
  for(const marking of scene.silkscreen??[]){
    const y=marking.layer==='BOTTOM'?-t-.034:.034
    silkStrokes(marking,(x,z,w,d,angle)=>add('box','silk',null,x-cx,y,z-cy,w,.016,d,angle))
  }
  for(const c of scene.components){
    const a=(c.angle||0)*rad,cos=Math.cos(a),sin=Math.sin(a)
    buildPackage(c,byRef.get(c.ref)||[],(shape,finish,color,x,y,z,w,h,d)=>{
      add(shape,finish,color,c.x-cx+x*cos-z*sin,c.isBottom?-t-y:y,c.y-cy+x*sin+z*cos,w,h,d,a,c.ref)
    },t)
  }
  for(const {shape,finish,items} of batches.values()){
    const geo=primitive(shape)
    const material=new THREE.MeshStandardMaterial(finish==='metal'?{metalness:.48,roughness:.32}:
      finish==='amber'?{transparent:true,opacity:.82,emissive:'#7B3900'}:{roughness:.75})
    const mesh=new THREE.InstancedMesh(geo,material,items.length)
    mesh.userData.items=items
    mesh.userData.finish=finish
    items.forEach((item,i)=>mesh.setMatrixAt(i,item.matrix))
    group.add(mesh)
  }
  function paint(key,selected,collisions){
    mask.color.set(masks[key])
    const trace=key==='green'
      ? mask.color.clone().lerp(new THREE.Color('#7CB56B'),.18)
      : mask.color.clone().lerp(new THREE.Color(key==='white'?'#546478':'#89996A'),key==='black' ? .055 : .095)
    const silk=new THREE.Color(key==='white'?'#28303A':'#F0EFE2')
    for(const mesh of group.children){
      if(!mesh.isInstancedMesh)continue
      mesh.userData.items.forEach(({ref,color},i)=>{
        const value=ref&&collisions.has(ref)?alert:ref&&ref===selected?'#46DFFF':color
        mesh.setColorAt(i,value?new THREE.Color(value):mesh.userData.finish==='silk'?silk:trace)
      })
      mesh.instanceColor.needsUpdate=true
    }
  }
  return {group,paint}
}

function enclosureMesh({shell,fit,offsetX=0,offsetY=0}){
  const group=new THREE.Group(),c=fit.cavity
  // Invert checkEnclosureFit's board translation. boardTopZ already contains offsetZ.
  const x=(c.minX+c.maxX)/2+offsetX,z=(c.minY+c.maxY)/2+offsetY
  let geometry
  if(shell.previewPositions?.length){
    const p=shell.previewPositions,positions=new Float32Array(p.length)
    for(let i=0;i<p.length;i+=3){
      positions[i]=p[i]-x
      positions[i+1]=p[i+2]-c.boardTopZ
      positions[i+2]=p[i+1]-z
    }
    geometry=new THREE.BufferGeometry()
    geometry.setAttribute('position',new THREE.BufferAttribute(positions,3))
    group.add(new THREE.Mesh(geometry,new THREE.MeshBasicMaterial({color:cyan,transparent:true,
      opacity:.22,depthWrite:false,side:THREE.DoubleSide,forceSinglePass:true})))
  }else{
    geometry=new THREE.BoxGeometry(c.maxX-c.minX,c.roofZ-c.floorZ,c.maxY-c.minY)
    geometry.translate(-offsetX,(c.floorZ+c.roofZ)/2-c.boardTopZ,-offsetY)
  }
  const edges=new THREE.EdgesGeometry(geometry,15)
  group.add(new THREE.LineSegments(edges,new THREE.LineBasicMaterial({color:cyan,transparent:true,
    opacity:group.children.length ? .42 : .95,depthWrite:false})))
  if(!shell.previewPositions?.length)geometry.dispose()
  return group
}

function release(group){
  if(!group)return
  group.removeFromParent()
  group.traverse(o=>{
    o.geometry?.dispose()
    if(o.isInstancedMesh)o.dispose()
    if(o.material)for(const m of [o.material].flat())m.dispose()
  })
}

// Orthographic software preview. Project the same triangles with a depth buffer
// so pads, bottom packages and sloping tracks occlude correctly from either side.
function preview(ctx,camera,board,shell,clip){
  const {width:w,height:h}=ctx.canvas
  const frame=ctx.createImageData(w,h),pixels=new Uint32Array(frame.data.buffer)
  const depth=new Float32Array(w*h).fill(Infinity)
  const projection=new THREE.Matrix4().multiplyMatrices(camera.projectionMatrix,camera.matrixWorldInverse)
  const light=vector(-.35,.85,.4).normalize(),normal=vector(),edge=vector()
  function vertex(attr,i,matrix){
    const v=vector().fromBufferAttribute(attr,i).applyMatrix4(matrix)
    const height=v.y
    v.applyMatrix4(projection)
    v.x=(v.x+1)*w/2
    v.y=(1-v.y)*h/2
    v.height=height
    return v
  }
  function triangle(a,b,c,color,opacity=1){
    const u=b.x-a.x,v=b.y-a.y,s=c.x-a.x,t=c.y-a.y,det=u*t-v*s
    if(Math.abs(det)<1e-8||Math.min(a.height,b.height,c.height)>clip)return
    const x0=Math.max(0,Math.floor(Math.min(a.x,b.x,c.x))),x1=Math.min(w-1,Math.ceil(Math.max(a.x,b.x,c.x)))
    const y0=Math.max(0,Math.floor(Math.min(a.y,b.y,c.y))),y1=Math.min(h-1,Math.ceil(Math.max(a.y,b.y,c.y)))
    const shade=opacity<1?1:.59+.47*Math.max(0,normal.dot(light))
    const rgb=color.getHex()
    const channel=shift=>Math.min(255,Math.round(((rgb>>shift)&255)*shade))
    const pixel=0xff000000|(channel(0)<<16)|(channel(8)<<8)|channel(16)
    for(let y=y0;y<=y1;y++)for(let x=x0;x<=x1;x++){
      const dx=x+.5-a.x,dy=y+.5-a.y
      const j=(dx*t-dy*s)/det,k=(dy*u-dx*v)/det,i=1-j-k
      if(i<0||j<0||k<0||a.height*i+b.height*j+c.height*k>clip)continue
      const z=a.z*i+b.z*j+c.z*k,index=y*w+x
        if(z>=depth[index])continue
        if(opacity===1){
          depth[index]=z
          pixels[index]=pixel
        }else{
          // Blend only shell faces in front of the opaque board and packages.
          const pos=index*4,rgba=frame.data,under=rgba[pos+3]/255*(1-opacity),alpha=opacity+under
          for(let channel=0;channel<3;channel++){
            const front=(pixel>>(8*channel))&255
            rgba[pos+channel]=(rgba[pos+channel]*under+front*opacity)/alpha
          }
          rgba[pos+3]=255*alpha
        }
    }
  }
  const paint=new THREE.Color()
  for(const mesh of board.children){
    const {index,attributes:{position},groups}=mesh.geometry
    const count=index?.count??position.count
    for(let n=0;n<(mesh.count??1);n++){
      const matrix=mesh.userData.items?.[n].matrix??mesh.matrixWorld
      if(mesh.isInstancedMesh)mesh.getColorAt(n,paint)
      const points=Array.from({length:position.count},(_,i)=>vertex(position,i,matrix))
      const at=i=>points[index?index.getX(i):i]
      for(let i=0;i<count;i+=3){
        const a=at(i),b=at(i+1),c=at(i+2)
        if((b.x-a.x)*(c.y-a.y)>=(b.y-a.y)*(c.x-a.x))continue
        // Orthographic depth and pixel coordinates have different units.
        const scale=camera.far*.5*w/(camera.right-camera.left)
        normal.set(b.x-a.x,a.y-b.y,(a.z-b.z)*scale)
        edge.set(c.x-a.x,a.y-c.y,(a.z-c.z)*scale)
        normal.cross(edge).normalize().applyQuaternion(camera.quaternion)
        triangle(a,b,c,mesh.isInstancedMesh?paint:mesh.material[i<groups[0].count?0:1].color)
      }
    }
  }
  for(const mesh of shell?.children??[]){
    if(!mesh.isMesh)continue
    const attr=mesh.geometry.attributes.position
    const point=i=>vertex(attr,i,mesh.matrixWorld)
    for(let i=0;i<attr.count;i+=3)triangle(point(i),point(i+1),point(i+2),mesh.material.color,mesh.material.opacity)
  }
  ctx.putImageData(frame,0,0)
  for(const mesh of shell?.children??[]){
    if(!mesh.isLineSegments)continue
    const attr=mesh.geometry.attributes.position
    ctx.strokeStyle=cyan
    ctx.globalAlpha=mesh.material.opacity
    ctx.beginPath()
    for(let i=0;i<attr.count;i+=2){
      const a=vertex(attr,i,mesh.matrixWorld),b=vertex(attr,i+1,mesh.matrixWorld)
      if(Math.min(a.height,b.height)>clip)continue
      if(a.height>clip)a.lerp(b,(clip-a.height)/(b.height-a.height))
      if(b.height>clip)b.lerp(a,(clip-b.height)/(a.height-b.height))
      ctx.moveTo(a.x,a.y);ctx.lineTo(b.x,b.y)
    }
    ctx.stroke()
  }
  ctx.globalAlpha=1
}

export function createViewer3D(container,{onSelectRef,toast}={}){
  const world=new THREE.Scene(),camera=new THREE.OrthographicCamera(-1,1,1,-1,.01,10000)
  const key=new THREE.DirectionalLight(0xfff4e6,2.55),rim=new THREE.DirectionalLight(0xd8edff,1.85)
  key.position.set(-4,8,5)
  rim.position.set(5,2,-6)
  world.add(new THREE.HemisphereLight(0xffffff,0x8798ab,1.95),key,rim)
  const plane=new THREE.Plane(vector(0,-1,0),0),ray=new THREE.Raycaster()
  let gl,canvas,ctx,board,shell,selected,mask='green',collisions=new Set(),clip=Infinity
  let yaw,pitch,zoom,panX,panY,drag,frame,disposed=false
  const half=Math.PI/2
  const views={iso:[24*rad,57*rad],top:[0,half],bottom:[0,-half],side:[0,0]}
  function fallback(){
    gl?.dispose()
    gl=null
    canvas=document.createElement('canvas')
    ctx=canvas.getContext('2d')
    mount()
  }
  function mount(){
    canvas.dataset.renderer=gl?'webgl':'canvas2d'
    canvas.setAttribute('aria-label','PCB 三维预览')
    container.replaceChildren(canvas)
    canvas.oncontextmenu=e=>e.preventDefault()
    canvas.onwheel=e=>{
      e.preventDefault()
      zoom=clamp(zoom*Math.exp(-e.deltaY*.0015),.08,60)
      invalidate()
    }
    canvas.onpointerdown=e=>{
      if(!e.isPrimary)return
      canvas.setPointerCapture(e.pointerId)
      drag={x:e.clientX,y:e.clientY,pan:!!e.button,panX,panY,yaw,pitch}
    }
    canvas.onpointermove=e=>{
      if(!drag||!e.isPrimary)return
      const dx=e.clientX-drag.x,dy=e.clientY-drag.y
      if(!drag.moved&&Math.hypot(dx,dy)<3)return
      drag.moved=true
      if(drag.pan){panX=drag.panX+dx;panY=drag.panY+dy}
      else{
        yaw=drag.yaw-dx*.008
        pitch=clamp(drag.pitch+dy*.008,-half,half)
        container.dispatchEvent(new Event('orbit'))
      }
      invalidate()
    }
    canvas.onpointercancel=canvas.onlostpointercapture=()=>{drag=null}
    canvas.onpointerup=e=>{
      if(!drag||!e.isPrimary)return
      if(!drag.moved&&!drag.pan&&board){
        ray.setFromCamera({x:e.offsetX/canvas.clientWidth*2-1,y:1-e.offsetY/canvas.clientHeight*2},camera)
        const hit=ray.intersectObjects(board.group.children,false).find(hit=>
          hit.point.y<=clip&&(!hit.object.isInstancedMesh||hit.object.userData.items[hit.instanceId].ref))
        const ref=hit?.object.userData.items?.[hit.instanceId]?.ref
        if(ref)onSelectRef?.(ref)
      }
      drag=null
    }
  }
  try{
    gl=new THREE.WebGLRenderer({antialias:true,alpha:true,localClippingEnabled:true})
    gl.localClippingEnabled=true
    canvas=gl.domElement
    mount()
    canvas.addEventListener('webglcontextlost',()=>{
      if(!disposed&&gl){fallback();resize();toast?.('已切换至 Canvas 预览')}
    })
  }catch{fallback()}

  // Fit the projected bounds once per preset, keeping zoom stable while orbiting.
  const bounds=new THREE.Box3()
  let spanX=1,spanY=1,fitX=0,fitY=0,distance=100
  function aim(){
    camera.rotation.set(-pitch,yaw,0,'YXZ')
    camera.position.set(0,0,distance).applyQuaternion(camera.quaternion)
    camera.updateMatrixWorld()
  }
  function fit(){
    if(!board)return
    bounds.setFromObject(board.group)
    if(shell)bounds.expandByObject(shell)
    distance=Math.max(10,bounds.min.length(),bounds.max.length())*3
    camera.far=distance*2
    aim()
    const projection=camera.matrixWorldInverse,box=new THREE.Box3(),point=vector(),matrix=new THREE.Matrix4()
    const edge=board.group.children[0].geometry.attributes.position
    for(let i=0;i<edge.count;i++)box.expandByPoint(point.fromBufferAttribute(edge,i).applyMatrix4(projection))
    for(const mesh of board.group.children){
      if(!mesh.isInstancedMesh||!mesh.userData.items.some(item=>item.ref))continue
      mesh.geometry.computeBoundingBox()
      const local=mesh.geometry.boundingBox
      for(const item of mesh.userData.items){
        if(!item.ref)continue
        matrix.multiplyMatrices(projection,item.matrix)
        for(const x of [local.min.x,local.max.x])for(const y of [local.min.y,local.max.y])for(const z of [local.min.z,local.max.z]){
          box.expandByPoint(point.set(x,y,z).applyMatrix4(matrix))
        }
      }
    }
    if(shell)box.union(new THREE.Box3().setFromObject(shell).applyMatrix4(projection))
    spanX=Math.max(.01,box.max.x-box.min.x);spanY=Math.max(.01,box.max.y-box.min.y)
    fitX=(box.min.x+box.max.x)/2;fitY=(box.min.y+box.max.y)/2
    invalidate()
  }
  function draw(){
    frame=null
    const w=container.clientWidth,h=container.clientHeight
    if(!board||!w||!h||disposed)return
    aim()
    const scale=.88*zoom*Math.min(w/spanX,h/spanY)
    camera.left=fitX+(-w/2-panX)/scale
    camera.right=fitX+(w/2-panX)/scale
    camera.top=fitY+(h/2+panY)/scale
    camera.bottom=fitY+(-h/2+panY)/scale
    camera.updateProjectionMatrix()
    if(gl){
      gl.clippingPlanes=Number.isFinite(clip)?[plane]:[]
      gl.render(world,camera)
    }else{
      world.updateMatrixWorld()
      preview(ctx,camera,board.group,shell,clip)
    }
  }
  function invalidate(){
    if(!frame&&!disposed)frame=requestAnimationFrame(draw)
  }
  function resize(){
    const w=container.clientWidth,h=container.clientHeight
    if(!w||!h)return
    if(gl){
      gl.setPixelRatio(Math.min(devicePixelRatio,2))
      gl.setSize(w,h,false)
    }else{canvas.width=w;canvas.height=h}
    invalidate()
  }
  function paint(){
    board?.paint(mask,selected,collisions)
    invalidate()
  }
  function setView(mode){
    const angles=views[mode]||views.iso
    yaw=angles[0];pitch=angles[1]
    zoom=1;panX=panY=0
    fit()
  }
  const observer=new ResizeObserver(resize)
  observer.observe(container)
  setView('iso')
  resize()
  return {
    setScene(scene){
      release(board?.group);release(shell)
      shell=null;collisions.clear();selected=null
      board=boardMesh(scene)
      world.add(board.group)
      paint();fit()
    },
    setSolderMask(key){if(Object.hasOwn(masks,key)){mask=key;paint()}},
    setView,
    setClipZ(mm){clip=mm??Infinity;plane.constant=clip;invalidate()},
    setEnclosure(data){
      release(shell)
      shell=data?enclosureMesh(data):null
      if(shell)world.add(shell)
      collisions=new Set(data?.fit.collisions.map(c=>c.ref))
      paint();fit()
    },
    setSelected(ref){if(ref!==selected){selected=ref;paint()}},
    resize,
    isWebGL:()=>!!gl,
    dispose(){
      disposed=true
      observer.disconnect()
      cancelAnimationFrame(frame)
      release(board?.group);release(shell)
      gl?.dispose()
      canvas.remove()
    }
  }
}
