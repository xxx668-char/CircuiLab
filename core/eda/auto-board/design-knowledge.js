import {supplyPin} from './placement-hints.js'

// Rules can suggest placement, never pin assignments. Keep their scope and source visible.
const note='https://www.st.com/resource/en/application_note/'
export const designRules = Object.freeze({
  bypass:{title:'去耦',source:'ST AN2586 Rev 8 §2.2、§6.4',url:note+'an2586-stm32-hardware-design-guidelines-stmicroelectronics.pdf#page=8',
    rule:'按实际电源脚配对，检查电源和回流路径。',limit:'具体要求适用于 STM32F10 系列。信号对地电容不能当作去耦。'},
  crystal:{title:'晶振',source:'ST AN2867 Rev 25 图 13',url:note+'an2867-oscillator-design-guide-for-stm8afals-and-stm32-microcontrollers-stmicroelectronics.pdf#page=46',
    rule:'晶振靠近振荡引脚，负载电容靠近晶振，避免回路绕行。',limit:'有源时钟不能套用无源晶振接法。'},
  ferrite:{title:'磁珠',source:'ADI AN-1368 · DC bias and resonance',url:'https://www.analog.com/en/resources/app-notes/an-1368.html',
    rule:'保留滤波前后两个电源域，复核额定电流、直流偏置与谐振。',limit:'不能为了靠近供电脚而合并两侧网络。'},
  regulator:{title:'稳压器',source:'TI LM1117 Rev Q §9.5.1',url:'https://www.ti.com/lit/ds/symlink/lm1117.pdf#page=17',
    rule:'分别检查输入、输出电容及散热空间。',limit:'电容值和稳定性以所选具体型号为准。'},
  cc:{title:'USB-C 受电',source:'ST AN5225 Rev 7 §4.2',url:note+'an5225-usb-typec-and-power-delivery-technology-stmicroelectronics.pdf#page=10',
    rule:'无协议控制器的受电口分别核对 CC1、CC2 下拉，电阻靠近各自引脚。',limit:'不适用于供电口或集成下拉的控制器。'}
})
const power=/^(?:\+?\d+(?:V\d*|\.\d+V)|VCC|VDD|VIN|VOUT|VDDA|AVDD|AVCC|VBUS|VDC|VUSB)$/i
const unique=arr=>[...new Set(arr.filter(Boolean))]
const clock=/(?:OSC(?:32)?|XTAL|HSE|LSE)(?:[_-]?(?:IN|OUT|[12]))?/i
const regulator=c=>/LDO|稳压|REGULATOR|1117|AP2112/i.test(c.device)
const isSupply=(c,name)=>supplyPin(name)||regulator(c)&&/LDO|稳压|REGULATOR|1117/i.test(c.device+' '+c.role)&&/^(?:V?I|V?O|IN|OUT)$/i.test(name)
const hasPad=(item,pin)=>item?.previewPads?.some(p=>String(p.num)===String(pin))
function mapped(item,c){
  return item?.pins?.length&&item.pins.length===Object.keys(c.pins).length&&
    item.pins.every(p=>Object.hasOwn(c.pins,p.pinNumber)&&c.pinNames?.[p.pinNumber]===p.pinName&&hasPad(item,p.pinNumber))
}

