import {StringDecoder} from 'node:string_decoder'

// Expected units live in the field names. No inference from value ranges, and
// no treatment of PWM as wheel velocity. The same parser receives both paths.
const fields = new Map(Object.entries({
  t_ms: 't', ms: 't', time_ms: 't', timeMs: 't', timestamp_ms:'t', t_s:'t', time_s:'t', t_us:'t',
  seq:'seq', left_mm_s:'l', right_mm_s:'r', target_mm_s:'target',
  left_target_mm_s:'targetL',right_target_mm_s:'targetR',
  yaw_deg_s:'yaw', yaw_rad_s:'yaw', pwm_left_pct:'pl', pwm_right_pct:'pr',
  battery_v:'v', mask:'mask', bits:'mask', checksum:'checksum',
  firmware_sha256:'firmware', board_sha256:'board', revision:'revision'
}))
export const MAX_LINE=4096
export const MAX_SAMPLES=360000
const num=(x,lo=-1e6,hi=1e6,integer=false)=>{
  if(typeof x==='string'){
    const s=x.trim()
    if(!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(s))throw Error('FIELD')
    x=Number(s)
  }
  if(typeof x!=='number'||!Number.isFinite(x)||x<lo||x>hi||integer&&!Number.isSafeInteger(x))throw Error('FIELD')
  return x
}
function splitCsv(line){
  const out=[]
  let value='',quoted=false,closed=false
  for(let i=0;i<line.length;i++){
    const c=line[i]
    if(c==='"'){
      if(quoted&&line[i+1]==='"'){value+='"';i++}
      else if(quoted){quoted=false;closed=true}
      else if(!closed&&!value.trim())quoted=true
      else throw Error('CSV')
    }else if(c===','&&!quoted){out.push(value.trim());value='';closed=false}
    else if(closed&&c.trim())throw Error('CSV')
    else value+=c
  }
  if(quoted)throw Error('CSV')
  out.push(value.trim())
  return out
}

