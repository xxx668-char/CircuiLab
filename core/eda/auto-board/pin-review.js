import {checkF103PinMap,stm32PackageSource} from './package-fit.js'

// Exact order code + package, including the MCP6001 suffix: R/U swap supply pins.
// A public search result can help find a document, never create a pin rule.
const references=[
  {model:/^TB6612FNG(?:\(O,C,8,EL\)?)?$/,manufacturer:/^TOSHIBA\b/i,pkg:/^SSOP-24(?:_L8\.4-W5\.8-P0\.65-|-208mil$)/i,
    source:'Toshiba TB6612FNG · p.7',url:'https://toshiba.semicon-storage.com/info/TB6612FNG_datasheet_en_20141001.pdf?did=10660&prodName=TB6612FNG#page=7',
    names:'AO1 AO1 PGND1 PGND1 AO2 AO2 BO2 BO2 PGND2 PGND2 BO1 BO1 VM2 VM3 PWMB BIN2 BIN1 GND STBY VCC AIN1 AIN2 PWMA VM1'.split(' ')},
  {model:/^STM32F103C8T6(?:TR)?$/,manufacturer:/^(?:ST\b|STMicroelectronics|意法半导体)/i,
    pkg:/^LQFP[-_ ]?48(?=$|[ _(-])/i,source:'ST DS5319 Rev 20 · 图 8',url:stm32PackageSource+'#page=26',stm32:true},
  {model:/^AP2112K-3\.3TRG1$/,manufacturer:/^Diodes\b/i,pkg:/^SOT[-_ ]?25(?:[-_ ]5)?(?:[_ -]|$)/i,
    source:'Diodes DS39724 Rev 2-2 · SOT25 第 2 页',url:'https://www.diodes.com/assets/Datasheets/AP2112.pdf#page=2',
    names:['VIN','GND','EN','NC','VOUT']},
  {model:/^MCP6001T-[IE]\/OT$/,manufacturer:/^Microchip\b/i,pkg:/^SOT[-_ ]?23[-_ ]5(?:[_ -]|$)/i,
    source:'Microchip DS20001733L · 表 3-1',url:'https://ww1.microchip.com/downloads/aemDocuments/documents/MSLD/ProductDocuments/DataSheets/MCP6001-1R-1U-2-4-1-MHz-Low-Power-Op-Amp-DS20001733L.pdf#page=11',
    names:['VOUT','VSS','VIN+','VIN-','VDD']},
  {model:/^MAX3485ESA\+$/,manufacturer:/^(?:ADI\b|Analog Devices|MAXIM\b)/i,pkg:/^SO(?:IC)?[-_ ]?8(?:[_ -]|$)/i,
    source:'ADI 19-0333 Rev 2 · 第 7 页',url:'https://www.analog.com/media/en/technical-documentation/data-sheets/MAX3483-MAX3491.pdf#page=7',
    names:['RO','RE#','DE','DI','GND','A','B','VCC']}
]
const norm=v=>String(v??'').trim().toUpperCase()
const cloud=c=>c.source==='LCSC / JLCEDA Cloud'
export function referenceFor(item){
  const r=references.find(entry=>entry.model.test(norm(item.manufacturerPart)))
  if(!r||!r.pkg.test(item.footprint)||!cloud(item)||!r.manufacturer.test(item.manufacturer))return
  return {part:item.part,source:r.source,pinOrder:r.names??'按 LQFP48 库引脚表逐脚复核'}
}
// A distributor can return a plug-in module and a bare IC under the same MPN.
// Remove positively conflicting records before proposing a schematic. Unknown
// order codes remain subject to the independent manual evidence gate.
export function wiringCatalog(catalog){
  return catalog.filter(item=>{
    const r=references.find(entry=>entry.model.test(norm(item.manufacturerPart)))
    if(!r)return true
    if(!r.pkg.test(item.footprint)||item.pins.length!==(r.names?.length??48))return false
    if(item.manufacturer&&!r.manufacturer.test(item.manufacturer))return false
    if(r.stm32){
      try{checkF103PinMap({ref:'MCU',pins:{}},item)}catch{return false}
    }
    return !r.names||item.pins.every(p=>r.names[Number(p.pinNumber)-1]===norm(p.pinName))
  }).sort((a,b)=>Number(!!referenceFor(b))-Number(!!referenceFor(a)))
}
// Rank only the prompt projection. Keep the full library for deterministic validation.
export function promptCatalog(catalog,request){
  const rows=wiringCatalog(catalog)
  if(rows.length<=44)return rows
  const query=norm(request)
  const score=(p,i)=>{
    const model=norm(p.manufacturerPart||p.name).split(/[ (,]/)[0]
    if(query.includes(p.part)||model.length>=5&&query.includes(model))return 0
    if(referenceFor(p)||i<6)return 1
    if(/0603|0805|HDR|TERMINAL|开关|排针|接线端子|连接器|SWITCH/i.test([p.footprint,p.name,p.value].join(' ')))return 2
    return 3
  }
  const sorted=rows.map((p,i)=>({p,score:score(p,i)})).sort((a,b)=>a.score-b.score)
  const shown=new Set()
  for(const {p,score} of sorted)if(score===0||shown.size<34)shown.add(p)
  for(const p of rows.slice(-10))shown.add(p)
  return [...shown]
}

export function inspectPins(design,catalog,{research=[],generated=false}={}){
  const parts=[],needsReview=[],conflicts=[]
  const library=new Map(catalog.map(c=>[c.part,c]))
  for(const p of design.parts){
    const item=library.get(p.part)
    if(!item)throw Error(p.ref+' 缺少器件记录')
    const ref=p.ref,model=norm(item.manufacturerPart)||item.part
    const reference=references.find(r=>r.model.test(model))
    const chip=!!reference||/^(?:U|IC)\d/i.test(ref)||/^(?:[LTQ]QFP|QFN|SSOP|TSSOP|SOIC|BGA|DFN|WLCSP)/i.test(item.footprint)
    const pads=new Set((item.previewPads||[]).filter(p=>p.num!=null&&p.num!=='').map(p=>String(p.num)))
    // A BOM-only import may include just an envelope. The execution boundary
    // rejects these parts before any schematic or PCB is written.
    const envelopeOnly=cloud(item)&&!pads.size&&!chip&&!generated
    const pins=item.pins.map(({pinNumber,pinName})=>{
      const n=String(pinNumber),name=norm(pinName),net=p.pins[n]
      if(net===undefined)conflicts.push(ref+'.'+n+' 未声明连接状态')
      if(cloud(item)&&!envelopeOnly&&!pads.has(n))conflicts.push(ref+'.'+n+' 缺少同号焊盘')
      if(reference?.names&&reference.names[Number(n)-1]!==name)conflicts.push(ref+'.'+n+' 引脚功能冲突，应为 '+(reference.names[Number(n)-1]||'无此脚')+'，库中为 '+name)
      if(chip&&name==='NC'&&net)conflicts.push(ref+'.'+n+' 手册保留脚 NC 接入了 '+net)
      if(reference?.stm32&&/^(?:VDD|VDDA|VBAT)/.test(name)&&/^\+?(?:[5-9]|1\d|2\d)V\d*$|^VBUS$/i.test(net))conflicts.push(ref+'.'+n+' 供电网络 '+net+' 与主控供电范围冲突')
      return [n,name,net]
    })
    if(chip&&cloud(item)&&new Set(pins.map(([n])=>n)).size!==pins.length)conflicts.push(ref+' 引脚编号重复')
    if(reference){
      if(!reference.pkg.test(item.footprint)||pins.length!==(reference.names?.length||48))conflicts.push(ref+' '+model+' 封装或引脚数量冲突 · '+item.part+' '+item.footprint+' · '+pins.length+' 脚')
      if(item.manufacturer&&!reference.manufacturer.test(item.manufacturer))conflicts.push(ref+' '+model+' 厂商与资料不符')
      if(reference.stm32)try{checkF103PinMap(p,item)}catch(error){conflicts.push(error.message)}
    }
    const search=research.find(r=>r.part===item.part)
    const reason=search?.match==='conflict'?'平台订货号与器件库冲突':
      !reference?'缺少该订货号及封装的原厂引脚表':!cloud(item)||!item.manufacturer?'需确认器件及封装来源':''
    if(generated&&chip&&reason)needsReview.push({ref,model,reason})
    const strength=conflicts.some(s=>s.startsWith(ref+' ')||s.startsWith(ref+'.'))?'conflict':
      referenceFor(item)&&!reason?'manufacturer-table':search?'lead':'library'
    parts.push({ref,model,pkg:item.footprint,pins,source:reference?.source,url:reference?.url,envelopeOnly,
      evidence:{strength,method:'型号、封装、引脚表与库焊盘比对',orderCode:model,footprint:item.footprint},
      status:envelopeOnly?'仅有封装外形，缺少焊盘编号':chip?reason||'已对照原厂引脚表':'已列出库引脚'})
  }
  return {parts,needsReview,conflicts,total:parts.reduce((n,c)=>n+c.pins.length,0)}
}
export function requireEvidence(review,records){
  const incomplete=review?.parts?.find(c=>c.envelopeOnly)
  if(incomplete)throw Error(incomplete.ref+' 缺少焊盘编号，请核对封装后再画板')
  if(review?.conflicts?.length)throw Error(review.conflicts.slice(0,5).join('，'))
  const missing=review?.needsReview||[]
  if(!missing.length)return
  for(const {ref,model} of missing){
    const r=records?.[ref]
    if(r?.model!==model||typeof r.source!=='string'||r.source.length>200||r.source.trim().length<6||
      !/(?:\b(?:p(?:age)?\.?|fig\.?|table)\s*\d+|第?\s*\d+\s*页|[图表]\s*\d+)/i.test(r.source)||r.checked!==true)
      throw Error(ref+' '+model+' 请逐脚核对原厂资料，填写手册编号及页码并确认')
  }
}
