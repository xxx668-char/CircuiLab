const escapeHtml=s=>String(s??'').replace(/[&<>"']/g,c=>'&#'+c.charCodeAt(0)+';')
const eventNames={
  ORDER:'时间或序号乱序',RESTART:'设备疑似重启',DUP:'重复帧',CHECK:'校验异常',LOST:'序号跳变',
  SEQ_WRAP:'序号回绕',TICK_WRAP:'计时回绕',MISSING:'通道中断',TIME_GAP:'采样间隔异常',
  HEADER:'表头异常',FIELD:'字段异常',LONG:'超长帧',FORMAT:'格式不一致',CSV:'列数异常',
  JSON:'无效 JSON',IDENTITY:'身份变更',PARTIAL:'末帧不完整'
}
const signals={
  l:['左轮','mm/s','#118674'],r:['右轮','mm/s','#467dd4'],
  target:['目标','mm/s','#be6a27'],targetL:['左目标','mm/s','#829545'],targetR:['右目标','mm/s','#9067b8'],
  pl:['左 PWM','%','#108572'],pr:['右 PWM','%','#647cda'],yaw:['偏航角速度','°/s','#a96dc7'],
  v:['供电','V','#d58732'],mask:['阵列','位掩码','#388bc4']
}
const views=[
  ['轮速',['l','r','target','targetL','targetR']],
  ['电机指令',['pl','pr']],['转向',['yaw']],['光电',['mask']],['电压',['v']]
]
function title(record){
  const when=new Date(record.created).toLocaleString('zh-CN',{hour12:false})
  if(record.type==='invalid')return '记录校验失败'
  return when+'  ·  '+(record.type==='rules'?'规则 '+record.clauses+' 条':
    ({serial:'串口',log:'导入',simulation:'仿真'}[record.source]||'记录')+' '+record.count+' 帧')
}
const fmt=n=>n==null?'—':Number(n.toFixed(2)).toString()
const sourceName={serial:'串口采集',log:'文件导入 · 来源自述',simulation:'仿真回放'}
const reasons={disconnect:'设备已断开',limit:'达到采集上限',user:'已手动停止','client-closed':'页面已断开','server-closed':'服务已关闭',backpressure:'接收缓冲已满'}
function draw(canvas,frames,keys,at){
  if(!frames.length)return
  const width=canvas.clientWidth,height=canvas.clientHeight
  if(!width||!height)return
  const factor=Math.min(devicePixelRatio||1,2)
  canvas.width=Math.round(width*factor);canvas.height=Math.round(height*factor)
  const ctx=canvas.getContext('2d'),css=getComputedStyle(canvas)
  ctx.scale(factor,factor)
  const values=frames.flatMap(f=>keys.map(k=>f[k])).filter(Number.isFinite)
  ctx.fillStyle=css.getPropertyValue('--sub')
  ctx.font='12px "Segoe UI","Microsoft YaHei UI",sans-serif'
  if(!values.length){ctx.fillText('没有这个通道的有效记录',24,40);return}
  const lo=Math.min(0,...values),hi=Math.max(lo+1,...values)
  const start=frames[0].x,end=frames.at(-1).x
  const x=f=>55+(f.x-start)/Math.max(1,end-start)*(width-72)
  const y=v=>16+(hi-v)/(hi-lo)*(height-50)
  const ink=css.getPropertyValue('--sub')
  ctx.textAlign='right'
  for(let i=0;i<=3;i++){
    const tick=lo+(hi-lo)/3*i
    ctx.fillText(fmt(tick),48,y(tick)+4)
    ctx.strokeStyle=css.getPropertyValue('--line')
    ctx.beginPath();ctx.moveTo(55,y(tick));ctx.lineTo(width-17,y(tick));ctx.stroke()
  }
  ctx.fillText(fmt(end/1000)+' s',width-14,height-10)
  ctx.textAlign='left';ctx.fillText(fmt(start/1000)+' s',55,height-10)
  for(let i=1;i<frames.length;i++){
    if(frames[i].gap){
      ctx.fillStyle='rgba(229,132,38,.20)'
      ctx.fillRect(x(frames[i-1]),16,Math.max(x(frames[i])-x(frames[i-1]),2),height-50)
    }
  }
  ctx.lineWidth=1.8
  for(const key of keys){
    ctx.strokeStyle=signals[key][2];ctx.fillStyle=signals[key][2]
    let active=false
    ctx.beginPath()
    for(const f of frames){
      if(f[key]==null){active=false;continue}
      const xx=x(f),yy=y(f[key])
      if(!active||f.gap){ctx.moveTo(xx,yy);ctx.fillRect(xx-1.5,yy-1.5,3,3)}
      else ctx.lineTo(xx,yy)
      active=true
    }
    ctx.stroke()
  }
  ctx.setLineDash([3,3]);ctx.lineWidth=1;ctx.strokeStyle=ink
  ctx.beginPath();ctx.moveTo(x(frames[at]),16);ctx.lineTo(x(frames[at]),height-34);ctx.stroke()
}
function assess(item,frame){
  if(frame.gap)return '前面存在采样中断。先检查时间、序号、帧校验和端口状态。'
  if(frame.l==null||frame.r==null)return '缺少左右轮同步读数，不能用 PWM 代替轮速。'
  if(frame.mask===0)return '五路探头当前均未检出线。请核对极性、离地高度与入弯前的轮速差。'
  if(frame.mask===31)return '五路同时触发。请对照路口、标线宽度与传感器阈值。'
  if(Math.abs(frame.l-frame.r)>Math.max(25,Math.abs(frame.l+frame.r)*.2)){
    return '左右轮存在速度差。先对照转向命令和编码器方向，再检查供电、负载与控制饱和。'
  }
  return '这里显示已有采样。未提供外部定位时，不能据此判定真实轨迹偏差。'
}
const html='<div class="tm-bar"><button data-mode="log" class="on">波形回放</button><button data-mode="serial">只读串口</button><button data-mode="rules">赛事规则</button><span id="tm-version"></span></div>'+
'<div id="tm-log" class="tm-tools"><button data-file="source" class="accent">导入日志</button><input id="tm-source" type="file" accept=".csv,.jsonl,.ndjson" hidden><button id="tm-sim">载入桌面试跑</button><button id="tm-mcu">载入固件试跑</button></div>'+
'<details id="tm-format"><summary>查看日志列名与单位</summary><p>支持 UTF-8 CSV（首行为表头）或逐行 JSON，文件 ≤ 6 MB。时间必填，至少提供一个信号。空值按缺失处理。</p><code>t_ms,seq,left_mm_s,right_mm_s,pwm_left_pct,pwm_right_pct,mask,yaw_deg_s,battery_v</code>'+
'<p>时间可改用 t_us 或 t_s。可选 target_mm_s、left_target_mm_s、right_target_mm_s、board_sha256、firmware_sha256、revision。阵列 mask 取 0 到 31，第 0 位在左。可在行尾加 *HH，按前文 UTF-8 字节异或校验。</p></details>'+
'<div id="tm-rules" hidden><div class="tm-tools"><input id="tm-edition" maxlength="72" placeholder="赛事与届次" aria-label="赛事与届次"><input id="tm-group" maxlength="72" placeholder="参赛组别" aria-label="参赛组别"><button data-file="rulefile" class="accent">导入规则</button><input id="tm-rulefile" type="file" accept=".pdf,.md,.txt" hidden></div><p id="tm-pdf"></p></div>'+
'<div id="tm-serial" hidden><p>只读采集，8N1，无握手。不自动重连、不写参数。端口打开时驱动仍可能改变 DTR 或 RTS，引发设备复位。先隔离动力并核实接线。</p><div class="tm-tools"><input id="tm-port" placeholder="COM 端口" aria-label="COM 端口" maxlength="6"><select id="tm-baud" aria-label="波特率">'+
[9600,19200,38400,57600,115200,230400,460800,921600].map(n=>'<option '+(n===115200?'selected':'')+'>'+n+'</option>').join('')+'</select><label><input type="checkbox" id="tm-xor"> 必须有校验码</label></div><div class="tm-tools"><label><input type="checkbox" id="tm-consent"> 已确认端口与复位风险</label>'+
'<button id="tm-start" class="accent">开始采集</button><button id="tm-stop" hidden>停止并保存</button></div><p>单次最多 30 分钟、36 万帧或 96 MB，以先到者为准。请按日志格式每帧发送换行符。</p></div>'+
'<div class="tm-tools" id="tm-history"><select id="tm-items" aria-label="当前版本记录"></select></div><div id="tm-status" role="status"></div>'+
'<div id="tm-chart" hidden><div id="tm-meta"></div><div class="tm-tools"><select id="tm-view" aria-label="波形通道"></select><button id="tm-back">上一段</button><span id="tm-part"></span><button id="tm-forward">下一段</button></div>'+
'<canvas id="tm-plot" aria-label="采样波形，缺帧处断线"></canvas><div id="tm-legend"></div><div class="tm-tools"><button id="tm-play">播放</button><input aria-label="采样帧" id="tm-at" type="range" min="0" value="0"><b id="tm-clock"></b></div><div id="tm-tip"></div><div id="tm-events"></div></div>'+
'<div id="tm-detail"></div>'

export function installTelemetry({project,notify,onRules}){
  const root=document.getElementById('telemetry')
  if(!root)return {refresh(){},home(){}}
  root.innerHTML=html
  const el=name=>root.querySelector('#tm-'+name)
  let key='',generation=0,mode='log',rows=[],item,play,live
  const liveButtons=()=>root.querySelectorAll('[data-mode],#tm-port,#tm-baud,#tm-xor,#tm-consent')
  const request=async(name,data={},source=project(),signal)=>{
    const res=await fetch('api/telemetry/'+name,{method:'POST',headers:{'Content-Type':'application/json','X-Workshop':'local'},
      body:JSON.stringify({id:source.id,head:source.head,...data}),signal,keepalive:name==='stop'})
    if(name==='live'&&res.ok)return res
    const value=await res.json()
    if(!res.ok)throw Error(value.error||'读取失败')
    return value
  }
  const error=e=>{el('status').textContent=e.message;notify(e.message)}
  function busy(work){
    const tag=++generation
    el('status').textContent='正在读取…'
    Promise.resolve().then(()=>work(tag)).catch(e=>{if(tag===generation)error(e)})
  }
  function pause(){
    if(play)clearInterval(play)
    play=null;el('play').textContent='播放'
  }
  function clear(){
    pause();item=null;el('chart').hidden=true;el('detail').replaceChildren();el('status').textContent=''
  }
  function history(){
    const arr=rows.filter(x=>x.type===(mode==='rules'?'rules':'log')||x.type==='invalid')
    el('items').replaceChildren(...arr.map(r=>new Option(title(r),r.token)))
    el('history').hidden=!arr.length||mode==='serial'
    return arr[0]
  }
  function render(){
    if(!item?.frames?.length)return
    const f=item.frames,i=+el('at').value,point=f[i]
    const keys=views[+el('view').value][1]
    draw(el('plot'),f,keys,i)
    el('legend').innerHTML=keys.filter(k=>item.coverage?.[k]||f.some(x=>x[k]!=null)).map(k=>
      '<span style="border-color:'+signals[k][2]+'">'+signals[k][0]+' <b>'+fmt(point[k])+'</b> '+signals[k][1]+'</span>').join('')
    el('tip').textContent=assess(item,point)
    el('clock').textContent=fmt(point.x/1000)+' s'
  }
  function showLog(data){
    const wasLive=!!live&&!!item?.frames
    item=data
    const f=data.frames
    el('chart').hidden=false;el('detail').replaceChildren()
    const stats=Object.entries(data.stats||{}).map(([k,v])=>(eventNames[k]||k)+' '+v)
    el('meta').textContent=sourceName[data.source]+' · '+data.count+' 帧 · '+(data.match||'正在接收')+
      (reasons[data.reason]?' · '+reasons[data.reason]:'')+(stats.length?' · '+stats.join(' / '):'')+
      (data.discard?' · 显示合并 '+data.discard:'')
    el('back').disabled=!data.part;el('forward').disabled=!(data.part+1<data.total)
    el('part').textContent=live?'实时':(data.part+1)+' / '+data.total
    el('play').disabled=!!live
    el('at').max=f.length-1;el('at').value=live?f.length-1:0
    if(!wasLive){
      const previous=el('view').value
      const available=views.map(([label,keys],i)=>[label,i,keys.some(k=>data.coverage?.[k]||f.some(x=>x[k]!=null))])
      el('view').replaceChildren(...available.filter(t=>live||t[2]).map(([label,i])=>new Option(label,i)))
      if(!el('view').options.length)el('view').append(new Option('轮速',0))
      if([...el('view').options].some(o=>o.value===previous))el('view').value=previous
    }
    el('events').replaceChildren(...(data.events||[]).slice(0,24).map(e=>{
      const b=document.createElement('button')
      b.textContent='第 '+e.line+' 行 · '+eventNames[e.code]+(e.field?' '+signals[e.field][0]:'')+(e.lost?' '+e.lost+' 帧':'')
      b.disabled=!!live
      b.onclick=()=>{pause();el('at').value=Math.min(f.length-1,Math.max(0,e.i-data.part*2000));render()}
      return b
    }))
    render()
  }
  function showRules(d){
    const esc=escapeHtml
    const change=d.changes
    el('detail').innerHTML='<h3>'+esc([d.edition,d.group].filter(Boolean).join(' · ')||'赛事资料')+'</h3><p>'+
      d.pages+' 页 · '+d.clauses.length+' 条摘录 · SHA-256 '+esc(d.sha256.slice(0,16))+'…</p>'+
      '<p class="tm-warning">仅供模型预审，未认证。请核对原文件、适用组别与补充通知。'+esc(d.flags.join('。'))+'</p>'+
      (change?'<p>与上次规则相比，新增 '+change.inserted+'，删除 '+change.removed+'。'+esc(change.affected.join('，'))+(change.incompatible?'。两版可能冲突，需核实适用范围。':'')+'</p>':'')+
      '<div class="tm-clauses">'+d.clauses.map((c,i)=>
        '<details><summary>第 '+c.page+' 页 · '+c.line+' 行　'+esc(c.scope)+'　<b class="'+(c.disputed||c.status==='模型冲突'?'tm-warning':'')+'">'+esc(c.status)+(c.disputed?' · 条款冲突':'')+'</b>'+(c.review?'　'+esc(c.review.label):'')+'</summary><blockquote>'+
        esc(c.text)+'</blockquote><p>'+esc(c.detail)+'</p>'+(c.review?'<p>复核依据　'+esc(c.review.note)+'</p>':'')+
        '<form class="tm-tools" data-clause="'+i+'"><select aria-label="复核结论"><option>待核实</option><option>人工复核</option><option>冲突</option><option>不适用</option></select><input aria-label="复核依据" placeholder="填写依据" required maxlength="240"><button>保存复核</button></form></details>').join('')+'</div>'
    for(const form of el('detail').querySelectorAll('form'))form.onsubmit=e=>{
      e.preventDefault()
      save('review',{token:d.token,row:+form.dataset.clause,label:form.querySelector('select').value,note:form.querySelector('input').value})
    }
  }
  function show(data){
    clear();item=data
    el('items').value=data.token
    if(data.type==='rules')showRules(data)
    else showLog(data)
  }
  async function fetchList(tag,result){
    const list=await request('list')
    if(tag!==generation)return
    rows=list.rows
    el('pdf').textContent='按页分隔的 UTF-8 文本或 Markdown'+(list.pdf?'，也可读取文字 PDF':'。PDF 工具不可用')+'。原文仅在本地提取，自动核对部分尺寸、主控和线色。'
    el('start').disabled=!list.live
    for(const b of root.querySelectorAll('[data-file],#tm-sim,#tm-mcu'))b.disabled=!!list.stale
    if(project()?.plan&&list.advisory&&JSON.stringify(project().plan.rules)!==JSON.stringify(list.advisory)){
      project().plan.rules=list.advisory
      onRules?.()
    }
    const first=history()
    clear()
    if(result)return show(result)
    if(mode!=='serial'&&first){
      const value=await request('read',{token:first.token})
      if(tag===generation)show(value)
    }else if(list.stale)el('status').textContent='关联板卡已变化。请先重新关联，旧记录仅供查看。'
    else if(mode==='rules'&&list.advisory?.sourceVersion){
      const a=list.advisory
      el('status').textContent='按 V'+a.sourceVersion+' 条款对本版重新预审，'+a.conflicts+' 处冲突，'+a.pending+' 条待核。请在当前版本导入适用规则后复核。'
      el('detail').replaceChildren(...a.findings.map(f=>{
        const row=document.createElement('p')
        row.textContent='第 '+f.page+' 页 · '+f.line+' 行　'+f.detail
        return row
      }))
    }else if(mode!=='serial')el('status').textContent='当前整机版本没有'+(mode==='rules'?'赛事规则，继续通用训练。':'记录，可导入日志或载入已完成的试跑。')
  }
  function save(name,params){
    busy(async tag=>{
      const result=await request(name,params)
      if(tag===generation)await fetchList(tag,result)
    })
  }
  function read(token,part=0){
    pause()
    busy(async tag=>{
      const result=await request('read',{token,part})
      if(tag===generation)show(result)
    })
  }
  function changeMode(value){
    if(live)return
    mode=value
    for(const button of root.querySelectorAll('[data-mode]'))button.classList.toggle('on',button.dataset.mode===mode)
    for(const t of ['log','serial','rules'])el(t).hidden=t!==mode
    el('format').hidden=mode==='rules'
    clear();busy(tag=>fetchList(tag))
  }
  for(const b of root.querySelectorAll('[data-mode]'))b.onclick=()=>changeMode(b.dataset.mode)
  for(const b of root.querySelectorAll('[data-file]'))b.onclick=()=>el(b.dataset.file).click()
  for(const id of ['port','baud'])el(id).oninput=()=>{el('consent').checked=false}
  for(const name of ['source','rulefile'])el(name).onchange=async evt=>{
    const source=evt.target.files[0],tag=generation
    evt.target.value=''
    if(!source)return
    if(source.size>6*1024*1024)return notify('文件上限为 6 MB')
    const reader=new FileReader()
    reader.onerror=()=>notify('文件读取失败')
    reader.onload=()=>{
      if(tag!==generation)return
      save('import',{data:reader.result.split(',')[1],kind:name==='source'?'log':'rules',
        format:/\.pdf$/i.test(source.name)?'pdf':'text',edition:el('edition').value,group:el('group').value})
    }
    reader.readAsDataURL(source)
  }
  el('sim').onclick=()=>save('sim',{mode:'single'})
  el('mcu').onclick=()=>save('sim',{mode:'mcu'})
  el('items').onchange=e=>read(e.target.value)
  el('back').onclick=()=>read(item.token,item.part-1)
  el('forward').onclick=()=>read(item.token,item.part+1)
  el('view').onchange=render
  el('at').oninput=()=>{pause();render()}
  el('play').onclick=()=>{
    if(play)return pause()
    if(+el('at').value>=item.frames.length-1)el('at').value=0
    const t0=performance.now(),first=item.frames[+el('at').value].x
    el('play').textContent='暂停'
    play=setInterval(()=>{
      let i=+el('at').value
      while(i<item.frames.length-1&&item.frames[i+1].x-first<=performance.now()-t0)i++
      el('at').value=i;render()
      if(i>=item.frames.length-1)pause()
    },40)
  }
  function stop(){
    if(!live)return
    request('stop',{key:live.key},live.project).catch(()=>{})
    live.ctrl.abort()
    live=null;setActive(false)
  }
  function setActive(active){
    liveButtons().forEach(b=>b.disabled=active)
    el('stop').hidden=!active;el('start').hidden=active
    el('consent').checked=false
  }
  el('stop').onclick=()=>{
    if(live)request('stop',{key:live.key},live.project).catch(error)
  }
  el('start').onclick=async()=>{
    if(live)return
    const options={port:el('port').value.trim().toUpperCase(),baud:+el('baud').value,
      consent:el('consent').checked,requireChecksum:el('xor').checked,key:crypto.randomUUID()}
    if(!options.consent)return notify('请确认设备与复位风险后再打开端口')
    const tag=++generation,ctx={key:options.key,project:project(),ctrl:new AbortController()}
    live=ctx;clear();setActive(true)
    el('status').textContent='正在打开所选端口…'
    try{
      const res=await request('live',options,ctx.project,ctx.ctrl.signal)
      const reader=res.body.pipeThrough(new TextDecoderStream()).getReader()
      let text='',frames=[],events=[],saved
      for(;;){
        const {done,value}=await reader.read()
        if(tag!==generation)return
        if(done)break
        text+=value
        const lines=text.split('\n');text=lines.pop()
        for(const line of lines){
          if(!line)continue
          const ev=JSON.parse(line)
          if(ev.kind==='error')throw Error(ev.error)
          if(ev.kind==='connected')el('status').textContent='只读采集中 · '+options.port+' · '+options.baud
          if(ev.kind==='saved')saved=ev.item
          if(ev.kind==='batch'){
            frames=[...frames,...ev.frames].slice(-600);events=[...events,...ev.events].slice(-8)
            if(frames.length)showLog({frames,events,source:'serial',...ev.summary})
          }
        }
      }
      if(saved){live=null;setActive(false);changeMode('log')}
      else throw Error('采集已中止，请检查历史记录')
    }catch(e){if(tag===generation)error(e)}
    finally{if(live===ctx){live=null;setActive(false)}}
  }
  new ResizeObserver(()=>{if(!root.hidden)render();else pause()}).observe(root)
  window.addEventListener('pagehide',stop)
  function home(){generation++;key='';stop();clear();rows=[];history()
    for(const id of ['edition','group','port'])el(id).value=''
    el('consent').checked=false
  }
  function refresh(){
    const p=project(),next=p?p.id+'-'+p.head:''
    if(!p)return home()
    if(next===key)return
    home();key=next
    el('version').textContent='整机 V'+p.head
    changeMode('log')
  }
  return {home,refresh}
}
