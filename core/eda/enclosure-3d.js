const maxBytes=20*1024*1024,maxTriangles=250000
const profile=(kind,heightMm,color)=>({kind,heightMm,color})

export function estimateComponent3D(comp){
  const {footprint,footprintLabel,value,manufacturerPart,ref='',name,w=0,h=0}=comp
  const text=[footprint,footprintLabel,value,manufacturerPart,ref,name].join(' ')
  // Named footprints identify the mating direction in their local coordinates.
  // 105017 and PH90 footprints open along the positive preview Z axis.
  if(/(?<![A-Z0-9])105017[- ]?0001(?![A-Z0-9])/i.test(text))
    return {...profile('micro-b',2.6,'#9BA5B4'),visualWidthMm:7.5,visualDepthMm:5}
  if(/(?<![A-Z0-9])KH-2\.54PH90-1X4P-L13\.8(?![A-Z0-9])/i.test(text))
    return {...profile('right-angle-header',2.5,'#1F242D'),visualWidthMm:10.16,visualDepthMm:2.5}
  if(/(?<![A-Z0-9])TS-1088-AR02026(?![A-Z0-9])/i.test(text))
    return {...profile('tactile-switch',2,'#30343B'),visualWidthMm:3.9,visualDepthMm:3}
  if(/TYPE[-_ ]?C|USB[-_ ]?C/i.test(text))return profile('usb-c',3.2,'#9BA5B4')
  if(/(?<![A-Z0-9])S1C80000NWGAC(?![A-Z0-9])|HC-49S_L11[.]0-W4[.]4/i.test(text))
    return {...profile('hc49s',3.5,'#B5BDC5'),visualWidthMm:11,visualDepthMm:4.4}
  if(/(?<![A-Z0-9])MC-306(?![A-Z0-9])|Q13MC3061001800/i.test(text))
    return {...profile('mc306',2.54,'#242832'),visualWidthMm:8,visualDepthMm:3.8}
  if(/XL-1608SURC-06/i.test(text))
    return {...profile('chip-led',.6,'#CF493D'),visualWidthMm:1.6,visualDepthMm:.8}
  if(/LED-0603G-FZ_GREEN/i.test(text))
    return {...profile('chip-led',.65,'#58A564'),visualWidthMm:1.6,visualDepthMm:.8}
  if(/HDR|PIN|HEADER|PH2|XH|(?<![\d.])[12]X\d|SWD/i.test(text)||/^[JH]\d/i.test(ref))return profile('header',8.5,'#1F242D')
  if(/QFP/i.test(text))return profile('qfp',1.6,'#1D222B')
  if(/QFN|DFN/i.test(text))return profile('qfn',.9,'#1D222B')
  if(/\b(?:SOIC|SOP|SSOP|TSSOP|MSOP|ESOP|HSOP|SOJ)[-_ ]?\d/i.test(text))return profile('soic',1.65,'#1D222B')
  if(/\bDIP[-_ ]?\d/i.test(text))return profile('dip',3.6,'#1D222B')
  if(/SOT-?223|TO-?(252|220)/i.test(text))return profile('sot223',1.8,'#1F242E')
  if(/SOT-?23|SOD/i.test(text))return profile('sot23',1.1,'#1D222B')
  if(/XTAL|CRYSTAL|3225|5032|HC-?49/i.test(text)||/^[YX]\d/i.test(ref))return profile('crystal',/HC-?49/i.test(text)?3.5:.8,'#C5CDD8')
  if(/LED|0603.*SURC|发光|鍙戝厜/i.test(text)||/^D\d/i.test(ref))return profile('led',.8,'#F5B041')
  if(/IND|CD54|NR\d/i.test(text)||/^L\d/i.test(ref))return profile('inductor',Math.min(5,Math.max(1.2,Math.min(w,h)*.45)),'#39414F')
  if(/6\.3X|8X|10X|CASE-[CD]|ECAP/i.test(text))return profile('ecap',6.5,'#B7C0CC')
  const size=text.match(/0402|0603|0805|1206/)?.[0]
  if(size||/^[RC]\d/i.test(ref))return profile('smd-passive',({'0402':.4,'0603':.55,'0805':.85,'1206':1.1})[size]??.65,/^C/i.test(ref)?'#B88958':'#252B36')
  // Size is only a fallback. Large inductors and explicit QFN packages take priority.
  if(Math.min(w,h)>=6||comp.pinCount>=24)return profile('qfp',1.6,'#1D222B')
  return profile('ic',1.5,'#202631')
}

