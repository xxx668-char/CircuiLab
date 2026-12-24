import {dip40Contract,dip40Pitch,dip40Spacing,stm32Model,isStm32F103Chip,checkF103PinMap} from './package-fit.js'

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
  // Package, connector and cutout dimensions are not board constraints.
  const spans=[...prompt.matchAll(/(\d+(?:\.\d+)?)\s*(?:mm|毫米)?\s*[×x*]\s*(\d+(?:\.\d+)?)\s*(?:mm|毫米)/gi)]
  const choices=spans.map(m=>{
    const left=prompt.slice(0,m.index).split(/[，。,；;\n]/).at(-1).slice(-32)
    const right=prompt.slice(m.index+m[0].length).split(/[，。,；;\n]/)[0].slice(0,18)
    const board=/(?:板框|板子|板卡|板尺寸|外形尺寸|PCB|board(?: size)?)\s*(?:尺寸|为|设为|为约|[:：=])?\s*$/i.test(left)||
      /^\s*(?:的)?(?:板框|电路板|板子|PCB|board)/i.test(right)
    const other=/(?:QFP|QFN|BGA|SOP|封装|器件|芯片|晶振|安装孔|孔距|开窗|开槽|焊盘|连接器|预留|禁布|package|pad|cutout|keepout)/i.test(left)||
      /^\s*(?:的)?(?:封装|芯片|晶振|连接器|焊盘|开窗|禁布区|预留区|package|pad)/i.test(right)
    return {m,board,other}
  })
  const dims=choices.find(c=>c.board)?.m??choices.find(c=>!c.other)?.m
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
  if(!input.dip40)for(const c of design.parts){
    const item=catalog.find(d=>d.part===c.part)
    if(isStm32F103Chip(item))checkF103PinMap(c,item)
  }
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


