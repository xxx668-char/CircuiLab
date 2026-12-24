import fs from 'node:fs'
import path from 'node:path'
import {spawn} from 'node:child_process'
import {randomUUID,createHash} from 'node:crypto'
import {version,digest,write,hash} from './store.js'
import {clean} from './models.js'
import {check} from './pipeline.js'
import {createDecoder} from './telemetry-decoder.js'
import {parseRuleFile,compareRules,pdfTool,reassessRules} from './rules.js'
import {requireCurrent} from './vehicle.js'

const idPattern=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/
const maxSourceBytes=6*1024*1024
const maxBodyBytes=Math.ceil(maxSourceBytes*4/3)+4096
const chunkSize=2000
const serialLimit=30*60*1000
const reader=path.join(import.meta.dirname,'..','scripts','serial-reader.ps1')

function binding(p){
  const v=version(p)
  return {project:p.id,version:p.head,spec:v.key,board:v.integration?.board?.sha256||null,
    revision:v.integration?.board?.revision??null,integration:digest(v.integration||null)}
}
function folder(store,p,...parts){
  return store.folder(p,'observations','v'+p.head,...parts)
}
function allocate(store,p){
  const token=randomUUID()
  fs.mkdirSync(folder(store,p,token),{recursive:true})
  return token
}
function persist(store,p,token,data,after=0){
  const content={...data,binding:binding(p),token,created:Math.max(Date.now(),after+1)}
  const checksum=digest(content)
  write(folder(store,p,token,'record.json'),{content,checksum})
  return content
}
function record(store,p,token){
  if(!idPattern.test(token))throw Error('记录编号不正确')
  const file=folder(store,p,token,'record.json')
  if(!fs.existsSync(file))throw Error('当前版本找不到这份记录')
  const {content,checksum}=JSON.parse(fs.readFileSync(file,'utf8'))
  if(digest(content)!==checksum||content.token!==token||digest(content.binding)!==digest(binding(p)))throw Error('记录与当前工程不匹配，请核对版本')
  return content
}
function short(item){
  const {type,token,created,source,count,sha256,durationMs}=item
  return {type,token,created,source,count,sha256,durationMs,...(type==='rules'?{
    clauses:item.clauses.length,conflicts:item.clauses.filter(isConflict).length,
    reviewed:item.clauses.filter(c=>c.review).length,flags:item.flags.length,compliance:'未认证'
  }:{})}
}
function records(store,p,strict=false){
  const root=folder(store,p)
  if(!fs.existsSync(root))return []
  const rows=[]
  for(const token of fs.readdirSync(root)){
    if(!idPattern.test(token)||!fs.existsSync(folder(store,p,token,'record.json')))continue
    try{rows.push(short(record(store,p,token)))}
    catch{if(strict)throw Error('调试记录与工程版本不符');rows.push({type:'invalid',token})}
  }
  return rows.sort((a,b)=>(b.created||0)-(a.created||0))
}
export function rulesSummary(store,p){
  // No original rules, serial port names, logs or personal notes in the ZIP.
  const items=records(store,p,true).filter(x=>x.type==='rules').map(({token,...fields})=>fields)
  return {version:p.head,scope:'本地预审，未认证',items,advisory:ruleAdvisory(store,p)}
}
const isConflict=c=>c.status==='模型冲突'||c.disputed||c.review?.label==='冲突'
export function ruleAdvisory(store,p){
  const empty={status:'none',total:0,conflicts:0,pending:0,flags:0,sha256:null,findings:[]}
  let head=p.head
  try{
    while(head){
      const origin={...p,head}
      const latest=records(store,origin,true).find(x=>x.type==='rules')
      if(latest){
        const saved=record(store,origin,latest.token)
        const rules=head===p.head?saved:reassessRules(saved,p)
        const conflicts=rules.clauses.filter(isConflict)
        const pending=rules.clauses.filter(c=>!isConflict(c)&&
          (!c.review||c.review.label==='待核实'))
        const findings=[...conflicts,...pending].slice(0,10).map(c=>({
          page:c.page,line:c.line,key:c.key||null,detail:c.review?.label==='冲突'?'人工复核标记冲突':c.detail
        }))
        return {status:conflicts.length?'conflict':'review',sourceVersion:head,
          total:rules.clauses.length,conflicts:conflicts.length,pending:pending.length,
          flags:rules.flags.length,sha256:rules.sha256,findings}
      }
      const parent=version(origin).parent
      if(parent!=null&&(!Number.isInteger(parent)||parent<1||parent>=head))throw Error('版本链异常')
      head=parent
    }
    return empty
  }catch{return {...empty,status:'invalid'}}
}
function compareIdentity(p,summary){
  const {identity,stats}=summary, b=binding(p)
  const fw=version(p).steps.build
  const conflict=Boolean(stats.IDENTITY||summary.firmware&&summary.firmware!==fw?.elf||
    identity.firmware&&fw?.elf&&![fw.elf,fw.bin].includes(identity.firmware)
    ||identity.board&&b.board&&identity.board!==b.board||identity.revision!=null&&b.revision!=null&&String(identity.revision)!==String(b.revision))
  return conflict?'版本冲突，仅作独立回放':identity.board&&b.board&&identity.firmware&&fw?.ok&&summary.firmware?'声明的板图与固件摘要相符，实物待核':'身份信息不足，不能证明属于当前硬件'
}
function readWindow(store,p,item,part=0){
  if(item.type==='rules')return item
  if(!Number.isInteger(part)||part<0||part>=item.chunks.length)throw Error('回放区间无效')
  const raw=fs.readFileSync(folder(store,p,item.token,String(part)+'.json'))
  if(hash(raw)!==item.chunks[part])throw Error('采样文件校验失败，不能回放')
  const {chunks,...meta}=item
  return {...meta,...JSON.parse(raw),part,total:chunks.length,match:item.source==='simulation'?'仿真记录':compareIdentity(p,item)}
}

