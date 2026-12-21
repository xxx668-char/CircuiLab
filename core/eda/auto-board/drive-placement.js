import {canAutoSize,extents,placeBoard} from './placement.js'

// Align repeated half-bridge output pads with their connector. Aim the
// controller's largest remaining GPIO bank toward its destination edge.
// The virtual anchors only exist inside this candidate's packing pass.
const edgeNormal={left:[-1,0],right:[1,0],bottom:[0,-1],top:[0,1]}
const free=p=>p.autoCoord&&p.autoRotation&&!p.fixed&&!p.keepRotation&&!p.locked
const signals=p=>new Set(Object.values(p.pins||{}).filter(n=>n&&!/^(?:GND|VM|VCC|VDD|VBAT|\+?\d+V\d*)$/i.test(n)))

export function drivePlacement(raw,design,signal,variant='drive'){
  if(design.moduleFit||design.dip40)return
  const drivers=design.parts.filter(p=>/^TB6612FNG\b/i.test(p.device)&&free(p))
  if(drivers.length!==1)return
  const driver=drivers[0]
  const outputs=new Set(Object.entries(driver.pinNames).filter(([,s])=>/^[AB]O[12]$/i.test(s)).map(([n])=>driver.pins[n]).filter(Boolean))
  const ports=design.parts.filter(p=>Object.hasOwn(edgeNormal,p.edge)&&/^[JP]\d/.test(p.ref))
  const motor=ports.find(p=>outputs.size===4&&[...outputs].every(n=>signals(p).has(n)))
  if(!motor)return
  const controls=signals(driver)
  const hosts=design.parts.filter(p=>p!==driver&&free(p)&&/^U\d/.test(p.ref)&&[...signals(p)].filter(n=>controls.has(n)).length>=4)
  if(hosts.length!==1)return
  const host=hosts[0]
  const shared=p=>[...signals(p)].filter(n=>signals(host).has(n))
  const bank=ports.filter(p=>p!==motor&&shared(p).length>=4).sort((a,b)=>shared(b).length-shared(a).length)[0]
  if(!bank)return
  const [dx,dy]=edgeNormal[motor.edge],[bx,by]=edgeNormal[bank.edge]
  if(dx*bx+dy*by!==0)return
  function facing(p,nets,[x,y]){
    const score=rotation=>extents(raw,{...p,rotation}).pins.filter(q=>nets.has(q.net))
      .reduce((sum,q)=>sum+x*q.x+y*q.y,0)
    return [0,90,180,270].sort((a,b)=>score(b)-score(a))[0]
  }
  const seed=placeBoard(raw,design,0,{},{strategy:'balanced',signal})
  // Re-pack real footprints, never scale pads or override mechanical inputs.
  if(variant==='drive-compact'){
    if(!canAutoSize(design))return
    const width=Math.max(design.width,seed.width-4),height=Math.max(design.height,seed.height-4)
    if(width>=seed.width&&height>=seed.height)return
    design={...design,width,height,fixedSize:true}
  }
  const halfHost=Math.ceil(Math.max(seed.footprints[host.ref].box.w,seed.footprints[host.ref].box.h)/2)
  const along=Math.floor((dx?seed.width:seed.height)/4)
  const offset=Math.round((dx?seed.height:seed.width)/(variant==='drive-inline'?12:variant==='drive-wide'?5:7))
  const anchor=(p,x,y,rotation)=>({...p,x,y,rotation,fixed:true,keepRotation:true,autoCoord:false,autoRotation:false})
  const parts=design.parts.map(p=>p===driver?anchor(p,dx*along+bx*offset,dy*along+by*offset,facing(p,outputs,[dx,dy])):
    p===host?anchor(p,-dx*halfHost-bx,-dy*halfHost-by,facing(p,new Set(shared(bank)),[bx,by])):p)
  try{
    const layout=placeBoard(raw,{...design,parts},0,{},{strategy:'balanced',signal})
    layout.driveFanout=true
    const vm=new Set(Object.entries(driver.pinNames).filter(([,name])=>/^VM\d*$/i.test(name)).map(([n])=>driver.pins[n]).filter(Boolean))
    const feeds=design.parts.filter(c=>/^D\d/.test(c.ref)&&Object.values(c.pins).some(n=>vm.has(n)))
      .flatMap(p=>Object.values(p.pins)).filter(n=>n&&n!=='GND'&&ports.some(p=>Object.values(p.pins).includes(n)))
    layout.driveNets=[...new Set([...outputs,...vm,...feeds])]
    return layout
  }catch(e){
    if(e.message.includes('锁定位置与其他器件'))return
    throw e
  }
}
