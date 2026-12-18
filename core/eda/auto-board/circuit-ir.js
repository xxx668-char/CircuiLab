// Serializable connectivity shared by the schematic inspector and revision checks.
export function circuitGraph(design,catalog){
  const devices=new Map(catalog.map(d=>[d.part,d]))
  const nets=new Map(),pins=[],issues=[]
  for(const c of design.parts){
    const item=devices.get(c.part)
    for(const p of item?.pins||[]){
      const pin=String(p.pinNumber),net=c.pins[pin],id=c.ref+'.'+pin
      if(net===undefined)throw Error(id+' 未明确接线状态')
      const endpoint={id,ref:c.ref,pin,name:p.pinName||'',net,nc:net===''}
      pins.push(endpoint)
      if(!net)continue
      if(!nets.has(net))nets.set(net,[])
      nets.get(net).push(id)
    }
  }
  for(const [net,ids] of nets)if(ids.length===1)issues.push({severity:'warning',code:'SINGLE_PIN',net,ids,message:'仅一个端点，请复核'})
  return {version:1,layers:design.layers,pins,nets:Object.fromEntries(nets),issues}
}
export function requirements(prompt){
  const dims=prompt.match(/(\d+(?:\.\d+)?)\s*(?:mm)?\s*[×x*]\s*(\d+(?:\.\d+)?)\s*mm/i)
  const dip40=/DIP[ -]?40(?!\d)/i.test(prompt)&&/STM32F103C8T6/i.test(prompt)
  return {...(dip40?{dip40:true}:{}),model:prompt.match(/STM32[A-Z]\d{3}[A-Z]\w{2,4}/i)?.[0],...(dims?{width:+dims[1],height:+dims[2],fixedSize:true}:{})}
}
export function verifyRequest(design,catalog,input){
  if(input.model&&!design.parts.some(p=>{
    const c=catalog.find(d=>d.part===p.part)
    return [c.manufacturerPart,c.name].some(n=>n?.toUpperCase().includes(input.model.toUpperCase()))
  }))throw Error('缺少指定型号 '+input.model)
  if(input.fixedSize&&[input.width,input.height].some(n=>n<6||n>200))throw Error('固定板框超出支持范围')
  if(input.fixedSize)Object.assign(design,{width:input.width,height:input.height,fixedSize:true})
  if(input.dip40){
    const rows=design.parts.filter(c=>/HDR-TH/i.test(c.footprint)&&Object.keys(c.pins).length===20)
    if(rows.length!==2||rows.some(c=>!/2[._]54/.test(c.footprint)||c.fixed||c.locked||c.edge))
      throw Error('DIP40 需要两条独立的 2.54 mm 单排直插排针（如 C50981），每条20脚，拒绝四条10脚或一只双排座。')
    if(input.fixedSize&&(input.width<52||input.height<18))throw Error('指定板框放不下 DIP40 接口')
    design.dip40=true
    design.width=Math.max(design.width,52)
    design.height=Math.max(design.height,18)
  }
  const graph=circuitGraph(design,catalog)
  for(const pair of design.diffPairs||[]){
    const [p,n]=Array.isArray(pair)?pair:[pair.pos,pair.neg]
    if(!p||!n||p===n||!Object.hasOwn(graph.nets,p)||!Object.hasOwn(graph.nets,n))throw Error('差分对网络无效')
  }
  return graph
}

import {passives,devices} from '../manufacture.js'
export function searchTerms(queries){
  const keys=new Set()
  for(const q of queries){
    const k=q.toLowerCase().replace(/[µμ]/g,'u').replaceAll(' ','')
    for(const [value,parts] of Object.entries(passives)){
      const i=k.indexOf(value)
      if(i>=0&&!/[.\d]/.test(k[i-1]||''))keys.add(parts[value==='10uf'?2:1])
    }
    for(const [name,part] of devices)if(k.includes(name.toLowerCase()))for(const p of part.split(' / '))keys.add(p)
    if(/usb[-_]?c|type[-_]?c/i.test(k))keys.add('C165948')
    if(/led/i.test(k))keys.add('C965799')
  }
  return [...new Set([...keys,...queries])].slice(0,48)
}