function unpack(values,identity){
  const f={}
  for(const [name,raw] of Object.entries(values)){
    const key=fields.get(name)
    if(!key||raw===null||raw==='')continue
    if(key==='firmware'||key==='board'||key==='revision'){
      if(key!=='revision'&&typeof raw!=='string')throw Error('IDENTITY')
      const v=key==='revision'?num(raw,0,1e9,true):String(raw).toLowerCase()
      if(key!=='revision'&&!/^[0-9a-f]{64}$/.test(v))throw Error('IDENTITY')
      if(identity[key]!=null&&identity[key]!==v)throw Error('IDENTITY')
      identity[key]=v
      continue
    }
    if(key in f||key==='checksum')throw Error('FIELD')
    if(key==='t') f.t=num(raw,0,Number.MAX_SAFE_INTEGER)*(name.endsWith('_s')?1000:name.endsWith('_us')?.001:1)
    else if(key==='seq') f.seq=num(raw,0,0xffffffff,true)
    else if(key==='mask') f.mask=num(raw,0,31,true)
    else if(key==='pl'||key==='pr') f[key]=num(raw,-100,100)
    else if(key==='v') f.v=num(raw,0,1000)
    else f[key]=num(raw)*(name==='yaw_rad_s'?180/Math.PI:1)
  }
  if(!Number.isFinite(f.t)||f.t>Number.MAX_SAFE_INTEGER||!Object.keys(f).some(k=>k!=='seq'&&k!=='t'))throw Error('FIELD')
  return f
}
export function createDecoder({onFrame,onEvent=()=>{},onRaw=()=>{},requireChecksum=false}){
  const decoder=new StringDecoder('utf8')
  let pending='',overflow=false,header,format,last,delta,breakNext=false,count=0,lines=0
  const identity={},stats={},coverage={}
  const event=(code,detail={})=>{
    stats[code]=(stats[code]||0)+1
    onEvent({code,i:count,line:lines,...detail})
  }
  function accept(line,received){
    lines++
    if(lines>MAX_SAMPLES+10000)throw Error('数据行数达到上限')
    if(count>=MAX_SAMPLES)throw Error('采集样本已满')
    if(overflow||line.length>MAX_LINE){overflow=false;event('LONG');breakNext=true;return}
    line=line.replace(/\r$/,'').replace(/^\uFEFF/,'')
    if(!line.trim())return
    onRaw(line)
    let row
    const nextIdentity={...identity}
    try{
      const match=/\*([0-9a-f]{2})$/i.exec(line)
      if(match){
        line=line.slice(0,-3)
        let xor=0
        for(const c of Buffer.from(line))xor^=c
        if(xor!==parseInt(match[1],16))throw Error('CHECK')
      }else if(requireChecksum)throw Error('CHECK')
      const json=line.trimStart().startsWith('{')
      if(!format)format=json?'ndjson':'csv'
      if(json!==(format==='ndjson'))throw Error('FORMAT')
      if(json){
        let obj
        try{obj=JSON.parse(line)}catch{throw Error('JSON')}
        row=unpack(obj,nextIdentity)
      }else{
        const cols=splitCsv(line)
        if(!header){
          const mapped=cols.map(k=>fields.get(k)).filter(Boolean)
          if(!mapped.includes('t')||new Set(mapped).size!==mapped.length||mapped.includes('checksum'))throw Error('HEADER')
          header=cols
          return
        }
        if(cols.length!==header.length)throw Error('CSV')
        row=unpack(Object.fromEntries(header.map((k,i)=>[k,cols[i]])),nextIdentity)
      }
    }catch(e){
      const code=['CHECK','FIELD','IDENTITY','FORMAT','JSON','CSV','HEADER'].includes(e.message)?e.message:'FIELD'
      event(code);breakNext=true
      return
    }
    let gap=breakNext,dt=last?row.t-last.t:0
    if(last){
      const a=last.seq,b=row.seq
      const wraps=a===65535&&b===0||a===0xffffffff&&b===0
      const tickWrap=last.t>0xffff0000&&last.t<=0xffffffff&&row.t<65536
      if(dt===0&&(a===b||b==null)){event('DUP');return}
      if(dt<0&&tickWrap){
        dt+=4294967296
        event('TICK_WRAP')
      }else if(dt<0&&row.t<1000&&(b===0||b===1)&&!wraps){
        event('RESTART');gap=true;delta=undefined;dt=0
      }else if(dt<0){event('ORDER');breakNext=true;return}
      if(a!=null&&b!=null&&(dt>0||!gap)){
        if(wraps)event('SEQ_WRAP')
        else if(b===a){event('DUP');breakNext=true;return}
        else if(b<a){
          if(b===0){event('RESTART');gap=true}
          else{event('ORDER');breakNext=true;return}
        }else if(b>a+1){event('LOST',{lost:b-a-1});gap=true}
      }
      if(dt>0&&delta&&dt>2.5*delta){event('TIME_GAP',{ms:dt});gap=true}
      if(!gap&&dt>0)delta=delta?delta*.9+dt*.1:dt
      for(const k of ['l','r','yaw','mask','pl','pr','v','target','targetL','targetR']){
        if(last[k]!=null&&row[k]==null)event('MISSING',{field:k})
      }
    }
    row.x=last?last.x+Math.max(dt,0):0
    if(gap)row.gap=true
    if(received!=null)row.received=received
    for(const k of Object.keys(row))if(!['seq','t','x','gap','received'].includes(k))coverage[k]=(coverage[k]||0)+1
    Object.assign(identity,nextIdentity)
    last=row;breakNext=false
    onFrame(row,count++)
  }
  return {
    feed(bytes,received){
      const parts=decoder.write(Buffer.from(bytes)).split('\n')
      for(let i=0;i<parts.length;i++){
        if(!overflow)pending+=parts[i]
        if(pending.length>MAX_LINE){pending='';overflow=true}
        if(i<parts.length-1){accept(pending,received);pending=''}
      }
    },
    end({strictEnd=false}={}){
      pending+=decoder.end()
      if(pending||overflow){
        if(strictEnd)event('PARTIAL')
        else accept(pending)
      }
      return {count,lines,format,identity,stats,coverage,durationMs:last?.x||0}
    }
  }
}
