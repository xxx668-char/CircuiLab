import {randomUUID} from 'node:crypto'
import {parseKicadFootprint} from '../kicad-bridge.js'
import {placeBoard} from './placement.js'
import {routeBoard,LayoutConflict} from './router.js'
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
function schematic(parts){
  const sheet=randomUUID(),symbols=[],instances=[],labels=[]
  let x=30,y=30,max=0
  for(const p of parts){
    const id='CircuiLab:'+p.ref,uuid=randomUUID()
    const entries=Object.entries(p.pins),bottom=-2.54*entries.length
    if(y-bottom>270){x+=70;y=30}
    max=Math.max(x,max)
    const properties=(a,b)=>'(property "Reference" '+q(p.ref)+' (at '+a+' '+b+' 0) '+font+')'+
      '(property "Value" '+q(p.device)+' (at '+a+' '+n(b+3.81)+' 0) '+font+')'
    const pins=entries.map(([number,net],i)=>{
      const dy=n(2.54*i)
      labels.push(net?'(label '+q(net)+' (at '+n(x-10.16)+' '+n(y+dy)+' 180) '+font+' (uuid '+randomUUID()+'))':
        '(no_connect (at '+n(x-10.16)+' '+n(y+dy)+') (uuid '+randomUUID()+'))')
      return '(pin passive line (at -10.16 '+(-dy)+' 0) (length 2.54) (name '+q(String(p.pinNames[number]))+' '+font+') (number '+q(number)+' '+font+'))'
    })
    symbols.push('(symbol '+q(id)+' (in_bom yes)(on_board yes) '+properties(0,5.08)+
      '(symbol '+q(p.ref+'_0_1')+' (rectangle (start -7.62 2.54)(end 7.62 '+n(bottom)+') '+stroke+' (fill (type background))))'+
      '(symbol '+q(p.ref+'_1_1')+' '+pins.join(' ')+'))')
    instances.push('(symbol (lib_id '+q(id)+') (at '+x+' '+y+' 0)(unit 1)(in_bom yes)(on_board yes)(uuid '+uuid+') '+
      properties(x,n(y-7.62))+' (property "Footprint" '+q(p.footprint)+' (at '+x+' '+y+' 0)(effects (font (size 1.27 1.27)) hide))'+
      entries.map(([num])=>'(pin '+q(num)+' (uuid '+randomUUID()+'))').join(' ')+
      '(instances (project "module" (path "/'+sheet+'" (reference '+q(p.ref)+')(unit 1)))))')
    y=n(y-bottom+17.78)
  }
  return '(kicad_sch (version 20230121)(generator circuilab)(uuid '+sheet+')(paper "User" '+Math.max(420,max+55)+' 297)\n(lib_symbols '+
    symbols.join('\n')+')\n'+instances.concat(labels).join('\n')+'\n(sheet_instances (path "/" (page "1"))))'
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
      layout=placeBoard(raw,{...design,innerPowerNet:power},attempt)
      layout.diffPairs=design.diffPairs
      layout.plane=four && layout.plane
      layout.stitchGnd=design.stitchGnd
      await routeBoard(layout,{attempt,signal})
      geometry=checkLayout(layout)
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
  return {schematic:schematic(design.parts),pcb:rows.join('\n')+'\n)',geometry}
}