function boardFrame({outline=[],width,height}){
  let minX=Infinity,minY=Infinity,maxX=-Infinity,maxY=-Infinity
  for(const chain of outline)for(const [x,y] of chain){
    minX=Math.min(minX,x);maxX=Math.max(maxX,x)
    minY=Math.min(minY,y);maxY=Math.max(maxY,y)
  }
  if(minX===Infinity){minX=minY=0;maxX=width;maxY=height}
  if(!Number.isFinite(minX+maxX+minY+maxY)||maxX<=minX||maxY<=minY)throw Error('板框尺寸无效')
  return {bounds:{minX,maxX,minY,maxY},center:[(minX+maxX)/2,(minY+maxY)/2],originMode:'top-left'}
}

// Same millimetre XY coordinates as board-loader and pcb-canvas (Y down).
// Scene Z=0 is the copper top. Add boardTopZ to convert scene Z to shell Z.
export function buildBoard3DScene(board,bom=[]){
  const {name,width,height,outline=[],pads=[],tracks=[],vias=[],holes=[],layers=[],silkscreen=[]}=board
  const thicknessMm=1.6
  const layerCount=layers.length>=4||layers.some(l=>/^INNER_/i.test(l))?4:Math.max(2,layers.length)
  const upper=value=>String(value??'').toUpperCase()
  const index=key=>new Map(bom.filter(row=>row?.[key]).map(row=>[upper(row[key]),row]))
  const byRef=index('ref'),byPart=index('part'),byFootprint=index('footprint')
  const positive=n=>Number.isFinite(n)&&n>0
  const components=(board.components??[]).map(c=>{
    const p=estimateComponent3D(c),isBottom=c.layer==='BOTTOM'
    const item=byRef.get(upper(c.ref))??byPart.get(upper(c.part))??byFootprint.get(upper(c.footprint))
    const [heightMm,heightSource]=positive(c.heightMm)?[c.heightMm,'component']:
      positive(item?.heightMm)?[item.heightMm,'cloud']:[p.heightMm,'estimated']
    const w=c.bodyWidthMm??item?.bodyWidthMm,h=c.bodyHeightMm??item?.bodyHeightMm
    return {...c,...p,heightMm,heightSource,has3DModel:Boolean(c.has3DModel||item?.has3DModel),
      ...(positive(w)&&positive(h)?{bodyWidthMm:w,bodyHeightMm:h,w,h}:{}),
      isBottom,zBaseMm:isBottom?-thicknessMm:0,zTopMm:isBottom?-(thicknessMm+heightMm):heightMm}
  })
  return {name,width,height,...boardFrame(board),thicknessMm,outline,pads,tracks,vias,holes,layers,layerCount,components,silkscreen}
}

function extents(){
  let minX=Infinity,minY=Infinity,minZ=Infinity,maxX=-Infinity,maxY=-Infinity,maxZ=-Infinity
  return {
    add(x,y,z){
      if(![x,y,z].every(Number.isFinite))throw Error('外壳坐标无效')
      minX=Math.min(minX,x);maxX=Math.max(maxX,x)
      minY=Math.min(minY,y);maxY=Math.max(maxY,y)
      minZ=Math.min(minZ,z);maxZ=Math.max(maxZ,z)
    },
    bounds(){
      const width=maxX-minX,depth=maxY-minY,height=maxZ-minZ
      if(!Number.isFinite(width+depth+height))throw Error('外壳缺少有效坐标')
      return {minX,maxX,minY,maxY,minZ,maxZ,width,depth,height}
    }
  }
}

