export function installVehicle({$,esc,send,notify,theme,tab,home,project,busy}){
 let current=null, state='unknown'
 const node=$('vehicle')
 const jump=id=>parent.postMessage({type:'xg:board',id},location.origin)
 const states={unknown:'状态未知 · 保护原板',design:'尚未制作',fabricated:'已经制板'}
 const entry=()=>current?'<div class="car-bind"><b>当前 PCB · '+esc(current.width)+' × '+esc(current.height)+' mm</b><select aria-label="制板状态" id="physicalState">'+Object.entries(states).map(([k,s])=>'<option value="'+k+'" '+(k===state?'selected':'')+'>'+s+'</option>').join('')+'</select><button id="bindPCB">核对并关联</button></div>':''
 function render(){
  const p=project()
  const start=$('linkStart')
  start.hidden=!current
  start.innerHTML=current?'<button id="fromBoard" class="accent">用当前 PCB 新建整车 · '+esc(current.width)+' × '+esc(current.height)+' mm</button>':''
  if(current)$('fromBoard').onclick=async()=>{
    if(busy())return notify('请等待当前任务完成')
    await send({action:'chat',text:$('prompt').value.trim()||'基于已有板设计一辆五路光电循迹车',provider:'local',auto:false})
    if(project())tab('vehicle')
  }
  if(!p)return
  const v=p.versions[p.head-1],active=v.integration,i=p.pending?.integration||active,b=i?.board
  const fresh=!!p.pending?.integration
  const ok=i?.mapping?.ok, count=i?.mapping.channels.filter(c=>c.ok).length
  const label=!i?'模块组合':ok?'模块配载板':i.protected?'保留原板，先核对接线':'另建候选，复查接口'
  const stage=v.steps.training?.training
  const rows=(i?.mapping.channels||['PD0','PD1','PD2','PD3','PD6'].map((gpio,j)=>({gpio,net:'S'+(j+1),position:['最左','左','中','右','最右'][j],pin:j+3})))
  const physical=p.physical
  const missing=i?.mapping.findings||[]
  const hdr=fresh?'候选快照 · 未应用':p.boardStale?'关联板已变化':active?'已关联板卡':'参考设计'
  const lines=rows.map(c=>'<tr><td>'+esc(c.net)+' · '+esc(c.position)+'</td><td>'+esc(c.pin)+' → '+esc(c.pin)+'</td><td>'+esc(c.gpio)+'</td><td class="'+(c.ok?'car-ok':'')+'">'+(!i?'待核':c.ok?'同网':'待复核')+'</td></tr>').join('')
  node.innerHTML='<div class="car-layout"><div class="car-line"><span>整车 V'+p.head+'　/　'+hdr+'</span><span>只做软件预审</span></div>'+
   '<h1>'+label+'</h1><p>五路数字探头 · 双轮差速 · STM32F407VG 参考控制器</p>'+
   entry()+'<div class="car-tools"><button id="toPCB">'+(b?'查看绑定板图':'进入 PCB 工作台')+'</button><button id="carrier" '+(p.pending?'disabled':'')+'>生成五路转接板</button><button id="training">竞赛训练 180 次</button></div>'+
   (fresh?'<div class="car-warn">请在助手中审阅并确认关联。确认前试验仍针对当前版本。</div>':'')+
   (p.boardStale?'<div class="car-warn">电路版本或文件已更改。请重新核对并关联，旧证据保留。</div>':'')+
   (physical?'<p>实板记录 · '+esc(physical.sha256.slice(0,12))+(b?.sha256!==physical.sha256?'　设计与实物版本不同':'')+'</p>':'')+
   (i?'<h2>板卡　'+esc(b.width)+' × '+esc(b.height)+' mm · '+esc(b.padCount)+' 个焊盘</h2><p>'+esc(states[i.state])+' · SHA-256 '+esc(b.sha256.slice(0,12))+'</p>':'<p>外接模块优先。需要固定线序时，可在隔离目录生成一块直通载板。仅供预审。</p>')+
   '<h2>信号链　'+(i?count+' / 5':'参考线序')+'</h2><table><thead><tr><th>光电通道</th><th>J1 → J2</th><th>候选端口</th><th>网络</th></tr></thead><tbody>'+lines+'</tbody></table>'+
   missing.map(f=>'<div class="car-warn">'+esc(f.target)+' · 需要 '+esc(f.required||'核对板框')+'，读到 '+esc(f.actual||'未知')+'</div>').join('')+
   '<p>按插接面核对 1 脚 3V3、2 脚 GND。板上同网只证明端点标记一致，需另核方向、电压、主控接线和实际连通。</p>'+
   (i?'<p>'+(b.width>0&&b.height>0&&b.width<=66&&b.height<=14?'可放进 66 × 14 mm 参考外形。':'尺寸未知或超出 66 × 14 mm 参考外形。')+'安装、插拔、布线和载流仍需核对。</p>':'')+
   '<h2>独立检查</h2><div class="car-status">'+
   [['电路 ERC',i?.native?.erc],['原生 DRC',i?.native?.drc],['未连接',i?.native?.opens],['工程回读',i?.native?.readback],['STEP 回读',v.steps.cad?.ok],['固件编译',v.steps.build?.ok],['算法基准',v.steps.full?.ok],['虚拟固件',v.steps.mcuFull?.ok],['竞赛训练',stage?stage.passed+'/'+stage.total:undefined]].map(([label,value])=>'<div><span>'+label+'</span><b>'+esc(value===true?'通过':value===false?'未通过':value??'未验证')+'</b></div>').join('')+'</div>'+
   '<p id="raceProgress"></p><p>仿真和参考固件仅适用于训练车。未验证真实接线、供电与实车性能。</p></div>'
  if(current){
    $('physicalState').onchange=e=>{state=e.target.value}
    $('bindPCB').onclick=()=>send({action:'bind',projectId:current.id,state})
  }
  $('toPCB').onclick=()=>jump(b?.projectId)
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
    if(busy())return notify('整车任务进行中，请保留现有任务')
    if(project())await home()
    $('prompt').value=text||draft
    if(text){$('auto').value='no';$('composer').requestSubmit()}
    else $('prompt').focus()
   }else if(current&&project())tab('vehicle')
 })
 return {render,progress(e){if($('raceProgress'))$('raceProgress').textContent='已运行 '+e.done+' / '+e.total+'　'+(e.row?.track||'')}}
}
