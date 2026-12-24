export function installVehicle({$,esc,send,notify,theme,tab,home,project,busy}){
 let current=null, state='unknown'
 const mm=n=>Number.isFinite(n)?String(Number(n.toFixed(3))):'待核'
 const node=$('vehicle')
 const jump=b=>parent.postMessage({type:'xg:board',id:b?.projectId,sha256:b?.sha256},location.origin)
 const titles={cad:'机械装配与 STEP 回读',build:'编译目标固件',single:'算法试跑',full:'算法 · 54 场',faults:'算法故障注入',wave:'固件波形回放',mcu:'固件试跑',mcuFull:'虚拟固件 · 54 场',mcuFaults:'固件故障注入',training:'扩展训练 · 180 场'}
 const stageName={waiting:'待运行',passed:'通过',stale:'需复核',failed:'未通过'}
 const metrics={meanWheelError:'轮速误差',worstP95Mm:'横向偏差',worstLossMs:'失线时长',saturationMs:'饱和时长'}
 const progress={key:null,text:''}
 function dashboard(p,v){
   const a=p.plan
   if(!a)return ''
   const t=v.steps.training?.training
   const c=a.stages.find(t=>t.key==='training')?.status==='passed'?t?.comparison:null
   const stages=a.stages.map(({key,status,from,reason})=>'<li data-step="'+key+'" class="'+status+'"><span>'+titles[key]+'</span><b>'+stageName[status]+(from&&from!==p.head?' · V'+from:'')+'</b>'+(reason&&status==='failed'?'<small>'+esc(reason)+'</small>':'')+'</li>').join('')
   const rules=a.rules
   return '<div class="mission"><div class="mission-top"><div><strong>'+esc(a.route)+'</strong><p>'+v.spec.speedMmS+' mm/s · 已估 '+a.estimate.low+'–'+a.estimate.high+' 元 · '+a.estimate.unquoted+' 项待询价</p></div><button id="executeMission" class="accent" '+(busy()||p.boardStale?'disabled':'')+'>'+(p.status==='stale'?'重新验证':a.softwarePassed?'查看指导书':p.status==='interrupted'?'从断点继续':p.pending?'检查当前版':'执行计划')+'</button></div>'+
    '<div class="mission-top"><b>'+(a.softwarePassed?'参考车软件验证通过':a.standard?'标准验证':'探索性试跑')+'</b><span>'+(a.standard?a.count+' / 288 场已核验':'非标准速度')+'</span></div>'+
    '<ol class="mission-list">'+stages+'</ol><span role="status" id="raceProgress">'+esc(busy()?progress.text:'')+'</span>'+
    (a.impact.length?'<p>版本变化　'+esc(a.impact.join(' · '))+'</p>':'')+
    a.issues.map(line=>'<div class="car-warn">'+esc(line)+'</div>').join('')+
    (rules&&rules.status!=='none'?'<button id="rulesReview">比赛规则 · '+rules.conflicts+' 处冲突 · '+rules.pending+' 条待核</button>':'')+
    (c?'<p>训练通过 '+t.passed+'/'+t.total+'　·　双端一致 '+t.matched+'/90　·　完赛时间中位改善 '+esc(c.medianTimeGainPct??'—')+'%</p>'+
    (c.regressions?.length?'<div class="car-warn">'+esc(c.regressions.map(k=>metrics[k]||k).join('、'))+'退步，保留原控制策略。</div>':''):'')+'</div>'
 }
 const states={unknown:'状态未知 · 保护原板',design:'尚未制作',fabricated:'已经制板'}
 const entry=()=>current?'<div class="car-bind"><b>当前 PCB · '+mm(current.width)+' × '+mm(current.height)+' mm</b><select aria-label="制板状态" id="physicalState">'+Object.entries(states).map(([k,s])=>'<option value="'+k+'" '+(k===state?'selected':'')+'>'+s+'</option>').join('')+'</select><button id="bindPCB">核对并关联</button></div>':''
 function render(){
  const p=project()
  const start=$('linkStart')
  start.hidden=!current
  start.innerHTML=current?'<button id="fromBoard" class="accent">用当前 PCB 新建整车 · '+mm(current.width)+' × '+mm(current.height)+' mm</button>':''
  if(current)$('fromBoard').onclick=async()=>{
    if(busy())return notify('请等待当前任务完成')
    const pcb=current
    const ok=await send({action:'chat',text:$('prompt').value.trim()||'基于已有板设计一辆五路光电循迹车',provider:'local',auto:false})
    if(ok&&project()&&current?.id===pcb.id){
      $('prompt').value=''
      tab('vehicle')
      await send({action:'bind',projectId:pcb.id,state})
    }
  }
  if(!p)return
  const v=p.versions[p.head-1],active=v.integration,i=p.pending?.integration||active,b=i?.board
  const fresh=!!p.pending?.integration
  const ok=i?.mapping?.ok, count=i?.mapping.channels.filter(c=>c.ok).length
  const label=!i?'光电循迹车':ok?'五路转接板':i.protected?'保留原板，先核对接线':'另建候选，复查接口'
  const stage=v.steps.training?.training
  const rows=(i?.mapping.channels||['PD0','PD1','PD2','PD3','PD6'].map((gpio,j)=>({gpio,net:'S'+(j+1),position:['最左','左','中','右','最右'][j],pin:j+3})))
  const physical=p.physical
  const missing=i?.mapping.findings||[]
  const hdr=fresh?'候选快照 · 未应用':p.boardStale?'关联板已变化':active?'已关联板卡':'参考设计'
  const lines=rows.map(c=>'<tr><td>'+esc(c.net)+' · '+esc(c.position)+'</td><td>'+esc(c.pin)+' → '+esc(c.pin)+'</td><td>'+esc(c.gpio)+'</td><td class="'+(c.ok?'car-ok':'')+'">'+(!i?'待核':c.ok?'同网':'待复核')+'</td></tr>').join('')
  node.innerHTML='<div class="car-layout"><div class="car-line"><span>整车 V'+p.head+'　/　'+hdr+'</span><span>只做软件预审</span></div>'+
   '<h1>'+label+'</h1><p>五路数字探头 · 双轮差速 · STM32F407VG 参考控制器</p>'+
   dashboard(p,v)+entry()+'<div class="car-tools"><button id="toPCB">'+(b?'查看绑定板图':'进入 PCB 工作台')+'</button><button id="carrier" '+(p.pending?'disabled':'')+'>生成五路转接板</button><button id="training">竞赛训练 180 次</button></div>'+
   (fresh?'<div class="car-warn">请在助手中审阅并确认关联。确认前试验仍针对当前版本。</div>':'')+
   (p.boardStale?'<div class="car-warn">电路版本或文件已更改。请重新核对并关联，旧证据保留。</div>':'')+
   (physical?'<p>实板记录 · '+esc(physical.sha256.slice(0,12))+(b?.sha256!==physical.sha256?'　设计与实物版本不同':'')+'</p>':'')+
   (i?'<h2>板卡　'+mm(b.width)+' × '+mm(b.height)+' mm · '+esc(b.padCount)+' 个焊盘</h2><p>'+esc(states[i.state])+' · SHA-256 '+esc(b.sha256.slice(0,12))+'</p>':'<p>外接模块优先。需要固定线序时，可在隔离目录生成一块直通载板。仅供预审。</p>')+
   '<h2>信号链　'+(i?count+' / 5':'参考线序')+'</h2><table><thead><tr><th>光电通道</th><th>J1 → J2</th><th>候选端口</th><th>网络</th></tr></thead><tbody>'+lines+'</tbody></table>'+
   missing.slice(0,5).map(f=>'<div class="car-warn">'+esc(f.target)+' · 需要 '+esc(f.required||'核对板框')+'，读到 '+esc(f.actual||'未知')+'</div>').join('')+
   (missing.length>5?'<details><summary>其余 '+(missing.length-5)+' 项</summary>'+missing.slice(5).map(f=>'<p>'+esc(f.target)+' · '+esc(f.actual||'未知')+' → '+esc(f.required||'待核')+'</p>').join('')+'</details>':'')+
   '<p>按插接面核对 1 脚 3V3、2 脚 GND。板上同网只证明端点标记一致，需另核方向、电压、主控接线和实际连通。</p>'+
   (i?'<p>'+(i.carrier?'已按 14 个通孔定位，板厚暂按 1.6 mm。':b.width>0&&b.height>0&&b.width<=66&&b.height<=14?'可放进 66 × 14 mm 参考外形。':'尺寸未知或超出 66 × 14 mm 参考外形。')+'安装、插拔、布线和载流仍需核对。</p>':'')+
   '<h2>独立检查</h2><div class="car-status">'+
   [['电路 ERC',i?.native?.erc],['原生 DRC',i?.native?.drc],['未连接',i?.native?.opens],['工程回读',i?.native?.readback],['STEP 回读',v.steps.cad?.ok],['固件编译',v.steps.build?.ok],['算法基准',v.steps.full?.ok],['虚拟固件',v.steps.mcuFull?.ok],['竞赛训练',stage?stage.passed+'/'+stage.total:undefined]].map(([label,value])=>'<div><span>'+label+'</span><b>'+esc(p.boardStale||p.status==='stale'?'需复核':value===true?'通过':value===false?'未通过':value??'未验证')+'</b></div>').join('')+'</div>'+
   '<p>仿真和参考固件仅适用于训练车。未验证真实接线、供电与实车性能。</p></div>'
  if(current){
    $('physicalState').onchange=e=>{
      state=e.target.value
      if(fresh&&current.id===b.projectId)send({action:'bind',projectId:current.id,state})
    }
    $('bindPCB').onclick=()=>send({action:'bind',projectId:current.id,state})
  }
  $('toPCB').onclick=()=>jump(b)
  if($('executeMission'))$('executeMission').onclick=()=>p.plan.softwarePassed?tab('guide'):send({action:'run',mode:'auto',rebuild:p.status==='stale'})
  if($('rulesReview'))$('rulesReview').onclick=()=>tab('telemetry')
  $('carrier').onclick=()=>send({action:'carrier'})
  $('training').onclick=()=>send({action:'run',mode:'training'})
 }
 window.addEventListener('message',async event=>{
   if(event.source!==parent||event.origin!==location.origin||event.data?.type!=='circuilab:context')return
   const {pcb,text,draft,light}=event.data
   theme(light?'light':'dark')
   if(pcb?.id!==current?.id)state='unknown'
   current=pcb
   render()
   if(text||draft){
    if(busy()){$('prompt').value=text||draft;return notify('任务进行中，已把新要求保留在输入框。')}
    if(project()&&draft&&!text){$('prompt').value=draft;$('prompt').focus();return}
    if(project())await home()
    $('prompt').value=text||draft
    if(text){$('provider').value='local';$('auto').value=/(自动验证|自动执行|执行计划|跑完验证|跑完仿真)/.test(text)&&!/(仅规划|先别|暂不|不要)/.test(text)?'yes':'no';$('composer').requestSubmit()}
    else $('prompt').focus()
   }else if(current&&project())tab('vehicle')
 })
 return {render,progress(e){
   if(e.type==='stage'){
     if(e.name)progress.key=e.name
     progress.text=e.title
   }else if(e.type==='progress')progress.text='已运行 '+e.done+' / '+e.total+'　'+(e.row?.track||'')
   else if(e.type==='check'){
     const item=project()?.plan?.stages.find(t=>t.key===e.report.name)
     if(item)Object.assign(item,{status:e.report.ok?'passed':'failed',from:e.report.rev,reason:e.report.error})
     progress.key=null;progress.text=''
     render()
   }
   if($('raceProgress'))$('raceProgress').textContent=progress.text
   for(const el of node.querySelectorAll('[data-step]'))el.classList.toggle('running',el.dataset.step===progress.key)
 }}
}
