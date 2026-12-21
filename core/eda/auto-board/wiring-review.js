import {digest} from './native.js'
import {resolvePlacementHints,supplyPin} from './placement-hints.js'

// The client receives opaque choices only. Never merge client-supplied pins.
export function wiringBatch(input,catalog){
  const missing=[],issues=[],parts=[]
  for(const p of input.parts){
    const device=catalog.find(d=>d.part===p.part)
    if(!device||!Array.isArray(device.pins))continue
    const pins={},pinNames={}
    for(const [i,{pinNumber:n,pinName:name}] of device.pins.entries()){
      const value=p.pins==null?p.nets?.[i]:p.pins[n]
      if(typeof value==='string')pins[n]=value
      else if(/^J\d+$/.test(p.ref)&&/^\d+$/.test(n)&&p.pins&&!Array.isArray(p.pins)&&typeof p.pins==='object'&&!Object.hasOwn(p.pins,n)&&!p.fixed&&!p.locked)
        missing.push({ref:p.ref,code:'CONTACT_UNSPECIFIED',before:p.part+' · '+n+' '+(name||'')+' 未分配',choices:[{pin:String(n),label:'确认该脚悬空（NC）'}]})
      pinNames[n]=name
    }
    parts.push({...p,device:device.name,pins,pinNames})
  }
  const conflicts=[]
  resolvePlacementHints(parts,conflicts)
  for(const ref of conflicts){
    const cap=parts.find(p=>p.ref===ref),nets=Object.values(cap.pins),choices=[]
    if(!cap.fixed&&!cap.locked&&nets.includes('GND'))for(const host of parts.filter(p=>/^U\d+$/.test(p.ref))){
      for(const [pin,net] of Object.entries(host.pins)){
        const name=host.pinNames[pin]
        if(net&&net!=='GND'&&nets.includes(net)&&supplyPin(name))
          choices.push({near:host.ref,pin,label:'只改定位 → '+host.ref+'.'+pin+' '+name+' · '+net})
      }
    }
    if(choices.length)issues.push({ref,code:'SUPPLY_ANCHOR_CONFLICT',before:nets.join(' / ')+' · '+cap.near+'.'+cap.nearPin+' 无同网供电脚证据',choices})
  }
  issues.push(...missing)
  return {hash:digest(JSON.stringify([input,catalog,issues])),checked:parts.length,issues}
}

export function selectWiring(input,batch,body){
  if(body?.hash!==batch.hash||!Array.isArray(body.picks)||!body.picks.length)throw Error('确认内容已过期或为空')
  const next=structuredClone(input),seen=new Set()
  for(const {index,choice} of body.picks){
    const item=batch.issues[index],option=item?.choices[choice]
    if(!Number.isInteger(index)||!Number.isInteger(choice)||!option||seen.has(index))throw Error('无效或重复的核对项')
    seen.add(index)
    const part=next.parts.find(p=>p.ref===item.ref)
    if(!part||part.fixed||part.locked)throw Error('目标已变更')
    if(item.code==='CONTACT_UNSPECIFIED')part.pins[option.pin]=''
    else Object.assign(part,{near:option.near,nearPin:option.pin})
  }
  return next
}

export async function reviewWiring(input,catalog,ask,checkpoint){
  for(;;){
    const batch=wiringBatch(input,catalog)
    if(!batch.issues.length)return input
    const next=await ask(batch,body=>selectWiring(input,batch,body))
    checkpoint(next)
    input=next
  }
}
