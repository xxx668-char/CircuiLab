import fs from 'node:fs/promises'
import path from 'node:path'
import JSZip from 'jszip'
import {convertAltium} from './jlc-bridge.js'
export {createSyntheticLargeBoard} from './fixture.js'
const empty = name=>({name,layers:[],nets:[],outline:[],components:[],pads:[],vias:[],tracks:[],holes:[],silkscreen:[]})
const layerName = name => name==='B.Cu'?'BOTTOM':name==='F.Cu'?'TOP':name==='*.Cu'?'ALL':name?.replace(/^In(\d+)\.Cu$/,'INNER_$1')
const unique=a=>[...new Set(a.filter(Boolean))]
function finish(b) {
  const points = b.outline.flat()
  if(!points.length){
    for(const o of [...b.pads,...b.components,...b.vias])points.push([o.x-o.w/2,o.y-o.h/2],[o.x+o.w/2,o.y+o.h/2])
    for(const t of b.tracks)points.push([t.x1,t.y1],[t.x2,t.y2])
    b.estimatedBounds=true
  }
  if(!points.length)throw Error('文件中没有可识别的板图')
  let left=Infinity,top=Infinity,right=-Infinity,bottom=-Infinity
  for(const [x,y] of points){
    left=Math.min(left,x);top=Math.min(top,y);right=Math.max(right,x);bottom=Math.max(bottom,y)
  }
  b.width=+(right-left||1).toFixed(6);b.height=+(bottom-top||1).toFixed(6)
  if(!Number.isFinite(left+top+b.width+b.height))throw Error('板图坐标异常')
  b.origin={x:left,y:top}
  for(const p of b.outline.flat()){p[0]-=left;p[1]-=top}
  if(!b.outline.length)b.outline=[[[0,0],[b.width,0],[b.width,b.height],[0,b.height],[0,0]]]
  for(const o of [...b.components,...b.pads,...b.vias,...b.holes,...b.silkscreen]){o.x-=left;o.y-=top}
  for(const t of b.tracks){t.x1-=left;t.y1-=top;t.x2-=left;t.y2-=top}
  b.layers=unique([...b.layers,...b.tracks.map(t=>t.layer),...b.pads.map(p=>p.layer)]).filter(l=>l!=='ALL')
  if(!b.layers.length)b.layers=['TOP','BOTTOM']
  b.nets=unique([...b.nets,...b.tracks,...b.pads,...b.vias].map(o=>typeof o==='string'?o:o.net))
  return b
}
export function sexpr(text,kind='kicad_pcb'){
  const stack=[[]]
  for(const [token] of text.matchAll(/"(?:\\.|[^"\\])*"|;[^\n]*|[()]|[^\s()";]+/g)){
    if(token==='('){const n=[];stack.at(-1).push(n);stack.push(n)}
    else if(token===')'){if(stack.length===1)throw Error('括号不匹配');stack.pop()}
    else if(token[0]!==';')stack.at(-1).push(token[0]==='"'?token.slice(1,-1).replace(/\\(["\\])/g,'$1'):token)
  }
  if(stack.length!==1||stack[0].length!==1||stack[0][0]?.[0]!==kind)throw Error('KiCad 文档不完整')
  return stack[0][0]
}
export function validateSchematic(text){
  const root=sexpr(text,'kicad_sch')
  if(!root.some(o=>o[0]==='symbol')||!root.some(o=>o[0]==='lib_symbols'))throw Error('原理图缺少器件实例或符号库')
}
const children=(o,k)=>o.filter(i=>Array.isArray(i)&&i[0]===k)
const child=(o,k)=>children(o,k)[0]||[]
const val=(o,k)=>child(o,k)[1]
const xy=(o,k)=>child(o,k).slice(1,3).map(Number)
const silkLayer=name=>name==='F.SilkS'?'TOP':name==='B.SilkS'?'BOTTOM':null
const rect=([x,y],[u,v])=>[[x,y],[u,y],[u,v],[x,v],[x,y]]
function place(c,x,y){
  const a=-(c.angle||0)*Math.PI/180
  return {x:c.x+x*Math.cos(a)-y*Math.sin(a),y:c.y+x*Math.sin(a)+y*Math.cos(a)}
}
export function parseKicad(text,name='板图.kicad_pcb'){
  const root=sexpr(text),b=empty(name),map=new Map(children(root,'net').map(n=>[n[1],n[2]??n[1]]))
  const net=o=>map.get(val(o,'net'))??child(o,'net')[2]??val(o,'net')??''
  b.paper=val(root,'paper');b.nets=[...map.values()]
  b.layers=child(root,'layers').slice(1).filter(l=>l[1]?.endsWith('.Cu')).map(l=>layerName(l[1]))
  for(const o of root.slice(1)){
    if(!Array.isArray(o))continue
    const layer=layerName(val(o,'layer'))
    if(layer==='Edge.Cuts'){
      const a=xy(o,'start'),z=xy(o,'end')
      if(o[0]==='gr_line')b.outline.push([a,z])
      if(o[0]==='gr_rect')b.outline.push(rect(a,z))
      if(o[0]==='gr_poly'){const pts=children(child(o,'pts'),'xy').map(p=>p.slice(1,3).map(Number));if(pts.length)b.outline.push([...pts,[...pts[0]]])}
    }
    if(['module','footprint'].includes(o[0])){
      const [x,y]=xy(o,'at'),angle=+child(o,'at')[3]||0
      const prop=k=>children(o,'property').find(p=>p[1]===k)?.[2]??children(o,'fp_text').find(p=>p[1]===k.toLowerCase())?.[2]
      const ref=prop('Reference')||'X'+(b.components.length+1)
      const c={x,y,angle,ref,footprint:o[1],locked:o.includes('locked')||val(o,'locked')==='yes',value:prop('Value')||o[1],layer,w:1,h:1}
      const part=prop('LCSC Part #')||prop('LCSC')||prop('Supplier Part')
      if(part)c.part=part
      for(const p of children(o,'pad')){
        const [dx,dy]=xy(p,'at'),[w,h]=xy(p,'size'),drill=+child(p,'drill').find((v,i)=>i>0&&Number.isFinite(+v))||0
        const pad={...place(c,dx,dy),w,h,ref,num:p[1],angle:-(+child(p,'at')[3]||0),net:net(p),drill,
          layer:drill?'ALL':layerName(val(p,'layers'))||layer,round:p[3]==='circle',
          ...(drill?{plated:p[2]==='thru_hole',slot:child(p,'drill')[1]==='oval'}:{})}
        ;(p[2]==='np_thru_hole'?b.holes:b.pads).push(pad)
        c.w=Math.max(c.w,2*Math.abs(dx)+w);c.h=Math.max(c.h,2*Math.abs(dy)+h)
      }
      const marking=[...children(o,'property').filter(p=>p[1]==='Reference'),
        ...children(o,'fp_text').filter(p=>p[1]==='reference')].find(p=>silkLayer(val(p,'layer'))&&
          !p.includes('hide')&&!child(p,'effects').includes('hide')&&!child(p,'hide').length&&!child(child(p,'effects'),'hide').length)
      if(marking){
        const [dx,dy]=xy(marking,'at'),effects=child(marking,'effects'),[width,height]=xy(child(effects,'font'),'size')
        const justify=child(effects,'justify')
        if(Number.isFinite(dx+dy)&&height>0)b.silkscreen.push({
          ...place(c,dx,dy),text:ref,layer:silkLayer(val(marking,'layer')),angle:-(+child(marking,'at')[3]||0),
          width,height,mirror:justify.includes('mirror'),align:justify.includes('left')?'left':justify.includes('right')?'right':'center',
          vertical:justify.includes('top')?'top':justify.includes('bottom')?'bottom':'middle'
        })
      }
      c.angle=-angle
      b.components.push(c)
    }
    if(o[0]==='segment'){
      const [x1,y1]=xy(o,'start'),[x2,y2]=xy(o,'end')
      b.tracks.push({x1,y1,x2,y2,layer,width:+val(o,'width'),net:net(o),index:b.tracks.length,locked:o.includes('locked')||val(o,'locked')==='yes'})
    }
    if(o[0]==='via'){
      const [x,y]=xy(o,'at'),w=+val(o,'size')
      b.vias.push({locked:o.includes('locked')||val(o,'locked')==='yes',x,y,w,h:w,drill:+val(o,'drill'),layer:'ALL',round:true,net:net(o)})
    }
  }
  return finish(b)
}
const copper = i=>+i===1?'TOP':+i===2?'BOTTOM':+i===12?'ALL':i>=15&&i<=46?'INNER_'+(i-14):null
export function records(text){
  return text.replace(/^\uFEFF/,'').split(/\|\s*(?=\{\s*"type"\s*:)|\r?\n/).flatMap((raw,index)=>{
    const line=raw.trim().replace(/(?<!\|)\|$/,'')
    if(!line)return []
    const sep=line.indexOf('||')
    if(sep<0)throw Error('无法识别第 '+(index+1)+' 条 EDA 记录')
    const {type,id}=JSON.parse(line.slice(0,sep))
    return [{type,id,data:JSON.parse(line.slice(sep+2)||'{}'),index}]
  })
}
export function parseEpcb2(text,name='板图.epcb2',library=new Map()){
  const b=empty(name),all=records(text),mm=v=>+v*.0254
  const start=all.findLastIndex(r=>r.type==='DOCHEAD'&&r.data?.docType==='PCB')
  const rows=all.slice(Math.max(0,start))
  const devices=new Map()
  let fp,deviceId
  for(const row of all.slice(0,Math.max(0,start))){
    if(row.type==='DOCHEAD'){
      fp=row.data.docType==='FOOTPRINT'?[]:null
      deviceId=row.data.docType==='DEVICE'?row.data.uuid:undefined
      if(fp)library.set(row.data.uuid,fp)
    }else if(fp)fp.push(row)
    else if(deviceId&&row.type==='META')devices.set(deviceId,row.data.attributes||{})
  }
  const attrs=new Map(),pinNets=new Map()
  for(const {type,id,data:d} of rows){
    if(type==='ATTR'){
      if(!attrs.has(d.parentId))attrs.set(d.parentId,Object.create(null))
      attrs.get(d.parentId)[d.key]=d.value
    }
    if(type==='PAD_NET'){
      const [,comp,num]=JSON.parse(id)
      pinNets.set(comp+':'+num,d.padNet)
      b.nets.push(d.padNet)
    }
  }
  function pad(d,c){
    const p=d.defaultPad||{};let w=mm(p.width||d.width||30),h=mm(p.height||d.height||30)
    let x=mm(d.centerX),y=-mm(d.centerY),angle=d.padAngle||0
    const drill=mm(d.hole?.diameter||d.hole?.width||0)
    if(p.padType?.startsWith('POLY')&&p.path){
      const points=p.path.flat(3).filter(Number.isFinite).map(mm)
      const xs=points.filter((_,i)=>!(i%2)),ys=points.filter((_,i)=>i%2)
      const u=(Math.max(...xs)+Math.min(...xs))/2,v=(Math.max(...ys)+Math.min(...ys))/2
      w=Math.max(...xs)-Math.min(...xs);h=Math.max(...ys)-Math.min(...ys)
      if(Math.hypot(u-x,v+y)<Math.hypot(u,v)){x=u;y=-v;angle=0}
      else ({x,y}=place({x,y,angle},u,-v))
    }
    // Native backside components mirror footprint Y before applying board rotation.
    const bottom=c?.layer==='BOTTOM'
    b.pads.push({...c?place(c,x,bottom?-y:y):{x,y},w,h,drill,round:p.padType==='ELLIPSE',num:d.num,ref:c?.ref,
      angle:(bottom?angle:-angle)-(c?.angle||0),layer:drill?'ALL':c?.layer||copper(d.layerId)||'TOP',
      net:pinNets.get(c?.id+':'+d.num)||d.netName,
      ...(drill?{plated:d.layerId===12&&d.plated!==false,slot:d.hole?.holeType==='SLOT'}:{})})
  }
  for(const {type,id,data:d,index} of rows){
    const layer=copper(d.layerId),net=d.netName
    if(type==='NET')b.nets.push(net||d.name||id)
    if(type==='LAYER'&&d.enabled!==false&&d.used!==false&&d.use!==false){
      const layerId=d.layerId??String(id).match(/^\["LAYER",\s*(\d+)\]$/)?.[1]??id
      b.layers.push(copper(layerId))
    }
    if(type==='POUR'&&layer){
      b.layers.push(layer)
      b.pours??=[]
      b.pours.push({layer,net})
    }
    if(type==='COMPONENT'){
      const a=attrs.get(id)||d.attrs||{}
      // PCB instances can reference the DEVICE document instead of repeating
      // its value. An explicit instance value always takes precedence.
      const device=devices.get(a.Device)
      const value=a.Value??d.attrs?.Value??device?.Value??a.Name??a.Footprint
      const c={id,locked:!!d.locked,x:mm(d.x),y:-mm(d.y),ref:a.Designator||d.designator||id,value,angle:d.angle||0,layer:layer||'TOP',w:2,h:2}
      c.footprint=a['Supplier Footprint']||a['Footprint Name']||a.Footprint
      c.part=a['Supplier Part']||a.LCSC||device?.['Supplier Part']
      const manufacturerPart=a['Manufacturer Part']||device?.['Manufacturer Part']
      if(typeof manufacturerPart==='string'&&manufacturerPart.trim())c.manufacturerPart=manufacturerPart.trim()
      const footprintRows=library.get(a.Footprint)??[]
      const title=footprintRows.find(row=>row.type==='META')?.data?.title
      if(typeof title==='string'&&title.trim())c.footprintLabel=title.trim()
      b.components.push(c)
      for(const r of footprintRows)if(r.type==='PAD'){
        pad(r.data,c)
        c.w=Math.max(c.w,2*Math.abs(mm(r.data.centerX)));c.h=Math.max(c.h,2*Math.abs(mm(r.data.centerY)))
      }
    }
    if(type==='PAD')pad(d)
    if(type==='VIA'){
      const w=mm(d.viaDiameter)
      b.vias.push({locked:!!d.locked||!!d.viaType&&d.viaType!=='NORMAL',index,x:mm(d.centerX),y:-mm(d.centerY),w,h:w,net,layer:'ALL',round:true,drill:mm(d.holeDiameter)})
    }
    if(type==='LINE'){
      const x1=mm(d.startX),y1=-mm(d.startY),x2=mm(d.endX),y2=-mm(d.endY)
      if(+d.layerId===11)b.outline.push([[x1,y1],[x2,y2]])
      else if(layer)b.tracks.push({x1,y1,x2,y2,width:mm(d.width),net,layer,index,locked:d.locked})
    }
    if(type==='POLY'&&(d.polyType==='BOARD_OUTLINE'||+d.layerId===11)){
      const p=d.path
      if(p[0]==='R')b.outline.push(rect([mm(p[1]),-mm(p[2])],[mm(p[1]+p[3]),-mm(p[2])+mm(p[4])]))
      else{
        const line=[]
        for(let i=0;i<p.length;){
          if(p[i]==='ARC'){i+=2;continue}
          if(typeof p[i]!=='number'){i++;continue}
          line.push([mm(p[i++]),-mm(p[i++])])
        }
        if(line.length)b.outline.push(line)
      }
    }
  }
  const componentIds=new Set(b.components.map(c=>c.id))
  for(const {type,data:d} of rows){
    const designator=type==='ATTR'&&d.key==='Designator'&&d.valueVisible&&componentIds.has(d.parentId)
    if(!designator&&type!=='STRING')continue
    const layer=+d.layerId===3?'TOP':+d.layerId===4?'BOTTOM':null
    const text=designator?d.value:d.text,height=mm(d.fontSize)
    if(!layer||typeof text!=='string'||!text.trim()||![d.x,d.y,height].every(Number.isFinite)||!(height>0))continue
    const origin=d.origin||'CENTER_MIDDLE'
    b.silkscreen.push({text,x:mm(d.x),y:-mm(d.y),angle:-(+d.angle||0),layer,height,width:height,mirror:!!d.mirror,
      align:origin.startsWith('LEFT')?'left':origin.startsWith('RIGHT')?'right':'center',
      vertical:origin.endsWith('TOP')?'top':origin.endsWith('BOTTOM')?'bottom':'middle'})
  }
  for(const c of b.components)c.angle=-c.angle
  if(!b.layers.filter(Boolean).length)b.layers=['TOP','BOTTOM']
  return finish(b)
}
function parseAltiumDim(value) {
  const s = String(value ?? '').trim()
  if (!s) return NaN
  const match = s.match(/^([+-]?\d+(?:\.\d+)?)(mm|mil|in)?$/i)
  if (!match) return NaN
  const n = Number(match[1])
  const unit = (match[2] || 'mil').toLowerCase()
  return unit === 'mm' ? n : unit === 'in' ? n * 25.4 : n * 0.0254
}
export function parseAltiumAsciiPcb(text, name = 'PCB1.PcbDoc') {
  if (!text || text.includes('\u0000') || !/\|RECORD=/i.test(text)) {
    throw Error('检测到二进制 Altium .PcbDoc 文件；请在 Altium Designer 中另存为 ASCII 格式或导出 KiCad/ODB++ 后再打开')
  }
  const b = empty(name)
  const mapLayer = (v) => {
    const u = String(v || '').toUpperCase()
    if (u === 'TOP' || u === 'TOPLAYER') return 'TOP'
    if (u === 'BOTTOM' || u === 'BOTTOMLAYER') return 'BOTTOM'
    if (u === 'MID1' || u === 'INNER_1' || u === 'INTERNALPLANE1') return 'INNER_1'
    if (u === 'MID2' || u === 'INNER_2' || u === 'INTERNALPLANE2') return 'INNER_2'
    if (u === 'MULTILAYER' || u === 'ALL') return 'ALL'
    return null
  }
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim()
    if (!line.startsWith('|')) continue
    const fields = {}
    for (const part of line.slice(1).split('|')) {
      const eq = part.indexOf('=')
      if (eq > 0) fields[part.slice(0, eq).toUpperCase()] = part.slice(eq + 1)
    }
    const kind = String(fields.RECORD || '').toUpperCase()
    if (kind === 'BOARD') {
      const w = parseAltiumDim(fields.WIDTH), h = parseAltiumDim(fields.HEIGHT)
      if (Number.isFinite(w) && Number.isFinite(h) && w > 0 && h > 0) {
        b.width = w; b.height = h
      }
      if (fields.BOARDNAME) b.name = fields.BOARDNAME
      if (Number(fields.LAYERCOUNT) === 4) b.layers = ['TOP', 'INNER_1', 'INNER_2', 'BOTTOM']
      else b.layers = ['TOP', 'BOTTOM']
    } else if (kind === 'NET' && fields.NAME) {
      if (!b.nets.includes(fields.NAME)) b.nets.push(fields.NAME)
    } else if (kind === 'COMPONENT') {
      const x = parseAltiumDim(fields.X), y = parseAltiumDim(fields.Y)
      if (!Number.isFinite(x + y)) continue
      b.components.push({
        id: fields.ID || fields.SOURCEDESIGNATOR,
        ref: fields.SOURCEDESIGNATOR || '',
        footprint: fields.PATTERN || '',
        value: fields.COMMENT || '',
        layer: mapLayer(fields.LAYER) || 'TOP',
        x, y,
        angle: Number(fields.ROTATION || 0),
        w: 0, h: 0,
      })
    } else if (kind === 'PAD') {
      const x = parseAltiumDim(fields.X), y = parseAltiumDim(fields.Y)
      const w = parseAltiumDim(fields.XSIZE), h = parseAltiumDim(fields.YSIZE)
      if (!Number.isFinite(x + y + w + h)) continue
      const drill = parseAltiumDim(fields.HOLESIZE)
      const layer = mapLayer(fields.LAYER) || 'TOP'
      const comp = b.components.find((c) => c.ref === fields.COMPONENT)
      const padObj = {
        ref: fields.COMPONENT || '',
        num: fields.NAME || '',
        net: fields.NET || '',
        layer,
        x, y, w, h,
        angle: Number(fields.ROTATION || 0),
        round: /ROUND|CIRCLE|OVAL/i.test(fields.SHAPE || ''),
        drill: Number.isFinite(drill) && drill > 0 ? drill : 0,
        plated: String(fields.PLATED || '').toUpperCase() !== 'FALSE',
      }
      if (padObj.drill && !padObj.plated && !padObj.ref && !padObj.net) {
        b.holes.push({ x, y, w: padObj.drill, h: padObj.drill, drill: padObj.drill })
      } else {
        b.pads.push(padObj)
        if (comp) {
          comp.w = Math.max(comp.w, 2 * Math.abs(x - comp.x))
          comp.h = Math.max(comp.h, 2 * Math.abs(y - comp.y))
        }
      }
    } else if (kind === 'TRACK') {
      const x1 = parseAltiumDim(fields.X1), y1 = parseAltiumDim(fields.Y1)
      const x2 = parseAltiumDim(fields.X2), y2 = parseAltiumDim(fields.Y2)
      const width = parseAltiumDim(fields.WIDTH)
      if (!Number.isFinite(x1 + y1 + x2 + y2 + width)) continue
      const layer = String(fields.LAYER || '').toUpperCase()
      if (layer === 'KEEPOUT' || fields.KIND === 'OUTLINE') {
        b.outline.push([[x1, y1], [x2, y2]])
      } else {
        const mapped = mapLayer(layer)
        if (mapped && mapped !== 'ALL') {
          b.tracks.push({ x1, y1, x2, y2, width, net: fields.NET || '', layer: mapped, index: b.tracks.length })
        }
      }
    } else if (kind === 'VIA') {
      const x = parseAltiumDim(fields.X), y = parseAltiumDim(fields.Y)
      const diam = parseAltiumDim(fields.DIAMETER), drill = parseAltiumDim(fields.HOLESIZE)
      if (!Number.isFinite(x + y + diam + drill)) continue
      b.vias.push({ x, y, w: diam, h: diam, drill, net: fields.NET || '', layer: 'ALL', round: true, index: b.vias.length })
    } else if (kind === 'TEXT') {
      const x = parseAltiumDim(fields.X), y = parseAltiumDim(fields.Y), height = parseAltiumDim(fields.HEIGHT)
      const layer = String(fields.LAYER || '').toUpperCase() === 'BOTTOMOVERLAY' ? 'BOTTOM' : 'TOP'
      if (fields.TEXT && Number.isFinite(x + y + height) && height > 0) {
        b.silkscreen.push({ text: fields.TEXT, x, y, angle: Number(fields.ROTATION || 0), layer, height, width: height, mirror: false, align: 'center', vertical: 'middle' })
      }
    }
  }
  if (!b.layers.length) b.layers = ['TOP', 'BOTTOM']
  return finish(b)
}
export const parseBoardText=(text,name)=>/\.kicad_pcb$/i.test(name)?parseKicad(text,name):/\.pcbdoc$/i.test(name)?parseAltiumAsciiPcb(text,name):parseEpcb2(text,name)
const limit=64*1024*1024
async function project(entries){
  const files=entries.filter(e=>/\.(epcb2|kicad_pcb)$/i.test(e.name))
  if(!files.length)throw Error('工程内未找到 PCB 文档')
  const manifest=entries.find(e=>/(^|[/\\])(project|manifest)\.json$/i.test(e.name))
  const info=manifest?JSON.parse(await manifest.read()):{}
  const key=info.pcb||info.pcbPath||Object.keys(info.pcbs||{})[0]
  const chosen=files.find(e=>key&&e.name.includes(key))||files[0]
  const library=new Map()
  for(const f of entries.filter(e=>/\.efoo(tprint)?2$/i.test(e.name))){
    const rows=records(await f.read())
    library.set(rows.find(r=>r.type==='DOCHEAD')?.data.uuid||path.parse(f.name).name,rows)
  }
  const text=await chosen.read(),name=path.basename(chosen.name)
  return {board:/\.epcb2$/i.test(name)?parseEpcb2(text,name,library):parseKicad(text,name),text,name}
}
export async function loadSource(file,opts={}){
  const name=path.basename(file)
  const st=opts.buffer?null:await fs.stat(file)
  if(st?.isFile()&&/\.eprj3$/i.test(name))return loadSource(path.join(path.dirname(file),'pcb','PCB1.epcb2'),opts)
  if(st?.isDirectory()){
    if(!/\.eprj3$/i.test(name))throw Error('请选择 .eprj3 工程目录')
    const entries=[]
    let total=0
    async function visit(dir){
      for(const e of await fs.readdir(dir,{withFileTypes:true})){
        const p=path.join(dir,e.name)
        if(e.isDirectory())await visit(p)
        else if(e.isFile())entries.push({name:p,read:async()=>{
          total+=(await fs.stat(p)).size
          if(total>limit)throw Error('工程超过 64 MiB')
          return fs.readFile(p,'utf8')
        }})
      }
    }
    await visit(file)
    return project(entries)
  }
  if(!/\.(epro2|zip|epcb2|kicad_pcb|pcbdoc)$/i.test(name))throw Error('不支持此文件格式')
  if((st?.size??opts.buffer.length)>limit)throw Error('文件超过 64 MiB')
  const bytes=opts.buffer||await fs.readFile(file)
  if(/\.pcbdoc$/i.test(name))return loadSource(await convertAltium(bytes,opts))
  if(/\.(zip|epro2)$/i.test(name)){
    const zip=await JSZip.loadAsync(bytes)
    let total=0
    return project(Object.values(zip.files).map(e=>({name:e.name,read:async()=>{
      total+=e._data.uncompressedSize
      if(total>limit)throw Error('解压后超过 64 MiB')
      return e.async('string')
    }})))
  }
  const text=bytes.toString('utf8')
  return {board:parseBoardText(text,name),text,name}
}
export async function loadBoard(file,opts){return (await loadSource(file,opts)).board}