function* asciiTriangles(text){
  // Sticky matches ensure a damaged facet can't silently disappear from the mesh.
  const number='([+-]?(?:\\d+(?:\\.\\d*)?|\\.\\d+)(?:[eE][+-]?\\d+)?)'
  const vector=[number,number,number].join('\\s+')
  const normal=new RegExp('facet\\s+normal\\s+'+vector+'\\s+outer\\s+loop\\s+','iy')
  const vertex=new RegExp('vertex\\s+'+vector+'\\s+','iy')
  let pos=0
  function take(re){
    re.lastIndex=pos
    const match=re.exec(text)
    if(!match)throw Error('ASCII STL 面片损坏')
    pos=re.lastIndex
    return match.slice(1).map(Number)
  }
  take(/^\s*solid\b[^\r\n]*?(?=\bfacet\s+normal\b|[\r\n])\s*/iy)
  while(text.slice(pos,pos+5).toLowerCase()==='facet'){
    if(!take(normal).every(Number.isFinite))throw Error('STL 法线无效')
    const tri=[...take(vertex),...take(vertex),...take(vertex)]
    take(/endloop\s+endfacet\s+/iy)
    yield tri
  }
  take(/endsolid\b[^\r\n]*(?:[\r\n]\s*)?$/iy)
}

export function parseStl(buffer){
  if(!Buffer.isBuffer(buffer)||!buffer.length||buffer.length>maxBytes)throw Error('STL 为空或超过 20 MiB')
  const count=buffer.length>=84?buffer.readUInt32LE(80):0
  const triangles=[],box=extents()
  let hasArea=false
  function add(t){
    if(triangles.length>=maxTriangles)throw Error('STL 超过 250000 个三角形')
    for(let i=0;i<9;i+=3)box.add(t[i],t[i+1],t[i+2])
    if(!hasArea){
      const a=t[3]-t[0],b=t[4]-t[1],c=t[5]-t[2],d=t[6]-t[0],e=t[7]-t[1],f=t[8]-t[2]
      hasArea=a*e!==b*d||b*f!==c*e||a*f!==c*d
    }
    triangles.push(t)
  }
  // A binary header can also begin with "solid".
  if(count&&count<=maxTriangles&&buffer.length>=84+count*50){
    for(let i=0;i<count;i++){
      const start=84+i*50,tri=[]
      for(let j=0;j<12;j++){
        const v=buffer.readFloatLE(start+j*4)
        if(j>=3)tri.push(v)
        else if(!Number.isFinite(v))throw Error('STL 法线无效')
      }
      add(tri)
    }
  }else{
    if(buffer.includes(0))throw Error('二进制 STL 长度或三角形数量无效')
    for(const tri of asciiTriangles(buffer.toString('utf8')))add(tri)
  }
  const triangleCount=triangles.length,previewPositions=[]
  if(!hasArea)throw Error('STL 缺少有效三角形')
  const samples=Math.min(triangleCount,24000)
  for(let i=0;i<samples;i++)previewPositions.push(...triangles[Math.floor(i*triangleCount/samples)])
  return {format:'stl',triangleCount,triangles,previewPositions,bounds:box.bounds()}
}