// Only fill missing placement hints. A pre-existing near chain can be intentional.
// Never turn such a chain into a cycle or replace a pin specified by the caller.
export function applyDesignKnowledge(design,{suggest=false,catalog}={}){
  const groups=new Map(),notes=[],anchors=[],warnings=[]
  const parts=new Map(design.parts.map(p=>[p.ref,p]))
  const library=catalog&&new Map(catalog.map(item=>[item.part,item]))
  const add=(rule,ref)=>{
    if(!groups.has(rule)) groups.set(rule,new Set())
    groups.get(rule).add(ref)
  }
  const anchor=(c,near,rule,net,nearPin)=>{
    if(!suggest||c.fixed||c.locked||c.edge||c.keepRotation||c.autoCoord===false||
      c.nearPin!=null||c.near!=null&&c.near!==near||c.near&&nearPin==null)return
    const visited=new Set([c.ref])
    for(let ref=near;ref;ref=parts.get(ref)?.near){
      if(visited.has(ref)||!parts.has(ref))return
      visited.add(ref)
    }
    if(library){
      const host=parts.get(near)
      if(!mapped(library.get(c.part),c)||!mapped(library.get(host.part),host))return
    }
    c.near??=near
    if(nearPin!=null)c.nearPin=nearPin
    anchors.push({ref:c.ref,near,rule,net,nearPin})
  }
  const chips=design.parts.filter(p=>/^U\d/.test(p.ref))
  const crystals=design.parts.filter(p=>{
    if(!/^[YX]\d/.test(p.ref)||/USB|HDR|CONN|有源|ACTIVE/i.test(p.device))return false
    const active=unique(Object.values(p.pins)).filter(n=>n!=='GND')
    return active.length===2&&active.every(n=>clock.test(n)&&!power.test(n))
  })
  const used=new Set()
  const pins=chips.flatMap(c=>Object.entries(c.pins).flatMap(([pin,net])=>
    net&&net!=='GND'&&isSupply(c,c.pinNames?.[pin])?[{ref:c.ref,pin,net,name:String(c.pinNames[pin]).trim().toUpperCase()}]:[]))
  for(const c of design.parts)if(c.near&&c.nearPin!=null)used.add(c.near+'.'+c.nearPin)
  for(const c of design.parts){
    const nets=unique(Object.values(c.pins)),names=Object.values(c.pinNames||{}).map(n=>String(n).trim().toUpperCase())
    if(crystals.includes(c)){
      add('crystal',c.ref)
      const hosts=chips.filter(u=>nets.filter(n=>n!=='GND').every(n=>
        Object.entries(u.pins).some(([pin,net])=>n===net&&clock.test(u.pinNames?.[pin]))))
      if(hosts.length===1)anchor(c,hosts[0].ref,'crystal')
    }
    if(/^FB\d/.test(c.ref)){
      add('ferrite',c.ref)
      if(nets.length!==2||nets.includes('GND')) warnings.push(c.ref+' 请核对滤波两侧网络')
    }
    if(/^U\d/.test(c.ref)&&regulator(c))add('regulator',c.ref)
    if(names.includes('CC1')&&names.includes('CC2')){
      add('cc',c.ref)
      // Preserve ccPullDownPad's pin-specific placement, which a generic near
      // assignment would otherwise disable.
      const signals=Object.entries(c.pins).filter(([pin])=>/^CC[12]$/i.test(String(c.pinNames[pin]).trim())).map(([,n])=>n)
      for(const r of design.parts)if(/^R\d/.test(r.ref)&&Object.keys(r.pins).length===2&&
        Object.values(r.pins).includes('GND')&&Object.values(r.pins).some(n=>n&&n!=='GND'&&signals.includes(n)))add('cc',r.ref)
    }
    if(!/^C\d/.test(c.ref)||Object.keys(c.pins).length!==2||!nets.includes('GND')||nets.length!==2)continue
    const net=nets.find(n=>n!=='GND')
    const matches=crystals.filter(p=>Object.values(p.pins).includes(net))
    if(matches.length){
      add('crystal',c.ref)
      if(matches.length===1)anchor(c,matches[0].ref,'crystal',net)
      continue
    }
    const candidates=pins.filter(p=>p.net===net&&(!c.near||c.near===p.ref)&&!/^VBAT|^VREF/.test(p.name))
    if(!candidates.length)continue
    add('bypass',c.ref)
    if(/bulk|储能|reservoir|reset|复位|负载电容|crystal|xtal|反馈|feedback/i.test(c.role))continue
    if(!power.test(net)&&!/去耦|旁路|bypass|decoupl/i.test(c.role))continue
    const namedPin=String(c.role||'').match(/(?:引脚|pin)\s*#?\s*(\d+)\b/i)?.[1]
    const eligible=candidates.filter(p=>!namedPin||p.pin===namedPin)
    // Multiple VDD pins on the same bank may share a rail. Never guess between
    // analog/digital banks or different chips just because they share a supply.
    if(unique(eligible.map(p=>p.ref+'.'+p.name.replace(/[_-]?\d+$/,''))).length!==1)continue
    const picked=eligible.find(p=>!used.has(p.ref+'.'+p.pin))
    if(!picked)continue
    anchor(c,picked.ref,'bypass',net,picked.pin)
    if(c.nearPin!=null)used.add(c.near+'.'+c.nearPin)
  }
  for(const [id,refs] of groups)notes.push({id,refs:[...refs],...designRules[id]})
  return {version:1,notes,anchors,warnings}
}

// Only catalog manufacturer IDs may influence the request. Only a public family
// identifier (never the prompt, net list, attached documents or URL) leaves here.
// A family title match is weaker than an ordering-code match. Neither proves pins.
function product(item){
  if(item?.source!=='LCSC / JLCEDA Cloud'||!/^C\d{1,12}$/.test(item.part))return
  const mpn=String(item.manufacturerPart??'').trim().toUpperCase()
  if(!/^[A-Z][A-Z\d.#+-]{3,31}$/.test(mpn)&&!/^MCP\d{3,6}T?-[A-Z]\/[A-Z]{2,3}$/.test(mpn))return
  const brand=String(item.manufacturer||'').trim()
  const st=mpn.match(/^(STM32[A-Z]\d{3}[A-Z][A-Z\d])[A-Z]\d(?:TR)?$/)
  if(st&&(!brand||/^(?:ST\b|STMicroelectronics\b|意法半导体)/i.test(brand)))
    return {key:st[1],url:'https://www.st.com/en/microcontrollers-microprocessors/'+st[1].toLowerCase()+'.html'}
  const ti=mpn.match(/^((?:ADS|INA|OPA|TCA|TPS|SN65HVD|THS|TLV|LM|DRV)\d{2,6})(?!\d)/)
  if(ti&&/^(?:TI\b|Texas Instruments\b|德州仪器)/i.test(brand))
    return {key:ti[1],url:'https://www.ti.com/product/'+ti[1]}
  const adi=mpn.match(/^((?:AD[A-Z]{0,2}|LTC|MAX)\d{3,6})(?!\d)/)
  if(adi&&/^(?:ADI\b|Analog Devices\b|Maxim\b|亚德诺)/i.test(brand))
    return {key:adi[1],url:'https://www.analog.com/en/products/'+adi[1].toLowerCase()+'.html'}
  const micro=mpn.match(/^((?:ATMEGA|ATTINY|MCP)\d{2,6}|PIC\d{2}[A-Z]{1,2}\d{2,6})(?!\d)/)
  if(micro&&/^(?:Microchip\b|Atmel\b|微芯)/i.test(brand))
    return {key:micro[1],url:'https://www.microchip.com/en-us/product/'+micro[1]}
  const dio=mpn.match(/^(AP\d{4,6})(?!\d)/)
  if(dio&&/^Diodes\b/i.test(brand))
    return {key:dio[1],url:'https://www.diodes.com/part/view/'+dio[1]}
}

export const manufacturerURL=item=>product(item)?.url

const labels={
  unsupported:'暂无对应的厂商查询入口',
  offline:'未联网查询',
  unconfirmed:'未核实厂商产品页',
  unavailable:'厂商资料暂不可用',
  limited:'已达到本次资料查询上限',
  'product-page':'厂商产品页标题匹配，未核验引脚',
  'family-page':'厂商系列页标题匹配，未核验订货后缀及引脚',
}
function evidence(item,status){
  const lookup=product(item)
  return {part:item.part,model:item.manufacturerPart,footprint:item.footprint,
    url:lookup?.url,key:lookup?.key,at:new Date().toISOString(),status,label:labels[status],pinoutVerified:false}
}

// Inspect a bounded prefix of HTML and discard it. Never return raw HTML, web
// content or network error text to the task log, model, or board generator.
async function titleOf(response){
  if(!response.ok||response.redirected||!/^text\/html(?:\s*;|$)/i.test(response.headers.get('content-type'))){
    await response.body?.cancel()
    return ''
  }
  const reader=response.body.getReader()
  let text='',remaining=96*1024
  try{
    const decoder=new TextDecoder()
    while(remaining>0&&!/<\/(?:title|head)>/i.test(text)){
      const {value,done}=await reader.read()
      if(done)break
      const bytes=value.subarray(0,remaining)
      remaining-=bytes.byteLength
      text+=decoder.decode(bytes,{stream:true})
    }
    return text.split(/<\/head>/i,1)[0].match(/<title(?:\s[^>]*)?>([^<]{1,512})<\/title>/i)?.[1].trim().toUpperCase()||''
  }finally{await reader.cancel()}
}

export async function consultManufacturer(item,{fetcher=fetch,signal,offline=false}={}){
  signal?.throwIfAborted()
  const info=product(item)
  if(!info||offline)return evidence(item,offline?'offline':'unsupported')
  const timeout=AbortSignal.timeout(3500)
  try{
    const response=await fetcher(info.url,{signal:signal?AbortSignal.any([signal,timeout]):timeout,
      credentials:'omit',redirect:'error',referrerPolicy:'no-referrer',headers:{accept:'text/html'}})
    const title=await titleOf(response)
    signal?.throwIfAborted()
    const token=title.split(/[\s|:,]/,1)[0]
    return evidence(item,token===String(item.manufacturerPart).trim().toUpperCase()?'product-page':
      token===info.key?'family-page':'unconfirmed')
  }catch{
    signal?.throwIfAborted()
    return evidence(item,'unavailable')
  }
}

export async function researchChips(parts,{signal,fetcher,offline=false}={}){
  signal?.throwIfAborted()
  const chips=[...new Map(parts.filter(p=>/^(?:U|IC)\d/.test(p.ref)).map(p=>[p.part,p])).values()]
  const rows=chips.map(p=>evidence(p,offline?'offline':product(p)?'limited':'unsupported'))
  if(offline)return rows
  // At most two waves of four independent public catalog lookups per design.
  const queue=chips.map((item,i)=>({item,i})).filter(({item})=>product(item)).slice(0,8)
  for(let i=0;i<queue.length;i+=4){
    signal?.throwIfAborted()
    await Promise.all(queue.slice(i,i+4).map(async({item,i})=>{
      rows[i]=await consultManufacturer(item,{signal,fetcher})
    }))
  }
  signal?.throwIfAborted()
  return rows
}

// The caller opts in to web requests for generated cloud-library plans only.
// Build chip identity exclusively from selected catalog entries, not model data.
export async function collectDesignKnowledge(design,catalog,{suggest=false,offline=true,signal,fetcher}={}){
  const library=new Map(catalog.map(c=>[c.part,c]))
  const selected=design.parts.flatMap(({ref,part})=>{
    const item=library.get(part)
    return item?[{...item,ref}]:[]
  })
  const chips=await researchChips(selected,{signal,fetcher,offline})
  signal?.throwIfAborted()
  return {...applyDesignKnowledge(design,{suggest,catalog}),chips}
}
