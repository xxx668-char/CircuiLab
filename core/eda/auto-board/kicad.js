import {randomUUID} from 'node:crypto'
import {parseKicadFootprint} from '../kicad-bridge.js'
import {chooseLayout} from './layout-candidates.js'
import {routeBoard,LayoutConflict} from './router.js'
import {tidyRoutes,widenPowerRoutes} from './layout-review.js'
import {planSchematicTopology} from './schematic-layout.js'
import {checkLayout} from './measure.js'
import {m} from './format.js'

const q=JSON.stringify
const n=value=>+value.toFixed(5)
const font='(effects (font (size 1.27 1.27)))'
const stroke='(stroke (width 0.254) (type default))'

// All pin numbers must come from the supplied footprint or a standard two-terminal land pattern.
export function localCatalog(parts){
  const items=new Map()
  for(const c of parts){
    let footprint=c.footprint,pads=c.previewPads||c.pads
    if(c.footprintSource){
      if(!/^\s*\(footprint\s/.test(c.footprintSource))throw Error('请传入封装源码')
      const parsed=parseKicadFootprint(c.footprintSource)
      footprint=parsed.name;pads=parsed.pads
    }
    if(!pads&&/^[RCLD]\d/.test(c.ref)){
      const code=String(footprint||'').match(/0402|0603|0805|1206/)?.[0]
      const size={ '0402':[.54,.56,.62], '0603':[.825,.85,.95], '0805':[1,1.05,1.4], '1206':[1.55,1.15,1.8] }[code]
      if(size)pads=[-1,1].map((d,i)=>({num:String(i+1),x:d*size[0],y:0,w:size[1],h:size[2]}))
    }
    if(!pads?.length||pads.length>256||!footprint)throw Error(c.ref+' 缺少可核对的本地封装或焊盘规格')
    for(const p of pads)if(!p.num||!Number.isFinite(p.x+p.y+p.w+p.h+(p.angle??0)+(p.drill??0))||p.w<=0||p.h<=0||p.slot||p.shape==='POLYGON'||p.shape==='custom')
      throw Error(c.ref+' 封装需要在原生编辑器复核')
    const pins=[...new Set(pads.map(p=>String(p.num)))].map(pinNumber=>({pinNumber,pinName:c.pinNames?.[pinNumber]||pinNumber}))
    const item={part:c.part,name:c.value||footprint,footprint,previewPads:pads,pins}
    if(items.has(c.part)&&q(items.get(c.part))!==q(item))throw Error('相同料号对应不同封装或引脚')
    items.set(c.part,item)
  }
  return [...items.values()]
}
function schematic(design,catalog){
  const topo=planSchematicTopology(design,catalog)
  const sheet=randomUUID(),symbols=[],instances=[],wires=[],junctions=[],labels=[]
  // Convert abstract schematic units (10 units = 2.54 mm) to KiCad mm grid
  const k=v=>n(v*0.254)
  for(const s of topo.symbols){
    const id='CircuiLab:'+s.ref,uuid=randomUUID()
    const sx=k(s.x),sy=k(s.y)
    const properties=(a,b)=>'(property "Reference" '+q(s.ref)+' (at '+a+' '+b+' 0) '+font+')'+
      '(property "Value" '+q(s.device)+' (at '+a+' '+n(b+2.54)+' 0) '+font+')'
    const hw=k(s.w/2),hh=k(s.h/2)
    let graphic=''
    if(s.kind==='capacitor'){
      graphic=s.vertical
        ?'(polyline (pts (xy -2.54 -0.76)(xy 2.54 -0.76)) '+stroke+')(polyline (pts (xy -2.54 0.76)(xy 2.54 0.76)) '+stroke+')'+
         '(polyline (pts (xy 0 -5.08)(xy 0 -0.76)) '+stroke+')(polyline (pts (xy 0 0.76)(xy 0 5.08)) '+stroke+')'
        :'(polyline (pts (xy -0.76 -2.54)(xy -0.76 2.54)) '+stroke+')(polyline (pts (xy 0.76 -2.54)(xy 0.76 2.54)) '+stroke+')'+
         '(polyline (pts (xy -5.08 0)(xy -0.76 0)) '+stroke+')(polyline (pts (xy 0.76 0)(xy 5.08 0)) '+stroke+')'
    }else if(s.kind==='led'||s.kind==='diode'){
      graphic='(polyline (pts (xy -2.54 -2.54)(xy -2.54 2.54)(xy 2.29 0)(xy -2.54 -2.54)) '+stroke+' (fill (type background)))'+
        '(polyline (pts (xy 2.29 -2.54)(xy 2.29 2.54)) '+stroke+')'
    }else{
      graphic='(rectangle (start '+(-hw)+' '+(-hh)+')(end '+hw+' '+hh+') '+stroke+' (fill (type background)))'
    }
    const pins=s.pins.map(p=>{
      const px=k(p.x-s.x),py=k(-(p.y-s.y))
      const ang=p.side==='left'?0:p.side==='right'?180:p.side==='top'?270:90
      const len=Math.max(1.27,k(Math.hypot(p.x-p.lx,p.y-p.ly)))
      if(!p.net)labels.push('(no_connect (at '+k(p.x)+' '+k(p.y)+') (uuid '+randomUUID()+'))')
      return '(pin passive line (at '+px+' '+py+' '+ang+') (length '+len+') (name '+q(String(p.name||p.num))+' '+font+') (number '+q(String(p.num))+' '+font+'))'
    })
    symbols.push('(symbol '+q(id)+' (in_bom yes)(on_board yes) '+properties(0,n(hh+2.54))+
      '(symbol '+q(s.ref+'_0_1')+' '+graphic+')'+
      '(symbol '+q(s.ref+'_1_1')+' '+pins.join(' ')+'))')
    instances.push('(symbol (lib_id '+q(id)+') (at '+sx+' '+sy+' 0)(unit 1)(in_bom yes)(on_board yes)(uuid '+uuid+') '+
      properties(sx,n(sy-hh-3.81))+' (property "Footprint" '+q(s.footprint)+' (at '+sx+' '+sy+' 0)(effects (font (size 1.27 1.27)) hide))'+
      s.pins.map(p=>'(pin '+q(String(p.num))+' (uuid '+randomUUID()+'))').join(' ')+
      '(instances (project "module" (path "/'+sheet+'" (reference '+q(s.ref)+')(unit 1)))))')
  }
  for(const w of topo.wires){
    wires.push('(wire (pts (xy '+k(w.x1)+' '+k(w.y1)+') (xy '+k(w.x2)+' '+k(w.y2)+')) (stroke (width 0) (type default)) (uuid '+randomUUID()+'))')
  }
  for(const j of topo.junctions){
    junctions.push('(junction (at '+k(j.x)+' '+k(j.y)+') (diameter 0) (color 0 0 0 0) (uuid '+randomUUID()+'))')
  }
  for(const p of topo.powerPorts){
    labels.push('(global_label '+q(p.net)+' (shape '+(p.isGnd?'passive':'input')+') (at '+k(p.x)+' '+k(p.y)+' '+(p.isGnd?270:90)+') '+font+' (uuid '+randomUUID()+'))')
  }
  for(const l of topo.netLabels){
    labels.push('(label '+q(l.net)+' (at '+k(l.x)+' '+k(l.y)+' '+(l.align==='right'?180:0)+') '+font+' (uuid '+randomUUID()+'))')
  }
  const pageW=Math.max(297,Math.ceil(k(topo.width))),pageH=Math.max(210,Math.ceil(k(topo.height)))
  return '(kicad_sch (version 20230121)(generator circuilab)(uuid '+sheet+')(paper "User" '+pageW+' '+pageH+')\n(lib_symbols '+
    symbols.join('\n')+')\n'+wires.concat(junctions,instances,labels).join('\n')+'\n(sheet_instances (path "/" (page "1"))))'
}
export async function synthesizeKicad(design,catalog,signal){
  const raw={pads:{}},nets=[''],shapes=new Map()
  for(const c of design.parts){
    const item=catalog.find(d=>d.part===c.part)
    for(const net of Object.values(c.pins))if(!nets.includes(net))nets.push(net)
    shapes.set(c.ref,item.previewPads)
    raw.pads[c.ref]=item.previewPads.map(p=>({num:String(p.num),centerX:m(p.x),centerY:m(-p.y),layerId:p.drill?12:1,
      hole:p.drill?{width:m(p.drill)}:null,plated:p.plated,padAngle:-(p.angle||0),defaultPad:{padType:'RECT',width:m(p.w),height:m(p.h)}}))
  }
  let layout,geometry
  const four=design.layers===4
  const power=design.innerPowerNet??design.powerNet??['PWR','3V3','VDD','VCC','5V','VBUS'].find(net=>nets.includes(net))
  for(let attempt=0;attempt<3;attempt++){
    try{
      layout=chooseLayout(raw,{...design,autoFitBoard:!design.fixedSize&&!design.dip40&&!design.moduleFit,innerPowerNet:power},attempt,{},{signal})
      layout.diffPairs=design.diffPairs
      layout.plane=four && layout.plane
      layout.stitchGnd=design.stitchGnd
      await routeBoard(layout,{attempt,signal})
      tidyRoutes(layout)
      if(attempt===0)widenPowerRoutes(layout)
      geometry=checkLayout(layout)
      geometry.placement=layout.placementSummary
      if(geometry.errors.length)throw new LayoutConflict('KiCad 几何预检未通过 '+JSON.stringify(geometry.errors.slice(0,2)))
      break
    }catch(e){if(attempt===2||!(e instanceof LayoutConflict))throw e}
  }
  const layer=i=>i===2?'"B.Cu"':'"F.Cu"'
  const at=(x,y)=>n(x+layout.width/2+50)+' '+n(layout.height/2-y+50)
  const rows=['(kicad_pcb (version 20221018)(generator circuilab)(general (thickness 1.6))(paper "A4")',
    '(layers (0 "F.Cu" signal)'+(four?'(1 "In1.Cu" power "GND")(2 "In2.Cu" power "PWR")':'')+
      '(31 "B.Cu" signal)(35 "F.Paste" user "F.Paste")(37 "F.SilkS" user "F.Silkscreen")(38 "B.Mask" user)(39 "F.Mask" user)(44 "Edge.Cuts" user))',
    '(setup (pad_to_mask_clearance 0))',...nets.map((s,i)=>'(net '+i+' '+q(s)+')'),
    '(gr_rect (start 50 50)(end '+(50+layout.width)+' '+(50+layout.height)+')(stroke (width 0.05)(type default))(fill none)(layer "Edge.Cuts"))']
  for(const p of design.parts){
    const [x,y,angle]=layout.pos[p.ref]
    rows.push('(footprint '+q(p.footprint)+' (layer "F.Cu")(at '+at(x,y)+' '+angle+')',
      '(fp_text reference '+q(p.ref)+' (at 0 -2)(layer "F.SilkS") '+font+')',
      '(fp_text value '+q(p.device)+' (at 0 2)(layer "F.SilkS") hide '+font+')')
    for(const land of shapes.get(p.ref)){
      const net=p.pins[land.num],shape=/ellipse|oval|circle/i.test(land.shape)?(land.w===land.h?'circle':'oval'):'rect'
      rows.push('(pad '+q(String(land.num))+' '+(land.drill?'thru_hole':'smd')+' '+shape+' (at '+land.x+' '+land.y+' '+(angle-(land.angle||0))+')'+
        '(size '+land.w+' '+land.h+')'+(land.drill?'(drill '+land.drill+')(layers "*.Cu" "*.Mask")':'(layers "F.Cu" "F.Paste" "F.Mask")')+
        (net?'(net '+nets.indexOf(net)+' '+q(net)+')':'')+')')
    }
    rows.push(')')
  }
  for(const [x,y] of layout.holes)rows.push('(gr_circle (center '+at(x,y)+')(end '+at(x+1.6,y)+')(stroke (width 0.05)(type default))(fill none)(layer "Edge.Cuts"))')
  for(const t of layout.paths)rows.push('(segment (start '+at(...t.a)+')(end '+at(...t.b)+')(width '+t.width+')(layer '+layer(t.layer)+')(net '+nets.indexOf(t.net)+'))')
  for(const v of layout.vias)rows.push('(via (at '+at(v.x,v.y)+')(size '+v.diam+')(drill '+v.hole+')(layers "F.Cu" "B.Cu")(net '+nets.indexOf(v.net)+'))')
  if(four){
    const x=layout.width/2-0.65,y=layout.height/2-0.65
    const points=[[-x,-y],[x,-y],[x,y],[-x,y]].map(p=>'(xy '+at(...p)+')').join('')
    for(const [idx,net] of [[1,'GND'],[2,layout.innerPowerNet??power]])if(nets.indexOf(net)>0)
      rows.push('(zone (net '+nets.indexOf(net)+')(net_name '+q(net)+')(layer "In'+idx+'.Cu")(hatch edge 0.5)'+
        '(connect_pads (clearance 0.25))(min_thickness 0.2)(fill yes (thermal_gap 0.3)(thermal_bridge_width 0.3))(polygon (pts '+points+')))')
  }
  return {schematic:schematic(design,catalog),pcb:rows.join('\n')+'\n)',geometry}
}
