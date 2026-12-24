import * as T from './three.js'
import {OrbitControls} from './orbit.js'
import {RoundedBoxGeometry} from './rounded.js'
import {design} from './design.js'

export function drawModel(element,spec,onPick,carrier){
 const model=design({wheelDiameter:spec.wheelMm,trackWidth:spec.trackMm,sensorOffset:spec.probeMm},carrier)
 let exploded=false
 const canvas=document.createElement('canvas')
 element.replaceChildren(canvas)
 const dispose=[]
 const gl=canvas.getContext('webgl2',{alpha:true,antialias:true})
 if(!gl)return fallback(canvas,model,onPick)
 const renderer=new T.WebGLRenderer({canvas,context:gl,alpha:true,antialias:true})
 renderer.setPixelRatio(Math.min(devicePixelRatio,2))
 renderer.shadowMap.enabled=true
 renderer.shadowMap.type=T.PCFSoftShadowMap
 const scene=new T.Scene(),camera=new T.OrthographicCamera(-1,1,1,-1,.5,2000)
 camera.up.set(0,0,1)
 const controls=new OrbitControls(camera,canvas)
 controls.minZoom=.4;controls.maxZoom=9
 const paint=()=>{if(element.clientWidth&&element.clientHeight)renderer.render(scene,camera)}
 controls.addEventListener('change',paint)
 const lamp=new T.DirectionalLight(0xfff5e4,2.1)
 lamp.position.set(110,-80,320)
 lamp.castShadow=true
 Object.assign(lamp.shadow.camera,{left:-190,right:190,top:190,bottom:-190,near:5,far:700})
 lamp.shadow.mapSize.set(1024,1024)
 lamp.shadow.bias=-.00025
 lamp.shadow.normalBias=.25
 const fill=new T.DirectionalLight(0xe4f5ff,.9)
 fill.position.set(-150,100,100)
 scene.add(lamp,fill,new T.HemisphereLight(0xffffff,0xd8ede8,1.65))
 const plane=new T.Mesh(new T.PlaneGeometry(500,500),new T.ShadowMaterial({opacity:.135}))
 plane.position.z=-.4
 plane.receiveShadow=true
 scene.add(plane)
 const pieces=[]
 for(const p of model.parts){
  let geo
  const [a,b,c]=p.size,axis=p.axis
  const holes=model.holes.filter(h=>h.part===p.id)
  if(p.shape==='cylinder'){
   const r=(axis==='x'?b:a)/2
   geo=new T.CylinderGeometry(r,r,axis==='y'?b:axis==='x'?a:c,56)
   if(axis==='z')geo.rotateX(Math.PI/2)
   if(axis==='x')geo.rotateZ(Math.PI/2)
  }else if(holes.length){
   const s=new T.Shape(),r=p.radius||0,w=a/2,h=b/2
   s.moveTo(-w+r,-h);s.lineTo(w-r,-h);s.quadraticCurveTo(w,-h,w,-h+r);s.lineTo(w,h-r);s.quadraticCurveTo(w,h,w-r,h)
   s.lineTo(-w+r,h);s.quadraticCurveTo(-w,h,-w,h-r);s.lineTo(-w,-h+r);s.quadraticCurveTo(-w,-h,-w+r,-h)
   for(const hole of holes){const path=new T.Path();path.absarc(hole.x-p.center[0],hole.y-p.center[1],hole.diameter/2,0,Math.PI*2,true);s.holes.push(path)}
   geo=new T.ExtrudeGeometry(s,{depth:c,bevelEnabled:false,curveSegments:16});geo.translate(0,0,-c/2)
  }else geo=new RoundedBoxGeometry(a,b,c,2,p.radius||.17)
  const part=new T.Mesh(geo,new T.MeshStandardMaterial({color:p.color,roughness:.68,metalness:.07}))
  part.userData=p;part.position.set(...p.center);part.castShadow=part.receiveShadow=true;scene.add(part);pieces.push(part)
  if(/-wheel$/.test(p.id)&&axis==='y'&&a>40){
   for(let j=0;j<36;j++){
    const angle=j*Math.PI/18
    const tread=new T.Mesh(new T.BoxGeometry(2.2,b-.45,.55),new T.MeshStandardMaterial({color:0x20262f}))
    tread.position.set(Math.sin(angle)*a/2,0,Math.cos(angle)*a/2)
    tread.rotation.y=angle;part.add(tread)
   }
  }
  if(/^(pin-|cpu|bridge|debug)/.test(p.id)){
   const n=p.id.startsWith('pin-')?25:Math.round(a*.9)
   for(let i=0;i<n;i++)for(const side of [-1,1]){
    const lead=new T.Mesh(new T.BoxGeometry(.64,1.22,.7),new T.MeshStandardMaterial({color:0xdbc899}))
    lead.position.set((i-(n-1)/2)*a/n,side*b/2,c/2-.35);part.add(lead)
   }
  }
 }
 function resize(){
  const {clientWidth:w,clientHeight:h}=element
  if(!w||!h)return
  const scale=Math.min(w/282,h/245)
  Object.assign(camera,{left:-w/scale/2,right:w/scale/2,top:h/scale/2,bottom:-h/scale/2})
  camera.updateProjectionMatrix()
  renderer.setSize(w,h)
  paint()
 }
 const observer=new ResizeObserver(resize);observer.observe(element)
 function fit(top=false){
  controls.target.set(-20,0,30);camera.position.set(...(top?[-20,-.01,440]:[215,-370,304]))
  camera.zoom=exploded?.79:1;camera.updateProjectionMatrix();controls.update();paint()
 }
 function pick(id){
  for(const p of pieces)p.material.emissive.setHex(p.userData.id===id?0x98470c:0)
  const chosen=pieces.find(p=>p.userData.id===id)
  onPick?.(chosen?.userData);paint()
 }
 let start
 canvas.onpointerdown=e=>{start=[e.clientX,e.clientY]}
 canvas.onpointerup=e=>{
  if(!start||Math.hypot(e.clientX-start[0],e.clientY-start[1])>4)return
  const ray=new T.Raycaster(),r=canvas.getBoundingClientRect()
  ray.setFromCamera(new T.Vector2((e.clientX-r.left)/r.width*2-1,1-(e.clientY-r.top)/r.height*2),camera)
  pick(ray.intersectObjects(pieces,false)[0]?.object.userData.id)
 }
 function explode(){
  exploded=!exploded
  for(const obj of pieces){
   const p=obj.userData
   obj.position.set(...p.center)
   if(exploded){
    if(p.group==='left')obj.position.y+=33
    if(p.group==='right')obj.position.y-=33
    obj.position.z+=({controller:65,carrier:42,driver:42,chassis:20,battery:-12,sensor:-8,caster:-16})[p.group]||0
   }
  }
  plane.visible=!exploded;fit();return exploded
 }
 resize();fit()
 return {fit,pick,explode,dispose:()=>{
  observer.disconnect();controls.dispose();lamp.shadow.dispose()
  scene.traverse(o=>{o.geometry?.dispose();o.material?.dispose()})
  renderer.dispose();renderer.forceContextLoss();canvas.remove()
 }}
}
function fallback(canvas,model,onPick){
 const ctx=canvas.getContext('2d')
 let selected
 function paint(){
  const el=canvas.parentElement,w=el.clientWidth,h=el.clientHeight
  if(!w||!h)return
  canvas.width=w*2;canvas.height=h*2;canvas.style.width=w+'px';canvas.style.height=h+'px'
  ctx.scale(2,2);ctx.translate(w/2,h/2);const scale=Math.min(w/240,h/245);ctx.scale(scale,scale);ctx.translate(18,0)
  for(const p of [...model.parts].sort((a,b)=>a.center[2]-b.center[2])){
   const [x,y]=p.center,[a,b]=p.size
   ctx.fillStyle=p.id===selected?'#f6a24b':p.color
   ctx.beginPath();ctx.roundRect(x-a/2,-y-b/2,a,b,p.radius||1);ctx.fill()
  }
 }
 const obs=new ResizeObserver(paint);obs.observe(canvas.parentElement)
 return {fit:paint,pick(id){selected=id;onPick?.(model.parts.find(p=>p.id===id));paint()},explode(){return false},fallback:true,dispose(){obs.disconnect();canvas.remove()}}
}
