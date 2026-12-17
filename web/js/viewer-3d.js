import * as THREE from '/vendor/three/three.module.js'

const masks={green:'#0F5C3A',black:'#15181E',blue:'#16468C',white:'#D8DEE6',purple:'#4F2169'}
const gold='#D4AF5A',silver='#CBD3DC',dark='#151923',alert='#EF4444',cyan='#38BDF8'
const rad=Math.PI/180,clamp=(n,min,max)=>Math.max(min,Math.min(max,n))
const vector=(...args)=>new THREE.Vector3(...args)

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
function buildPackage(c,pads,part){
  const {color,kind,heightMm:t}=c,w=c.w||1,d=c.h||1
  const body=(width,depth,low,high,paint=color,x=0,z=0,shape='box',finish='matte')=>
    part(shape,finish,paint,x,(low+high)/2,z,width,high-low,depth)
  const metal=(a,b,lo,hi,x=0,z=0,paint=silver,shape='box')=>body(a,b,lo,hi,paint,x,z,shape,'metal')
  const dot=()=>body(.09*w,.09*w,t*.99,t,'#E2E4DC',-.25*w,-.25*d,'round')
  switch(kind){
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
      const base=Math.max(.15*t,t-5.5)
      body(w,d,0,base,dark)
      const pin=(x,z)=>metal(.64,.64,base,t,x,z,gold)
      if(pads.length){
        const a=(c.angle||0)*rad
        for(const p of pads){
          const dx=p.x-c.x,dz=p.y-c.y
          pin(dx*Math.cos(a)+dz*Math.sin(a),dz*Math.cos(a)-dx*Math.sin(a))
        }
      }else{
        const nx=clamp(Math.round(w/2.54),1,60),nz=clamp(Math.round(d/2.54),1,6)
        for(let i=0;i<nx;i++)for(let j=0;j<nz;j++)pin((i-(nx-1)/2)*2.54,(j-(nz-1)/2)*2.54)
      }
      break
    }
    case 'qfp':case 'qfn':{
      const r=kind==='qfn' ? .91 : .78
      metal(w*(r+.025),d*(r+.025),.07*t,.18*t)
      body(w*r,d*r,.15*t,.99*t,color,0,0,'bevel')
      dot()
      const n=clamp(Math.round(pads.length/4)||Math.round(w/.65),3,48)
      for(let i=0;i<n;i++)for(const side of [-1,1]){
        const u=((i+.5)/n-.5)*r,v=side*(1+r)/4
        metal(w*.48/n,d*(1-r)/2,0,.17*t,u*w,v*d)
        metal(w*(1-r)/2,d*.48/n,0,.17*t,v*w,u*d)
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
    case 'crystal':
      body(w,d,0,t*.26,dark)
      metal(w,d,.26*t,.7*t,0,0,'#ABB5C1','bevel')
      metal(.92*w,.88*d,.7*t,t,0,0,'#DFE5EC','bevel')
      break
    case 'led':
      body(w,d,0,.4*t,'#EAE4CD')
      body(.75*w,.9*d,.38*t,t,'#FFA31F',0,0,'lens','amber')
      break
    case 'ecap':{
      const size=Math.min(w,d)
      body(w,d,0,t*.1,dark)
      metal(size,size,.1*t,t*.99,0,0,color,'round')
      body(.17*size,.74*size,.99*t,t,dark,.22*size)
      break
    }
    case 'smd-passive':
      body(w*.7,d*.94,.04*t,.96*t)
      for(const side of [-1,1])metal(.16*w,d,0,t,side*.42*w)
      break
    case 'inductor':
      body(w,d,0,t*.86)
      body(w*.8,d*.8,.86*t,t,'#505765',0,0,'round')
      break
    default:
      metal(w,.89*d,0,t*.18)
      body(.82*w,d,.13*t,.99*t)
      dot()
  }
}

function primitive(shape){
  if(shape==='box')return new THREE.BoxGeometry()
  if(shape==='lens')return new THREE.SphereGeometry(.5,20,12)
  if(shape==='bevel'){
    const profile=new THREE.Shape([[-.46,-.46],[.46,-.46],[.46,.46],[-.46,.46]].map(p=>new THREE.Vector2(...p)))
    const geo=new THREE.ExtrudeGeometry(profile,{depth:.78,bevelSize:.04,bevelThickness:.11,bevelSegments:2})
    return geo.rotateX(-Math.PI/2).center()
  }
  return new THREE.CylinderGeometry(.5,.5,1,24)
}

function boardMesh(scene){
  const group=new THREE.Group(),batches=new Map(),byRef=new Map()
  const {center:[cx,cy],thicknessMm:t}=scene
  const geometry=new THREE.ExtrudeGeometry(new THREE.Shape(contour(scene)),{depth:t,bevelEnabled:false})
  geometry.rotateX(-Math.PI/2).translate(0,-t,0)
  const mask=new THREE.MeshStandardMaterial({roughness:.56})
  const fr4=new THREE.MeshStandardMaterial({color:'#B69C5A',roughness:.85})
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
  for(const {x1,y1,x2,y2,width,layer} of scene.tracks){
    if(layer!=='TOP'&&layer!=='BOTTOM')continue
    add('box','trace',null,(x1+x2)/2-cx,layer==='TOP' ? .01 : -t-.01,(y1+y2)/2-cy,
      Math.hypot(x2-x1,y2-y1),.02,width,Math.atan2(y2-y1,x2-x1))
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
  for(const c of scene.components){
    const a=(c.angle||0)*rad,cos=Math.cos(a),sin=Math.sin(a)
    buildPackage(c,byRef.get(c.ref)||[],(shape,finish,color,x,y,z,w,h,d)=>{
      add(shape,finish,color,c.x-cx+x*cos-z*sin,c.isBottom?-t-y:y,c.y-cy+x*sin+z*cos,w,h,d,a,c.ref)
    })
  }
  for(const {shape,finish,items} of batches.values()){
    const geo=primitive(shape)
    const material=new THREE.MeshStandardMaterial(finish==='metal'?{metalness:.48,roughness:.32}:
      finish==='amber'?{transparent:true,opacity:.82,emissive:'#7B3900'}:{roughness:.75})
    const mesh=new THREE.InstancedMesh(geo,material,items.length)
    mesh.userData.items=items
    items.forEach((item,i)=>mesh.setMatrixAt(i,item.matrix))
    group.add(mesh)
  }
  function paint(key,selected,collisions){
    mask.color.set(masks[key])
    const trace=mask.color.clone().lerp(new THREE.Color(key==='white'?'#AD8135':'#D89743'),key==='black' ? .065 : .19)
    for(const mesh of group.children){
      if(!mesh.isInstancedMesh)continue
      mesh.userData.items.forEach(({ref,color},i)=>{
        const value=ref&&collisions.has(ref)?alert:ref&&ref===selected?'#46DFFF':color
        mesh.setColorAt(i,value?new THREE.Color(value):trace)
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
  const key=new THREE.DirectionalLight(0xfff7eb,2.25),rim=new THREE.DirectionalLight(0xd8edff,1.75)
  key.position.set(-4,8,5)
  rim.position.set(5,-4,-2)
  world.add(new THREE.HemisphereLight(0xffffff,0xd3daef,1.85),key,rim)
  const plane=new THREE.Plane(vector(0,-1,0),0),ray=new THREE.Raycaster()
  let gl,canvas,ctx,board,shell,selected,mask='green',collisions=new Set(),clip=Infinity
  let yaw,pitch,zoom,panX,panY,drag,frame,disposed=false
  const half=Math.PI/2
  const views={iso:[Math.PI/4,Math.asin(1/Math.sqrt(3))],top:[0,half],bottom:[0,-half],side:[0,0]}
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
  let spanX=1,spanY=1,distance=100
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
    const box=bounds.clone().applyMatrix4(camera.matrixWorldInverse)
    spanX=2*Math.max(Math.abs(box.min.x),Math.abs(box.max.x))
    spanY=2*Math.max(Math.abs(box.min.y),Math.abs(box.max.y))
    invalidate()
  }
  function draw(){
    frame=null
    const w=container.clientWidth,h=container.clientHeight
    if(!board||!w||!h||disposed)return
    aim()
    const scale=.82*zoom*Math.min(w/spanX,h/spanY)
    camera.left=(-w/2-panX)/scale
    camera.right=(w/2-panX)/scale
    camera.top=(h/2+panY)/scale
    camera.bottom=(-h/2+panY)/scale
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