// One bounded page of measurements in memory. Always persist full-rate samples;
// the renderer receives limited-rate batches and may downsample for display.
export function makeCapture(store,p,{source='log',requireChecksum=false,emit=()=>{}}={}){
  const token=allocate(store,p)
  const streamHash=createHash('sha256')
  let chunks=[],frames=[],events=[],pendingFrames=[],pendingEvents=[],lastFlush=0,closed=false
  let bytes=0,discard=0
  const commit=()=>{
    if(!frames.length)return
    const payload=JSON.stringify({frames,events})
    write(folder(store,p,token,String(chunks.length)+'.json'),payload)
    chunks.push(hash(payload));frames=[];events=[]
  }
  function display(now){
    if(source!=='serial'||now-lastFlush<120||!pendingFrames.length&&!pendingEvents.length)return
    emit({kind:'batch',frames:pendingFrames,events:pendingEvents,summary:{count:chunks.length*chunkSize+frames.length,bytes,discard}})
    pendingFrames=[];pendingEvents=[];lastFlush=now
  }
  const decoder=createDecoder({
    requireChecksum,
    onEvent(e){
      if(events.length<256)events.push(e)
      else discard++
      if(source==='serial'&&pendingEvents.length<80)pendingEvents.push(e)
    },
    onFrame(frame){
      frames.push(frame)
      if(source==='serial'){
        if(pendingFrames.length>=600){pendingFrames.shift();pendingFrames[0]={...pendingFrames[0],gap:true};discard++}
        pendingFrames.push(frame)
      }
      if(frames.length===chunkSize)commit()
    }
  })
  return {
    feed(raw,now=Date.now()){
      if(closed)throw Error('采集已关闭')
      bytes+=raw.length
      if(bytes>96*1024*1024)throw Error('已达到采集容量')
      streamHash.update(raw)
      decoder.feed(raw,source==='serial'?now:undefined)
      display(now)
    },
    end(reason='done'){
      if(closed)throw Error('采集已关闭')
      closed=true
      const stats=decoder.end({strictEnd:source==='serial'})
      if(!stats.count)throw Error('缺少有效样本，请检查时间单位、字段名和校验码')
      if(events.length&&!frames.length&&chunks.length){
        const last=folder(store,p,token,String(chunks.length-1)+'.json')
        const old=JSON.parse(fs.readFileSync(last,'utf8'))
        events=[...old.events,...events];frames=old.frames;chunks.pop()
      }
      commit();display(Infinity)
      return persist(store,p,token,{type:'log',source,sha256:streamHash.digest('hex'),...stats,
        chunks,reason,bytes,discard,firmware:version(p).steps.build?.elf||null})
    }
  }
}
export function serialSettings(params){
  const {port,baud,consent}=params
  if(typeof port!=='string'||!/^COM[1-9]\d{0,2}$/.test(port)||+port.slice(3)>256)throw Error('请明确指定 COM1 到 COM256 的端口')
  if(![9600,19200,38400,57600,115200,230400,460800,921600].includes(baud))throw Error('波特率不可用')
  if(consent!==true)throw Error('请确认端口和设备复位风险')
  return {port,baud}
}
function openReader({port,baud}){
  if(process.platform!=='win32')throw Error('只读串口需要 Windows')
  const {SystemRoot,WINDIR,TEMP,TMP}=process.env
  const exe=path.join(SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe')
  // Strict numeric allow-list. Never send application bytes, commands, echo,
  // reset toggles, or reconnect. Drivers can still change RTS/DTR on open.
  return spawn(exe,['-NoLogo','-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass',
    '-File',reader,'-PortName',port,'-BaudRate',String(baud)],
    {stdio:['ignore','pipe','pipe'],env:{SystemRoot,WINDIR,TEMP,TMP},windowsHide:true,shell:false})
}

function payload(data){
  if(typeof data!=='string'||data.length>maxBodyBytes||!/^[A-Za-z0-9+/]+={0,2}$/.test(data))throw Error('文件不能为空')
  const raw=Buffer.from(data,'base64')
  if(raw.length>maxSourceBytes||raw.toString('base64')!==data)throw Error('文件编码错误或超过 6 MB')
  return raw
}
function fromTrace(store,p,mode){
  if(!['single','mcu'].includes(mode))throw Error('仿真来源不存在')
  const step=version(p).steps[mode]
  if(!step?.path||!check(store,p,step))throw Error('请先试跑，确保轨迹可核验')
  const data=JSON.parse(fs.readFileSync(store.folder(p,step.path,'trace.json'),'utf8'))
  const radius=version(p).spec.wheelMm/2
  const capture=makeCapture(store,p,{source:'simulation'})
  for(const [seq,s] of data.frames.entries()){
    capture.feed(Buffer.from(JSON.stringify({seq,t_ms:s.t*1000,left_mm_s:s.wheelL*radius,right_mm_s:s.wheelR*radius,
      yaw_rad_s:s.omega,pwm_left_pct:s.commandLeft*100,pwm_right_pct:s.commandRight*100,mask:s.bits})+'\n'))
  }
  return capture.end('simulation-'+mode)
}

export function createTelemetry(store,{open=openReader,resolveBoard}={}){
  let active
  const opened=new Set()
  function stream(res,p,params){
    const settings=serialSettings(params)
    if(active)throw Error('已有采集会话，请先停止')
    if(typeof params.key!=='string'||!idPattern.test(params.key)||opened.has(params.key))throw Error('重复或无效的采集会话编号')
    if(res.destroyed||res.writableEnded)throw Error('连接已关闭')
    opened.add(params.key)
    if(opened.size>4096)opened.delete(opened.values().next().value)
    const emit=o=>{if(!res.destroyed&&!res.writableEnded)res.write(JSON.stringify(o)+'\n')}
    const capture=makeCapture(store,p,{source:'serial',emit,requireChecksum:params.requireChecksum===true})
    const child=open(settings)
    res.writeHead(200,{'Content-Type':'application/x-ndjson; charset=utf-8','Cache-Control':'no-store'})
    let reason='disconnect',ready=false,ended=false,stopped=false
    function stop(why){
      if(stopped||ended)return
      stopped=true;reason=why;child.kill()
    }
    const timer=setTimeout(()=>stop('limit'),serialLimit)
    const connect=setTimeout(()=>{if(!ready)stop('timeout')},10000)
    timer.unref();connect.unref()
    const handle={stop,key:params.key,project:p.id}
    active=handle
    res.on('close',()=>stop('client-closed'))
    child.stderr.setEncoding('utf8')
    let status=''
    child.stderr.on('data',text=>{
      status=(status+text).slice(-256)
      if(!ready&&status.includes('READY')){ready=true;emit({kind:'connected'})}
    })
    child.stdout.on('data',raw=>{
      if(ended||stopped)return
      if(res.writableLength>2*1024*1024)return stop('backpressure')
      try{capture.feed(raw)}catch{stop('limit')}
    })
    const finish=()=>{
      if(ended)return
      ended=true;clearTimeout(timer);clearTimeout(connect)
      if(active===handle)active=null
      try{emit({kind:'saved',item:short(capture.end(reason)),reason})}
      catch{emit({kind:'error',error:ready?'未收到可回放的数据，核对字段、波特率或端口状态':'未打开设备，请核对端口、访问权限和连接状态'})}
      if(!res.destroyed)res.end()
    }
    child.once('error',finish);child.once('close',finish)
  }
  async function handle(req,res,route,q,send){
    try{
      if(req.method!=='POST'||req.headers['x-workshop']!=='local'||req.headers['content-type']!=='application/json')return send({},403)
      let str=''
      req.setEncoding('utf8')
      for await(const part of req){str+=part;if(str.length>maxBodyBytes)return send({error:'文件过大'},413)}
      const params=JSON.parse(str)
      if(route==='/api/telemetry/stop'){
        const stopped=Boolean(active&&params.key===active.key&&params.id===active.project)
        if(stopped)active.stop('user')
        return send({stopped})
      }
      const p=store.get(params.id)
      if(p.head!==params.head)throw Error('版本已改变，请刷新后重新选择资料')
      let stale=false
      try{requireCurrent(p,resolveBoard)}catch{stale=true}
      const read=(item,part=0)=>{
        const result=readWindow(store,p,item,part)
        if(stale){
          if(result.type==='rules')result.flags.push('关联板卡已变化，当前仅显示旧版复核记录')
          else result.match='关联板卡已变化，仅作历史回放'
        }
        return send(result)
      }
      if(route==='/api/telemetry/list')return send({rows:records(store,p),pdf:!!pdfTool(),
        live:process.platform==='win32'&&!stale,stale,advisory:ruleAdvisory(store,p)})
      if(route==='/api/telemetry/read')return read(record(store,p,params.token),params.part)
      if(stale)throw Error('关联板已变化，历史记录仅供查看。请先重新关联。')
      if(route==='/api/telemetry/live')return stream(res,p,params)
      if(route==='/api/telemetry/sim')return read(fromTrace(store,p,params.mode))
      if(route==='/api/telemetry/import'){
        const raw=payload(params.data)
        if(params.kind==='log'){
          const capture=makeCapture(store,p)
          capture.feed(raw);return read(capture.end())
        }
        if(params.kind!=='rules'||!['pdf','text'].includes(params.format))throw Error('请核对输入类型')
        const rules=await parseRuleFile(raw,p,{format:params.format,group:String(params.group||''),edition:String(params.edition||'')},store.folder(p))
        if(store.get(p.id).head!==p.head)throw Error('工程版本已经改变')
        requireCurrent(p,resolveBoard)
        const latest=records(store,p).find(x=>x.type==='rules')
        if(latest)rules.changes=compareRules(record(store,p,latest.token),rules)
        return read(persist(store,p,allocate(store,p),rules,latest?.created))
      }
      if(route==='/api/telemetry/review'){
        const prev=record(store,p,params.token)
        if(prev.type!=='rules'||!Number.isInteger(params.row)||!prev.clauses[params.row])throw Error('请核对条款编号')
        if(records(store,p).find(x=>x.type==='rules')?.token!==prev.token)throw Error('请打开最新规则版本复核')
        const note=clean(params.note||'').trim().slice(0,240)
        if(!['待核实','人工复核','不适用','冲突'].includes(params.label)||!note)throw Error('请选择结论并说明依据')
        prev.clauses[params.row].review={label:params.label,note}
        return read(persist(store,p,allocate(store,p),{...prev,parent:prev.token},prev.created))
      }
      return send({},404)
    }catch(e){
      const msg=e?.code||e instanceof SyntaxError||e instanceof TypeError?'无法读取资料，请核对格式、记录与权限':clean(e.message)
      return send({error:msg},400)
    }
  }
  return {handle,close(){active?.stop('server-closed')}}
}
