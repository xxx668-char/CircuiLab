import {dip40Contract,dip40Pitch,dip40Spacing,stm32Model,isStm32F103Chip} from './package-fit.js'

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
  const dip40=/(?:\bDIP\s*[-－]?\s*40(?!\d)|(?:2\s*[×x*]\s*20|[双兩两]排[^。\n]{0,8}40\s*[针脚]))/i.test(prompt)&&stm32Model.test(prompt)
  const dipSpacing=prompt.match(/(?:排距|row\s+spacing)\s*[:：]?\s*(\d+(?:\.\d+)?)\s*(?:mm|毫米)|(\d+(?:\.\d+)?)\s*(?:mm|毫米)\s*排距/i)
  const dipPitch=prompt.match(/(?:脚距|pin\s+pitch)\s*[:：]?\s*(\d+(?:\.\d+)?)\s*(?:mm|毫米)|(\d+(?:\.\d+)?)\s*(?:mm|毫米)\s*脚距/i)
  const localOnly=/(?:不联网|仅离线|离线(?:画板|设计|生成|运行)|禁止联网|不要联网|不使用网络|断网(?:画板|设计))|\boffline[ -]only\b|\bwithout internet\b/i.test(prompt)
  return {...(localOnly?{localOnly:true}:{}),...(dip40?{dip40:true,dipSpacing:dipSpacing?+(dipSpacing[1]??dipSpacing[2]):undefined,
    dipPitch:dipPitch?+(dipPitch[1]??dipPitch[2]):undefined}:{}),model:prompt.match(/STM32[A-Z]\d{3}[A-Z]\w{2,4}/i)?.[0],...(dims?{width:+dims[1],height:+dims[2],fixedSize:true}:{})}
}
export function localDesignTarget(input,structured,target='auto'){
  if(!input.localOnly)return target
  if(!structured?.parts?.length)throw Error('该任务要求不联网。请打开已有本地板图，或提供包含器件封装与引脚网络的 KiCad 结构化方案。')
  if(target==='jlc')throw Error('该任务要求不联网。离线生成请使用本地 KiCad 结构化方案，嘉立创自动生成需要查库。')
  return 'kicad'
}

export function verifyDip40Dimensions(input){
  if(input.dipSpacing!==undefined&&input.dipSpacing!==dip40Spacing)
    throw Error('当前 DIP40 流程按 '+dip40Spacing+' mm 排距设计，需求为 '+input.dipSpacing+' mm')
  if(input.dipPitch!==undefined&&input.dipPitch!==dip40Pitch)
    throw Error('当前 DIP40 流程按 '+dip40Pitch+' mm 脚距设计，需求为 '+input.dipPitch+' mm')
}
export function verifyRequest(design,catalog,input){
  if(input.model&&!design.parts.some(p=>{
    const c=catalog.find(d=>d.part===p.part)
    if(stm32Model.test(input.model))return isStm32F103Chip(c)
    return [c?.manufacturerPart,c?.name].some(n=>n?.toUpperCase().includes(input.model.toUpperCase()))
  }))throw Error(stm32Model.test(input.model)?'需要 '+input.model+' 的 LQFP-48 主控与 48 脚器件记录':'缺少指定型号 '+input.model)
  if(input.fixedSize&&[input.width,input.height].some(n=>n<6||n>200))throw Error('固定板框超出支持范围')
  if(input.fixedSize)Object.assign(design,{width:input.width,height:input.height,fixedSize:true})
  if(input.dip40){
    verifyDip40Dimensions(input)
    design.moduleFit=dip40Contract(design.parts,catalog)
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