// Query hints are not authoritative. Only a resolved library item with pins can satisfy a port.
export function portSearch(prompt){
  const text=String(prompt)
  const terms=[]
  if(/(?:双路|左右|两个|两路).{0,12}电机|TB6612/i.test(text)&&/(?:两|二|2)\s*(?:针|位|P)\s*(?:接线)?端子/i.test(text))terms.push('C9900198012')
  if(/SWD/i.test(text))terms.push('C50951')
  if(/(?:三|3)\s*(?:针|位|P)\s*(?:传感器|接口)/i.test(text))terms.push('C9900010942')
  return terms
}
export function portRequirements(prompt){
  const request=String(prompt||'').replace(/(?:无需|不要|取消|去掉|不需要|不保留|不加|不装)\s*(?:独立)?(?:SWD(?:接口)?|(?:三|3)针传感器(?:接口)?)/gi,'')
  return {
    debug:/\bSWD\b|SWD接口/i.test(request),
    separate:/独立.{0,6}SWD|SWD.{0,6}独立/i.test(request),
    points:/测试点|测试焊盘|test\s*points?/i.test(request),
    sensor:/(?:三|3)\s*(?:针|位|P)\s*(?:的)?传感器|传感器.{0,6}(?:三|3)\s*(?:针|位|P)/i.test(request),
    motors:portSearch(request).includes('C9900198012')
  }
}
export function verifyPhysicalPorts(design,catalog,prompt,board){

  if(!design?.parts)return
  const req=typeof prompt==='object'&&typeof prompt?.debug==='boolean'?prompt:portRequirements(prompt)
  const physical=[]
  const ports=[]
  for(const p of design.parts){
    const item=catalog?.find(x=>x.part===p.part)
    const footprint=item?.footprint||p.footprint||''
    const pins=Object.values(p.pins||{})
    const unpopulated=/不贴装|不装配|占位|待替换|DNP|placeholder/i.test(p.role)
    const isPort=/(?:^|[-_])(?:CONN?|HDR|HEADER|TERMINAL|JST|SOCKET|USB)(?:[-_ \d]|$)|端子|排针|插座|连接器/i.test(footprint+' '+(item?.name||''))||
      (item?.part==='C9900198012'&&item.name==='5.08*2'&&item.previewPads?.length===2&&item.footprintUuid)
    if(!isPort&&unpopulated&&/(?:端子|接口|连接器|第\s*\d+\s*位|connector|header)/i.test(p.role)&&pins.filter(Boolean).length<=1)
      throw Error(p.ref+' 使用未装配器件代替外部接口，请选择带匹配针数和真实封装的连接器')
    const point=req.points&&/^TP\d+$/i.test(p.ref)&&/TEST|焊盘|测试点|PAD/i.test(footprint)
    if((isPort||point)&&!unpopulated){
      physical.push(p)
      ports.push(pins)
    }
  }
  const driver=design.parts.find(p=>/TB6612/i.test(p.device||catalog?.find(x=>x.part===p.part)?.name))
  if(driver&&req.motors){
    const used=new Set()
    for(const bridge of ['A','B']){
      const pair=['1','2'].map(n=>{
        const pins=Object.entries(driver.pinNames||{}).filter(([,name])=>name===bridge+'O'+n).map(([k])=>driver.pins[k])
        if(!pins.length||!pins[0]||new Set(pins).size!==1)throw Error(driver.ref+' 的 '+bridge+'O'+n+' 输出脚需核对')
        return pins[0]
      })
      const port=ports.find(ps=>ps.length===2&&pair.every(net=>ps.includes(net))&&!used.has(ps))
      if(!port||pair[0]===pair[1])throw Error(bridge+' 桥输出未接到独立两针端子，请核对 '+pair.join('、'))
      used.add(port)
    }
  }
  const ground=n=>/^(?:GND|VSS|DGND|AGND|0V)$/i.test(n)
  const power=n=>/^(?:VDD|VCC|VIN|VBUS|[+]?\d+(?:\.\d+)?V\d*)(?:_\w+)?$/i.test(n)
  const mcus=design.parts.filter(p=>/STM32F103/i.test(p.device||catalog?.find(x=>x.part===p.part)?.name))
  function debugPair(m){
    // The F103C LQFP48 pin numbers are not valid on other packages.
    const item=catalog?.find(x=>x.part===m.part)
    const io=['PA13','PA14'].map(pin=>{
      const entry=Object.entries(m.pinNames||{}).find(([,name])=>new RegExp('^'+pin+'(?!\\d)','i').test(name))
      return entry&&m.pins[entry[0]]
    })
    if(io.some(Boolean))return io
    return /STM32F103C/i.test(m.device||item?.manufacturerPart||item?.name)&&(!item?.pins?.length||item.pins.length===48)
      ?[m.pins[34],m.pins[37]]:[]
  }
  if(req.debug){
    const names=[/^SWD[_-]?(?:IO|DATA)$/i,/^SW(?:D)?[_-]?(?:CLK|CK)$/i]
    const connected=mcus.length?mcus.map(debugPair):[
      names.map(re=>ports.flat().find(n=>re.test(n)))]
    if(!connected.some(([io,clk])=>io&&clk&&io!==clk&&![io,clk].some(n=>ground(n)||power(n))&&
      (ports.some(ps=>ps.includes(io)&&ps.includes(clk)&&(!req.separate||ps.length<=6))||
        req.points&&!req.separate&&[io,clk].every(net=>physical.some(p=>/^TP\d+$/i.test(p.ref)&&Object.values(p.pins).includes(net))))))
      throw Error('SWD 接口缺少匹配主控的 SWDIO 或 SWCLK，请核对调试引脚与网络')
  }
  if(req.sensor){
    const targets=design.parts.filter(p=>!physical.includes(p)&&/^U\d+/i.test(p.ref))
    const signalNets=targets.flatMap(p=>Object.values(p.pins)).filter(n=>/^(?:SENSOR|SENS|ADC)(?:_|\d|$)/i.test(n))
    const pins=ports.find(ps=>ps.length===3&&ps.every(Boolean)&&ps.some(ground)&&ps.some(power)&&
      ps.some(n=>!power(n)&&!ground(n)&&!/^SW(D|CLK)/i.test(n)&&
        (signalNets.length?signalNets.includes(n):targets.some(m=>Object.values(m.pins).includes(n)))))
    if(!pins)throw Error('三针传感器接口需要电源、地和匹配的信号网络，请逐脚核对')
  }
  if(board&&(req.debug||req.sensor||req.motors)){
    for(const p of physical)for(const [num,net] of Object.entries(p.pins)){
      if(!net)continue
      const pads=board.pads.filter(q=>q.ref===p.ref&&String(q.num)===num)
      if(!pads.length||pads.some(q=>q.net!==net))
        throw Error(p.ref+'.'+num+' 接口焊盘回读与原理图不一致，预期网络 '+net)
    }
  }
}