export function parseStepShell(text){
  if(typeof text!=='string'||Buffer.byteLength(text)>maxBytes||!/^\s*ISO-10303-21;/i.test(text))throw Error('STEP 文件头无效或超过 20 MiB')
  const points=new Map(),placements=new Map(),circles=[],box=extents()
  const numeric=s=>/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[ed][+-]?\d+)?$/i.test(s)?Number(s.replace(/d/i,'e')):NaN
  // Strip comments and quoted labels before splitting entities. References may be forward.
  const source=text.replace(/\/\*[\s\S]*?(?:\*\/|$)|'(?:[^']|'')*'/g,s=>s[0]==='/'?' ':"''")
  const entity=/#(\d+)\s*=\s*(CARTESIAN_POINT|AXIS2_PLACEMENT_3D|CIRCLE|CYLINDRICAL_SURFACE)\s*\(([^;]{1,1024})\)\s*;/gi
  for(const [,id,type,args] of source.matchAll(entity)){
    const fields=args.replace(/^\s*(?:''|\$)\s*,\s*/, '').trim()
    switch(type.toUpperCase()){
      case 'CARTESIAN_POINT':{
        if(!fields.startsWith('(')||!fields.endsWith(')'))break
        const xyz=fields.slice(1,-1).split(',').map(s=>numeric(s.trim()))
        if(xyz.length!==3||!xyz.every(Number.isFinite))break
        points.set(id,xyz)
        box.add(...xyz)
        break
      }
      case 'AXIS2_PLACEMENT_3D':placements.set(id,fields.match(/^#(\d+)/)?.[1]);break
      default:{
        const match=fields.match(/^#(\d+)\s*,\s*(\S+)$/)
        if(!match)break
        const r=numeric(match[2])
        if(r>=.6&&r<=4)circles.push([match[1],r])
      }
    }
  }
  if(!points.size)throw Error('STEP 缺少有效的三维点')
  const bosses=new Map()
  for(const [axis,r] of circles){
    const p=points.get(placements.get(axis)??axis)
    if(!p)continue
    const [x,y]=p
    bosses.set([x,y,r].join(','),{x,y,r})
  }
  return {format:'step',bounds:box.bounds(),pointCount:points.size,bosses:[...bosses.values()]}
}

// Clip an STL triangle to a half-space, interpolating Z at each crossing.
function clip(vertices,axis,limit,sign){
  const out=[]
  let a=vertices.at(-1)
  for(const b of vertices){
    const inside=sign*(b[axis]-limit)>=0
    if(inside!==(sign*(a[axis]-limit)>=0)){
      const t=(limit-a[axis])/(b[axis]-a[axis])
      out.push(a.map((n,i)=>n+t*(b[i]-n)))
    }
    if(inside)out.push(b)
    a=b
  }
  return out
}

function roofQuery(triangles=[],boardTopZ,roofZ){
  const low=boardTopZ-.1,faces=[]
  for(const t of triangles){
    if(Math.max(t[2],t[5],t[8])<low||Math.min(t[2],t[5],t[8])>=roofZ)continue
    if(Math.abs((t[3]-t[0])*(t[7]-t[1])-(t[6]-t[0])*(t[4]-t[1]))<1e-12)continue
    faces.push({t,minX:Math.min(t[0],t[3],t[6]),maxX:Math.max(t[0],t[3],t[6]),
      minY:Math.min(t[1],t[4],t[7]),maxY:Math.max(t[1],t[4],t[7])})
  }
  return (x,y,{w=0,h=0,angle=0})=>{
    const a=angle*Math.PI/180,c=Math.cos(a),s=Math.sin(a)
    const dx=(Math.abs(w*c)+Math.abs(h*s))/2,dy=(Math.abs(w*s)+Math.abs(h*c))/2
    let z=roofZ
    for(const {t,minX,maxX,minY,maxY} of faces){
      if(maxX<x-dx||minX>x+dx||maxY<y-dy||minY>y+dy)continue
      let poly=[]
      for(let i=0;i<9;i+=3){
        const u=t[i]-x,v=t[i+1]-y
        poly.push([u*c+v*s,v*c-u*s,t[i+2]])
      }
      // Z varies linearly over a triangle. Its minimum is at a clipped vertex.
      poly=clip(clip(poly,0,-w/2,1),0,w/2,-1)
      poly=clip(clip(poly,1,-h/2,1),1,h/2,-1)
      for(const p of clip(poly,2,low,1))z=Math.min(z,p[2])
    }
    return z
  }
}

const mm=n=>+n.toFixed(9)
// Shell coordinates in mm. The substrate spans [seatZ, boardTopZ]. Positive
// offsetZ lifts the entire board, increasing the space for bottom components.
export function checkEnclosureFit(board,shell,options={}){
  const {offsetX=0,offsetY=0,offsetZ=0,wallMm=1.5,boardThicknessMm=1.6,minClearanceMm=.5,holeToleranceMm=.5}=options
  const b=shell.bounds
  if(![offsetX,offsetY,offsetZ,wallMm,boardThicknessMm,minClearanceMm,holeToleranceMm,
    b.minX,b.minY,b.minZ,b.maxX,b.maxY,b.maxZ].every(Number.isFinite)||
    wallMm<0||boardThicknessMm<=0||minClearanceMm<0||holeToleranceMm<0)throw Error('外壳尺寸或装配参数无效')
  const scene=buildBoard3DScene(board,options.bom||[]),{bounds,center}=scene
  const tx=(b.minX+b.maxX)/2+offsetX-center[0],ty=(b.minY+b.maxY)/2+offsetY-center[1]
  const minX=b.minX+wallMm,maxX=b.maxX-wallMm,minY=b.minY+wallMm,maxY=b.maxY-wallMm
  const floorZ=b.minZ+wallMm,roofZ=b.maxZ-wallMm,seatZ=floorZ+offsetZ,boardTopZ=seatZ+boardThicknessMm
  const cavity={minX,maxX,minY,maxY,floorZ,seatZ,boardTopZ,roofZ}
  const margins={left:bounds.minX+tx-minX,right:maxX-bounds.maxX-tx,top:bounds.minY+ty-minY,bottom:maxY-bounds.maxY-ty}
  const minEdgeMarginMm=mm(Math.min(...Object.values(margins)))
  const edgeViolations=Object.entries(margins).filter(([,n])=>mm(n)<0).map(([side,n])=>({side,overflowMm:mm(-n)}))
  const roofAt=roofQuery(shell.triangles,boardTopZ,roofZ),collisions=[]
  let maxComponentHeightMm=0
  for(const c of scene.components){
    const {ref,heightMm,isBottom}=c,x=c.x+tx,y=c.y+ty
    maxComponentHeightMm=Math.max(maxComponentHeightMm,heightMm)
    const surfaceZ=isBottom?floorZ:roofAt(x,y,c)
    const availableHeightMm=mm((isBottom?seatZ-floorZ:surfaceZ-boardTopZ)-minClearanceMm)
    const excessMm=mm(heightMm-availableHeightMm)
    if(excessMm>0)collisions.push({ref,kind:c.kind,layer:isBottom?'BOTTOM':'TOP',x,y,heightMm,heightSource:c.heightSource,surfaceZ,availableHeightMm,excessMm})
  }
  const holeChecks=[]
  if(shell.bosses?.length)for(const hole of scene.holes){
    const x=hole.x+tx,y=hole.y+ty
    let distanceMm=Infinity,boss
    for(const candidate of shell.bosses){
      const d=Math.hypot(x-candidate.x,y-candidate.y)
      if(d<distanceMm){distanceMm=d;boss=candidate}
    }
    holeChecks.push({x,y,boss,distanceMm:mm(distanceMm),aligned:mm(distanceMm)<=holeToleranceMm})
  }
  const misaligned=holeChecks.filter(h=>!h.aligned)
  const boardExcessMm=mm(Math.max(0,floorZ-seatZ,boardTopZ-roofZ))
  const passed=!(edgeViolations.length||collisions.length||misaligned.length||boardExcessMm)
  const summary={passed,edgeCount:edgeViolations.length,collisionCount:collisions.length,
    misalignedHoleCount:misaligned.length,boardExcessMm,minEdgeMarginMm,maxComponentHeightMm}
  const sides={left:'左',right:'右',top:'上',bottom:'下'}
  const aiPromptDraft=[passed?'外壳装配预检通过，请复核实际封装高度及安装公差。':'外壳装配存在干涉，请给出调整方案并保留电气连接。',
    '板边最小余量 '+minEdgeMarginMm+' mm，器件要求净空 '+minClearanceMm+' mm。',
    ...edgeViolations.map(e=>sides[e.side]+'侧板边超出内壁 '+e.overflowMm+' mm。'),
    ...(boardExcessMm?['PCB 基板超出腔体高度范围 '+boardExcessMm+' mm。']:[]),
    ...collisions.map(c=>c.ref+' 与'+(c.layer==='TOP'?'顶盖':'底盖')+'干涉，超高 '+c.excessMm+' mm。'),
    ...misaligned.map(h=>'安装孔 ('+mm(h.x)+', '+mm(h.y)+') 与最近安装柱偏差 '+h.distanceMm+' mm。')].join('\n')
  return {passed,summary,cavity,minEdgeMarginMm,edgeViolations,maxComponentHeightMm,collisions,holeChecks,aiPromptDraft}
}
