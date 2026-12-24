// Mechanical frame in mm. The origin is the projection of the drive axle on
// the floor. +X forward, +Y left, +Z up. Both the viewer and the CAD exporter
// consume these primitives. A center is always the centroid of the outer box.
export const limits = {
  wheelDiameter: [54, 70], trackWidth: [116, 160], sensorOffset: [40, 80]
}
export const defaults = {wheelDiameter: 60, trackWidth: 120, sensorOffset: 50}
const round = n => Math.round(n * 1e6) / 1e6
const stDrawing = 'https://www.st.com/resource/en/user_manual/um1472-discovery-kit-for-stm32f407-mcus-stmicroelectronics.pdf#page=15'
const colors = {
  deck: '#206b68', plate: '#e2e7e5', rubber: '#232d39', rim: '#f2a346',
  graphite: '#364655', board: '#20644c', driver: '#7a4252', green: '#53b793',
  metal: '#b7c5cc', dark: '#18232d', gold: '#eca83e', led: '#eee7c5'
}
const {deck, plate, rubber, rim, graphite, board, driver, green, metal, dark, gold, led} = colors

export function design(input = {},carrier=null) {
  const params = {}, errors = [], warnings = [], parts = [], holes = []
  const result = {ok:false, params, errors, warnings, parts, holes, metrics:{}, unit:'mm',
    fabricationReady:false,
    source:{title:'ST UM1472 Rev 9 §7.2 第 15 页',url:stDrawing,appliesTo:'主控板外形 97 × 66 mm'}}
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    errors.push({code:'CAD_INVALID_INPUT',target:'params',hint:'提供以毫米为单位的尺寸对象'})
    return result
  }
  for (const [key, [low, high]] of Object.entries(limits)) {
    const n = Object.hasOwn(input,key) ? input[key] : defaults[key]
    if (!Number.isFinite(n) || n < low || n > high) {
      errors.push({code:'CAD_RANGE',target:key,actual:Number.isFinite(n) ? n : null,
        required:[low,high],hint:'当前结构仅支持 '+low+'–'+high+' mm，请核对尺寸和单位。'})
    } else params[key] = round(n)
  }
  if (errors.length) return result
  const R = params.wheelDiameter / 2, T = params.trackWidth / 2, S = params.sensorOffset
  const lower = R + 10, upper = lower + 3, pcb = upper + 10
  const baseLength = 106 + S + 11
  const baseWidth = 2 * (T - 13)
  function box(id, group, name, color, x, y, z, dx, dy, dz, radius=0) {
    parts.push({id,group,name,color,shape:'box',center:[x,y,z].map(round),size:[dx,dy,dz].map(round),radius})
  }
  function cylinder(id, group, name, color, x,y,z, axis, d, length) {
    parts.push({id,group,name,color,shape:'cylinder',center:[x,y,z].map(round),
      axis,size:['x','y','z'].map(a=>round(a===axis ? length : d))})
  }
  const hole=(part,x,y,diameter=3.3) => holes.push({part,x:round(x),y:round(y),diameter})

  box('plate','chassis','底盘 · 圆角板',deck, S/2-47.5,0,lower+1.5, baseLength,baseWidth,3, 9)
  // The drive shaft connects to the inside face of the simplified wheel.
  for (const side of [1,-1]) {
    const g=side===1?'left':'right', L=side===1?'左':'右'
    const my=side*(T-30)
    box(g+'-mount',g,L+'驱动托板',graphite, 0,my,R+9, 28,28,2,2)
    for (const x of [-11,11]) {
      hole('plate',x,my)
      hole(g+'-mount',x,my)
    }
    box(g+'-motor',g,L+'减速电机包络',metal, 0,side*(T-35),R,16,18,16,2)
    box(g+'-gear',g,L+'齿轮箱',rim, 0,side*(T-21),R,16,10,16)
    cylinder(g+'-shaft',g,L+'轴',metal, 0,side*(T-12),R,'y',3,8)
    cylinder(g+'-wheel',g,L+'驱动轮',rubber, 0,side*T,R,'y',2*R,16)
    cylinder(g+'-rim',g,L+'轮毂',rim, 0,side*(T+9),R,'y',R*1.28,2)
    cylinder(g+'-boss',g,L+'轴帽',graphite, 0,side*(T+11),R,'y',10,2)
    for (let i=0;i<6;i++) {
      const a = i*Math.PI/3
      cylinder(g+'-stud-'+i,g,L+'轮毂饰钉 '+(i+1),metal,
        R*.44*Math.cos(a),side*(T+10.45),R+R*.44*Math.sin(a),'y',3,0.9)
    }
  }

  // Bottom deck, rear support, and the five optical measurement points.
  box('pack','battery','电池包络',graphite,-48,0,lower-9,48,68,18,3)
  for (const x of [-64,-32]) for (const y of [-38,38]) hole('plate',x,y,4)
  cylinder('cast-wheel','caster','尾轮',rubber,-91,0,8,'y',16,12)
  for (const sign of [1,-1]) {
    box('cast-arm-'+(sign===1?'l':'r'),'caster','尾轮支臂',plate,-91,sign*8,12.5,8,2,15)
    cylinder('cast-shaft-'+(sign===1?'l':'r'),'caster','尾轮短轴',metal,-91,sign*6.5,8,'y',3,1)
  }
  box('cast-fork','caster','转向轮叉',metal, -91,0,21,12,18,2,1)
  cylinder('cast-post','caster','尾轮等高座',graphite,-91,0,(22+lower)/2,'z',14,lower-22)
  hole('plate',-91,0)
  hole('cast-post',-91,0)
  box('array','sensor','五路光电板',graphite, S,0,8.8,14,66,1.6,2)
  for (const y of [28,-28]) {
    const id='sensor-post-'+(y>0?'l':'r')
    cylinder(id,'sensor','探头定高柱',gold, S,y,(9.6+lower)/2,'z',8,lower-9.6)
    for (const part of ['plate','array',id]) hole(part,S,y)
  }
  const samples = [20,10,0,-10,-20].map((y,i)=>{
    box('probe-'+(i+1),'sensor','光电通道 '+(i+1),dark,S,y,6.5,6,5,3,0.7)
    return [S,y,5]
  })
  box('sensor-socket','sensor','光电信号座',plate,S,0,12.6,5,14,6,0.5)
  hole('plate',S,0,8)

  // The vendor outline is known. Positions of components and adhesive feet
  // are illustrative envelopes. The board itself is never drilled.
  for (const x of [-84,-23]) for (const y of [-30,30]) {
    box('foot-'+(-x)+(y>0?'l':'r'),'controller','绝缘支座',plate,x,y,upper+5,10,6,10,1)
  }
  box('mcu','controller','STM32F407G-DISC1',board,-53,0,pcb+.8,97,66,1.6)
  const surface=pcb+1.6
  for (const sign of [1,-1]) {
    const suffix=sign>0?'l':'r'
    box('port-'+suffix,'controller','扩展排针座',dark,-37.5,sign*27.94,surface+1.35,63.5,5.08,2.7)
    box('pin-'+suffix,'controller','排针包络',gold,-37.5,sign*27.94,surface+4.7,62,2.7,4)
  }
  box('cpu','controller','主控芯片',dark,-43,0,surface+1,15,15,2,.5)
  box('debug','controller','调试芯片',dark,-84,0,surface+1,10,10,2,.5)
  box('usb','controller','调试接口',metal,-98,0,surface+2,10,9,4,.4)
  for (const sign of [1,-1]) {
    const suffix=sign>0?'l':'r'
    box('button-'+suffix,'controller','按键座',metal,-63,sign*9,surface+1.2,6,6,2.4,.5)
    cylinder('key-'+suffix,'controller','按键',sign>0?'#2880bf':dark,-63,sign*9,surface+3.4,'z',3.5,2)
  }
  for (let i=0;i<4;i++) {
    const a=Math.PI*i/2
    box('led-'+i,'controller','状态灯 '+(i+1),[rim,green,led,'#d6554a'][i],
      -22+5*Math.cos(a),5*Math.sin(a),surface+.5,2,2,1)
  }
  box('drv-pad','driver','驱动隔离垫',plate,17,0,upper+1,20,20,2,1)
  box('drv','driver','双路驱动板包络',driver,17,0,upper+2.8,24,24,1.6,1)
  box('bridge','driver','电机驱动',dark,17,0,upper+4.6,8,9,2,.5)
  for (const sign of [1,-1]) {
    box('term-'+(sign>0?'l':'r'),'driver','驱动端子',green,17,sign*9,upper+7.1,20,5,7,.4)
  }

  if(carrier){
    // Reference-only insulated stand-off above the front of the deck.
    // Board normal +Z, J1 faces +X, decreasing pad number points to +Y.
    if(carrier.side!=='TOP'||carrier.contacts?.length!==14||
       carrier.contacts.some(({u,v,diameter,id},k)=>id!=='J'+(1+Math.floor(k/7))+'.'+(1+k%7)||
          !(Math.hypot(u-(k%7-3)*2.54,v-(Math.floor(k/7)-.5)*7.62)<.01&&diameter>0&&diameter<1.54))){
      errors.push({code:'CAD_CARRIER_DATUM',target:'carrier',hint:'检查转接板面向与孔距'});return result
    }
    box('carrier','carrier','五路转接板 · 厚度暂估',board,S,15,upper+4.8,13,22,1.6)
    box('carrier-foot','carrier','绝缘支撑预留区',plate,S,15,upper+2,3,18,4)
    for(const {u,v,diameter} of carrier.contacts)hole('carrier',S-v,15-u,diameter)
    for(const [n,offset] of [[1,3.81],[2,-3.81]]){
      box('socket-'+n,'carrier','J'+n+' 插座预留区',graphite,S+offset,15,upper+8.6,2.54,17.78,6)
    }
    result.carrier={origin:[S,15,round(upper+4.8)],profile:carrier,verifiedOnHardware:false}
    warnings.push({code:'CARRIER_REVIEW',target:'carrier',hint:'板厚、插座高度与固定方式暂估。未计入转接板质量和线束。'})
  }

  // Preliminary center of gravity and yaw inertia are mass-budget estimates.
  // Chassis is referenced to its bounding box and average density, no FEA.
  const masses = [['plate',65],['mcu',50],['pack',90],['cast-fork',25],['array',20],['drv',20],
    ['left-motor',45],['right-motor',45],['left-wheel',30],['right-wheel',30]].map(([id,g])=>{
      const p=parts.find(t=>t.id===id)
      return {id,g,center:p.center,size:p.size}
    })
  const totalG = masses.reduce((s,m)=>s+m.g,0)
  const centerOfMass = [0,1,2].map(i=>round(masses.reduce((s,m)=>s+m.g*m.center[i],0)/totalG))
  const yawInertia = masses.reduce((s,m)=>s+m.g*((m.center[0]-centerOfMass[0])**2+
    (m.center[1]-centerOfMass[1])**2+(m.size[0]**2+m.size[1]**2)/12),0)*1e-9
  result.metrics={deckLength:round(baseLength),deckWidth:round(baseWidth),deckThickness:3,deckHeight:lower,
    overall:[round(baseLength),round(2*T+24),round(Math.max(2*R,surface+6.7))],
    wheelClearance:5,travelPerTurn:round(2*Math.PI*R),sensorHeight:5,sensorPostLength:round(lower-9.6),
    casterPostLength:round(lower-22),samples,masses,totalG,centerOfMass,yawInertiaKgM2:round(yawInertia)}
  warnings.push({code:'CAD_ENVELOPES',target:'assembly',hint:'主控外形参考 ST 机械图。其余包络、安装面、轮轴、线束和质量均为假设，须按实物图纸复核。'},
    {code:'CAD_REVIEW_ONLY',target:'export',hint:'只提供设计评审模型。孔隙、紧固方式、支架公差、走线余量和离地标定待核，禁止直接投产。'})
  result.ok=true
  return result
}
