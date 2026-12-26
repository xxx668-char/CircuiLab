import {rememberPreview, updateRecent, checkCounts, splitRouting} from './studio.js'
import {intent,isBoardFile,layerRequest} from './assistant-intent.js'
import {chatView} from './assistant-chat.js'
import {openBudget,preflightCard} from './hand-cost.js'
import {createDrawing} from './drawing.js'
import {bom,setupCatalog,setupSheet,planningView,showPart} from './library.js'
import {attachFiles,encodeFile} from './attachments.js'
import {icon,logo} from './art.js'
import {createCanvas,colors} from './pcb-canvas.js'
import {fillModelSelectors,setupProviders} from './providers.js'
import {setupEcosystem} from './ecosystem.js'
import {setupDelivery} from './delivery.js'
import {setupMentor} from './mentor.js'
import {setupWorkbenchV1} from './workbench-v1.js'
import {designStatus} from './design-status.js'
import {createDesignHistory} from './design-history.js'
const $=s=>document.querySelector(s),all=s=>[...document.querySelectorAll(s)]
const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]))
let board,scope,active,toastTimer,providers=[],manager,edaStatus={},singleLayer=false,wbV1,focusMemory=null
let wbModelSwitched=false
function setActive(id){
  if(active!==id){
    wbModelSwitched=false
    const field=$('#copilotComposer .effort')
    if(field&&jobs.get(id)?.reasoningEffort)field.value=jobs.get(id).reasoningEffort
  }
  active=id
}
function syncWorkbenchModelBar(){
  fillModelSelectors($('#wbProviderSelect'),$('#wbModelSelect'),manager?.listProfiles()||[])
}
async function selectProvider(id){
  wbModelSwitched=true
  await manager.activateProfile(id)
}
async function selectModel(id,modelId){
  wbModelSwitched=true
  await manager.setProfileModel(id,modelId)
}
const jobs=new Map(),cache=new Map(),feeds=new Set()
const busy=t=>['queued','running','paused','awaiting_approval'].includes(t?.status)
function toast(message){
  $('#toast').textContent=message;$('#toast').hidden=false
  clearTimeout(toastTimer);toastTimer=setTimeout(()=>$('#toast').hidden=true,4200)
}
async function api(url,body,method='POST',signal){
  const r=await fetch('/api/'+url,body?{signal,method,headers:{'Content-Type':'application/json'},body:JSON.stringify(body)}:{signal})
  const data=await r.json()
  if(!r.ok)throw Object.assign(Error(data.error||data.reason||'请求失败'),{status:r.status,data})
  return data
}
const safe=fn=>async(...args)=>{try{await fn(...args)}catch(e){toast(e.message)}}
async function showLessons(){
  const list=await api('lessons')
  const box=$('#lessons div')
  box.textContent='只为相同设计调整候选顺序，有效期 30 天。每次仍重新布线和核验。'
  if(!list.length)box.append(' 当前没有可用的对照记录。')
  for(const lesson of list){
    const {key,proof,time,state,measured,alternative,trials}=lesson
    const row=document.createElement('p')
    const passed=trials.filter(s=>s==='PASSED').length
    const measure=a=>a[0].toFixed(1)+' mm / '+a[1]+' 过孔 / '+a[2]+' 交叉'
    row.textContent=[lesson.strategy,({verified:'可复验',revoked:'已停用',suspended:'已暂停',expired:'已过期'})[state],
      new Date(time).toLocaleDateString(),lesson.version,proof.slice(0,12),
      '通过 '+passed+'/'+trials.length,'优选 '+measure(measured),'对照 '+measure(alternative),...trials.filter(s=>s!=='PASSED')].join(' · ')
    if(state!=='revoked'){
      const button=document.createElement('button')
      button.textContent='停用此经验'
      button.onclick=safe(async()=>{await api('lessons/revoke',{key,time,proof});await showLessons()})
      row.append(button)
    }
    box.append(row)
  }
}
$('#lessons').ontoggle=safe(async()=>{if($('#lessons').open)await showLessons()})
const tabs={launchpad:'启动台',workbench:'工作台',robot:'光电智能车',catalog:'器件库',tasks:'任务舱',settings:'设置'}
$('#rail').innerHTML=logo+Object.entries(tabs).map(([k,v])=>'<button data-nav="'+k+'" title="'+v+'" aria-label="'+v+'">'+icon(k)+(k==='tasks'?'<span id="badge" hidden></span>':'')+'</button>').join('')+'<button id="themeToggle" data-theme-button></button><span id="edaStatusDot"></span>'
all('[data-icon]').forEach(el=>el.innerHTML=icon(el.dataset.icon))
if(window.circuilab){document.documentElement.dataset.desktop='true';$('#titlebar').hidden=false}

let returnView='launchpad'
const robotFrame=$('#robotFrame')
let robotReady=false, robotInput
function sendVehicle(){
  if(!robotReady)return
  robotFrame.contentWindow.postMessage({type:'circuilab:context',light:document.documentElement.dataset.theme==='light',
    pcb:board?.projectId&&board.id!=='large-150'?{id:board.projectId,width:board.width,height:board.height}:null,...robotInput},location.origin)
  robotInput=null
}
function openVehicle(input){
  robotInput=input
  navigate('robot')
}
$('#carStart').onclick=()=>openVehicle({draft:$('#launchInput')?.value?.trim()})
window.addEventListener('message',e=>{
  if(e.origin!==location.origin||e.source!==robotFrame.contentWindow)return
  if(e.data?.type==='xg:ready'){robotReady=true;sendVehicle()}
  if(e.data?.type==='xg:board'){
    if(!e.data.id)navigate('workbench')
    else if(typeof e.data.id==='string')safe(async()=>{await openBoard({projectId:e.data.id,vehicleSnapshot:e.data.sha256});navigate('workbench')})()
  }
})
function navigate(view){
  if(view==='catalog')returnView=$('[data-view=workbench]').hidden?'launchpad':'workbench'
  all('section[data-view]').forEach(el=>el.hidden=el.dataset.view!==view)
  all('#rail [data-nav]').forEach(el=>el.classList.toggle('active',el.dataset.nav===view))
  if(view==='launchpad'){safe(recent)();assistant.refresh()}
  if(view==='workbench'){
    renderer.invalidate();viewer3d?.resize()
    if(!board&&!active){drawer('aiBtn',true);designMode()}
  }
  if(view==='robot'){
    if(!robotFrame.getAttribute('src'))robotFrame.src='/robot/'
    else sendVehicle()
  }
  if(view==='settings')manager?.showProviders()
}
function theme(light){
  localStorage.theme=document.documentElement.dataset.theme=light?'light':'dark'
  window.circuilab?.setTheme(localStorage.theme)
  for(const el of all('[data-theme-button]')){
    el.title=light?'切换至深岩灰':'切换至精密钛白'
    el.innerHTML=icon(light?'moon':'sun')+(el.id==='themeName'?(light?'精密钛白':'深岩灰'):'')
  }
  renderer.invalidate()
}
function syncResizers(){
  const rr=$('#reviewResizer'),cr=$('#copilotResizer')
  if(rr)rr.hidden=!board||$('#reviewRail').hidden||wbV1?.getStage()!=='review'
  if(cr)cr.hidden=!board||$('#copilotDrawer').hidden||wbV1?.getStage()!=='review'
}
function syncFocusState(){
  const btn=$('#focusCanvasBtn')
  const reviewShown=!$('#reviewRail').hidden
  const copilotShown=!$('#copilotDrawer').hidden
  const inReview=(wbV1?.getStage()||'review')==='review'&&Boolean(board)
  const focused=inReview&&!reviewShown&&!copilotShown
  if(btn){
    btn.classList.toggle('active',focused)
    btn.setAttribute('aria-pressed',String(focused))
    const label=btn.querySelector('span')
    if(label)label.textContent=focused?'退出专注':'专注画布'
  }
}
function toggleFocusMode(){
  if(!board)return
  const reviewShown=!$('#reviewRail').hidden
  const copilotShown=!$('#copilotDrawer').hidden
  if(!reviewShown&&!copilotShown&&wbV1?.getStage()==='review'){
    const mem=focusMemory||{left:Boolean(board?.projectId&&board?.id!=='large-150'),right:true}
    focusMemory=null
    wbV1?.toggleReviewRail(mem.left)
    drawer('aiBtn',mem.right)
  }else{
    focusMemory={left:reviewShown,right:copilotShown}
    wbV1?.toggleReviewRail(false)
    drawer('aiBtn',false)
  }
  syncResizers()
  syncFocusState()
}
function applyPanelWidths(){
  const rw=Number(localStorage.reviewRailW)
  const cw=Number(localStorage.copilotW)
  if(Number.isFinite(rw)&&rw>=220&&rw<=380)$('#reviewRail').style.setProperty('--review-w',rw+'px')
  if(Number.isFinite(cw)&&cw>=300&&cw<=520)$('#copilotDrawer').style.setProperty('--copilot-w',cw+'px')
}
applyPanelWidths()
for(const handle of all('.v1-resizer')){
  const side=handle.dataset.resize
  const target=$(side==='left'?'#reviewRail':'#copilotDrawer')
  const prop=side==='left'?'--review-w':'--copilot-w'
  const storeKey=side==='left'?'reviewRailW':'copilotW'
  const [minW,maxW,defW]=side==='left'?[220,380,264]:[300,520,364]
  handle.addEventListener('dblclick',()=>{
    target.style.removeProperty(prop)
    localStorage.removeItem(storeKey)
    renderer.invalidate();viewer3d?.resize()
  })
  handle.addEventListener('pointerdown',e=>{
    if(e.button!==0)return
    e.preventDefault()
    const startX=e.clientX
    const startW=target.getBoundingClientRect().width||defW
    handle.setPointerCapture(e.pointerId)
    document.body.classList.add('is-resizing')
    handle.classList.add('is-dragging')
    const onMove=ev=>{
      const dx=side==='left'?ev.clientX-startX:startX-ev.clientX
      const next=Math.round(Math.min(maxW,Math.max(minW,startW+dx)))
      target.style.setProperty(prop,next+'px')
      localStorage[storeKey]=String(next)
      renderer.invalidate();viewer3d?.resize()
    }
    const onUp=ev=>{
      handle.releasePointerCapture?.(ev.pointerId)
      document.body.classList.remove('is-resizing')
      handle.classList.remove('is-dragging')
      handle.removeEventListener('pointermove',onMove)
      handle.removeEventListener('pointerup',onUp)
      handle.removeEventListener('pointercancel',onUp)
      renderer.invalidate();viewer3d?.resize()
    }
    handle.addEventListener('pointermove',onMove)
    handle.addEventListener('pointerup',onUp)
    handle.addEventListener('pointercancel',onUp)
  })
}
function drawer(name,open){
  const el=$(name==='aiBtn'?'#copilotDrawer':'#layerDrawer')
  el.hidden=open===undefined?!el.hidden:!open
  $('#'+name).classList.toggle('active',!el.hidden)
  if(name==='aiBtn'){
    syncResizers()
    syncFocusState()
    requestAnimationFrame(()=>{renderer.invalidate();viewer3d?.resize()})
  }
}
function ensureCopilotInputReady(){
  drawer('aiBtn',true)
  setCopilotBottomCollapsed(false)
}
let setCopilotBottomCollapsed=()=>{}
function initCopilotVerticalLayout(){
  const host=$('#copilotDrawer'),bottom=$('#copilotBottom'),bottomHandle=$('#copilotBottomResizer')
  const localEdit=$('#localEditPanels'),localHandle=$('#localEditResizer')
  const toggleBtn=$('#copilotStreamToggle'),restoreBtn=$('#copilotBottomRestore')
  const growBtn=$('#copilotBottomGrow'),shrinkBtn=$('#copilotBottomShrink')
  if(!host||!bottom||!bottomHandle)return
  const bottomBounds=()=>{
    const h=host.clientHeight||window.innerHeight||820
    return [88,Math.max(180,Math.floor(h*0.72))]
  }
  const localBounds=()=>{
    const h=host.clientHeight||window.innerHeight||820
    return [64,Math.max(140,Math.floor(h*0.62))]
  }
  const setBottomCollapsed=collapsed=>{
    const flag=Boolean(collapsed)
    host.dataset.bottomCollapsed=flag?'true':'false'
    localStorage.copilotBottomCollapsed=flag?'true':'false'
    if(restoreBtn)restoreBtn.hidden=!flag
    if(toggleBtn){
      toggleBtn.textContent=flag?'恢复输入':'放大过程'
      toggleBtn.setAttribute('aria-pressed',String(flag))
    }
  }
  setCopilotBottomCollapsed=setBottomCollapsed
  const setBottomHeight=px=>{
    if(px===null){
      host.style.removeProperty('--copilot-bottom-h')
      localStorage.removeItem('copilotBottomH')
      return
    }
    const [minH,maxH]=bottomBounds()
    const next=Math.round(Math.min(maxH,Math.max(minH,px)))
    setBottomCollapsed(false)
    host.style.setProperty('--copilot-bottom-h',next+'px')
    localStorage.copilotBottomH=String(next)
  }
  const setLocalHeight=px=>{
    if(px===null){
      host.style.removeProperty('--local-edit-h')
      localStorage.removeItem('localEditH')
      return
    }
    const [minH,maxH]=localBounds()
    const next=Math.round(Math.min(maxH,Math.max(minH,px)))
    host.style.setProperty('--local-edit-h',next+'px')
    localStorage.localEditH=String(next)
  }
  const savedBottom=Number(localStorage.copilotBottomH)
  if(Number.isFinite(savedBottom)&&savedBottom>=88)setBottomHeight(savedBottom)
  setBottomCollapsed(localStorage.copilotBottomCollapsed==='true')
  const savedLocal=Number(localStorage.localEditH)
  if(Number.isFinite(savedLocal)&&savedLocal>=64)setLocalHeight(savedLocal)

  if(toggleBtn)toggleBtn.onclick=()=>setBottomCollapsed(host.dataset.bottomCollapsed!=='true')
  if(restoreBtn)restoreBtn.onclick=()=>setBottomCollapsed(false)
  if(growBtn)growBtn.onclick=()=>{
    if(host.dataset.bottomCollapsed==='true')return setBottomCollapsed(false)
    setBottomHeight((bottom.getBoundingClientRect().height||220)+90)
  }
  if(shrinkBtn)shrinkBtn.onclick=()=>{
    if(host.dataset.bottomCollapsed==='true')return
    const cur=bottom.getBoundingClientRect().height||220
    if(cur<=140)setBottomCollapsed(true)
    else setBottomHeight(Math.max(88,cur-90))
  }

  bottomHandle.addEventListener('dblclick',e=>{
    if(e.target.closest('button'))return
    setBottomCollapsed(false)
    setBottomHeight(null)
  })
  bottomHandle.addEventListener('pointerdown',e=>{
    if(e.button!==0||e.target.closest('button'))return
    e.preventDefault()
    const startY=e.clientY
    const startH=host.dataset.bottomCollapsed==='true'?32:bottom.getBoundingClientRect().height
    bottomHandle.setPointerCapture(e.pointerId)
    document.body.classList.add('is-vresizing')
    bottomHandle.classList.add('is-dragging')
    const onMove=ev=>{
      const raw=startH+(startY-ev.clientY)
      if(raw<64)setBottomCollapsed(true)
      else setBottomHeight(raw)
    }
    const onUp=ev=>{
      bottomHandle.releasePointerCapture?.(ev.pointerId)
      document.body.classList.remove('is-vresizing')
      bottomHandle.classList.remove('is-dragging')
      bottomHandle.removeEventListener('pointermove',onMove)
      bottomHandle.removeEventListener('pointerup',onUp)
      bottomHandle.removeEventListener('pointercancel',onUp)
    }
    bottomHandle.addEventListener('pointermove',onMove)
    bottomHandle.addEventListener('pointerup',onUp)
    bottomHandle.addEventListener('pointercancel',onUp)
  })

  if(localHandle&&localEdit){
    localHandle.addEventListener('dblclick',()=>setLocalHeight(null))
    localHandle.addEventListener('pointerdown',e=>{
      if(e.button!==0)return
      e.preventDefault()
      const startY=e.clientY
      const startH=localEdit.getBoundingClientRect().height
      localHandle.setPointerCapture(e.pointerId)
      document.body.classList.add('is-vresizing')
      localHandle.classList.add('is-dragging')
      const onMove=ev=>setLocalHeight(startH+(ev.clientY-startY))
      const onUp=ev=>{
        localHandle.releasePointerCapture?.(ev.pointerId)
        document.body.classList.remove('is-vresizing')
        localHandle.classList.remove('is-dragging')
        localHandle.removeEventListener('pointermove',onMove)
        localHandle.removeEventListener('pointerup',onUp)
        localHandle.removeEventListener('pointercancel',onUp)
      }
      localHandle.addEventListener('pointermove',onMove)
      localHandle.addEventListener('pointerup',onUp)
      localHandle.addEventListener('pointercancel',onUp)
    })
  }
  window.addEventListener('resize',()=>{
    const cur=Number(localStorage.copilotBottomH)
    if(Number.isFinite(cur)&&cur>=88&&!host.hidden){
      const [,maxH]=bottomBounds()
      if(cur>maxH)setBottomHeight(maxH)
    }
  })
}
initCopilotVerticalLayout()
$('#aiBtn').onclick=()=>drawer('aiBtn')
$('#layerBtn').onclick=()=>drawer('layerBtn')
$('#focusCanvasBtn').onclick=toggleFocusMode
$('#tools').innerHTML=Object.entries({V:'选择',D:'拖拽',B:'框选区域',W:'布线',G:'移线',M:'测距',S:'单层聚焦',K:'适应画幅'}).map(([key,label])=>{
  const shortcut=key==='S'?'⇧S':key==='K'?'K/F':key
  const title=key==='D'?'拖拽器件 (D) · 按住 Alt 精调至 0.05 mm':label+' ('+shortcut+')'
  return '<button data-tool="'+key+'" aria-label="'+label+'" title="'+title+'">'+icon(key==='S'?'layers':key)+'<span>'+label+'</span><kbd>'+shortcut+'</kbd></button>'
}).join('')
const renderer=createCanvas($('#pcbCanvas'),$('#minimapCanvas'),{
  toast,onMoveComponent:safe(moveComponent),
  onClearDiff:clearDiff,
  onScope(value){
    scope=value
    const word=scope?.refs?.[0]||scope?.nets?.[0]
    if(document.activeElement!==$('#spotlightInput'))$('#spotlightInput').value=scope?.bboxMm?'':word||''
    all('.scope').forEach(el=>{
      el.hidden=!scope
      el.textContent='作用域：'+(scope?.bboxMm?'框选区 '+scope.components.length+' 器件 · '+scope.nets.length+' 网络':word)+'　×'
    })
    if(scope?.bboxMm)drawer('aiBtn',true)
    wbV1?.refresh()
  },
  onMode(k){all('[data-tool]:not([data-tool="S"])').forEach(el=>el.classList.toggle('active',el.dataset.tool===k))},
  onHud({level,s,gridMm,cursor,telemetry,active,single}){
    $('#position').textContent='X '+cursor[0].toFixed(3)+'   Y '+cursor[1].toFixed(3)+' mm'
    if(!level)return
    singleLayer=Boolean(single)
    $('#gridStep').textContent='网格 '+Number(gridMm.toPrecision(4))+' mm'
    $('#scale').textContent=s.toFixed(2)+' px/mm'
    $('#activeLayer').textContent=active
    $('#activeLayer').style.setProperty('--layer-swatch',colors[active]||colors.INNER_1)
    $('#lod').textContent='LOD: '+({overview:'概览',mid:'常规',detail:'精细'})[level]
    $('#telemetry').hidden=!telemetry;$('#telemetry').textContent=telemetry
    all('#single,[data-tool="S"]').forEach(el=>el.classList.toggle('active',single))
    all('[data-layer]').forEach(el=>el.classList.toggle('active',el.dataset.layer===active))
  },
  onInspect(o,component){
    selectedRef=component?.ref
    viewer3d?.setSelected(selectedRef)
    updateRevisionControls()
    const summaryEl=$('#selectionSummary')
    if(summaryEl){
      const text=component?component.ref+(component.value?' · '+component.value:''):o?.net?'网络 '+o.net:''
      summaryEl.hidden=!text||view!=='pcb'
      summaryEl.textContent=text
    }
    const labels={ref:'位号',value:'器件',num:'焊盘',layer:'所在层',net:'网络',trackCount:'走线段数',x:'X',y:'Y',x1:'起点 X',y1:'起点 Y',x2:'终点 X',y2:'终点 Y',width:'线宽',w:'宽度',h:'高度',gap:'最小间距',drill:'孔径'}
    $('#inspect').innerHTML=o?Object.entries(labels).filter(([k])=>o[k]!=null).map(([k,v])=>'<div>'+v+'　'+esc(typeof o[k]==='number'&&k!=='trackCount'?o[k].toFixed(4)+' mm':o[k])+'</div>').join('')+(component?'<div>角度　'+Number(component.angle||0)+'°</div>':''):'选择器件、走线或网络查看属性'
    wbV1?.refresh()
  }
})
const stage=$('#stage3d'),host3d=$('#viewer3dHost'),report=$('#enclosureReport'),sceneStatus=$('#sceneStatus')
const offsets=all('#shellOffsets input'),maskSelect=$('#solderMaskSelect')
let viewer3d,sceneRequest=0,savedShell,view='pcb',stackup='',cloudHeights=0
const loadSheet=setupSheet({safe,assist:(word,ids)=>{
  renderer.spotlight(word)
  ensureCopilotInputReady()
  const input=$('#copilotComposer textarea')
  input.value='审阅 '+word+' 的连接（'+ids.join('、')+'），请提出修改方案。'+input.value
  input.focus()
},probe:ref=>{switchView('pcb');renderer.spotlight(ref)}})
function cameraPreset(mode){
  for(const button of all('[data-camera]')){
    button.classList.toggle('active',button.dataset.camera===mode)
    button.setAttribute('aria-pressed',button.dataset.camera===mode)
  }
  if(mode)viewer3d?.setView(mode)
}
for(const button of all('[data-camera]'))button.onclick=()=>cameraPreset(button.dataset.camera)
host3d.addEventListener('orbit',()=>cameraPreset(null))
maskSelect.onchange=()=>viewer3d?.setSolderMask(maskSelect.value)
function clip(){
  const range=$('#clipZRange')
  range.disabled=!$('#clipZEnabled').checked
  $('#clipZValue').value=range.valueAsNumber.toFixed(1)+' mm'
  viewer3d?.setClipZ(range.disabled?null:range.valueAsNumber)
}
$('#clipZEnabled').onchange=$('#clipZRange').oninput=clip

function showFit({shell,fit}){
  const {summary:s,collisions,passed}=fit
  report.innerHTML='<h3>装配预检 <span class="dfm-badge '+(passed?'pass':'fail')+'">'+(passed?'PASS':'存在干涉')+'</span></h3>'+
    '<p>'+esc(shell.name)+' · '+(shell.format==='step'?'STEP 内腔包围盒':'STL · '+shell.triangleCount+' 面')+'</p>'+
    '<div class="fit-metrics"><div>板边最小余量<b>'+fit.minEdgeMarginMm.toFixed(2)+' mm</b></div>'+
    '<div>干涉器件<b>'+s.collisionCount+' 个</b></div></div>'+
    (s.edgeCount?'<p>板边越界 '+s.edgeCount+' 处</p>':'')+
    (s.boardExcessMm?'<p>基板超出 '+s.boardExcessMm+' mm</p>':'')+
    (s.misalignedHoleCount?'<p>安装孔错位 '+s.misalignedHoleCount+' 处</p>':'')+
    '<div class="fit-list">'+collisions.map(c=>'<button data-hit="'+esc(c.ref)+'"><b>'+esc(c.ref)+'</b>'+
      (c.layer==='TOP'?'顶盖':'底盖')+'<code>+'+c.excessMm+' mm</code></button>').join('')+'</div>'+
    '<p>'+(cloudHeights?'已匹配云端高度 '+cloudHeights+' 个，其余按封装估算。':'器件高度为估算值，请复核实际封装与公差。')+'</p>'+
    '<button id="fitToCopilot">'+icon('ai')+(passed?'将装配结果发给 AI 副驾':'将装壳冲突发给 AI 副驾')+'</button>'
  report.hidden=false
  for(const button of report.querySelectorAll('[data-hit]'))button.onclick=()=>renderer.spotlight(button.dataset.hit)
  $('#fitToCopilot').onclick=()=>{
    if(active&&(busy(jobs.get(active))||jobs.get(active)?.projectId!==board.projectId)){setActive(null);renderTasks()}
    ensureCopilotInputReady()
    const input=$('#copilotInput')
    input.value=fit.aiPromptDraft
    input.focus()
  }
}

function shellBusy(busy){
  $('#importShell').disabled=busy||!getProjectId()
  $('#recheckShell').disabled=busy
  for(const input of offsets)input.disabled=busy
}
async function checkShell(file){
  if(!getProjectId()||!viewer3d)return
  if(file?.size>20*1024*1024)throw Error('外壳文件不能超过 20 MiB')
  const request=sceneRequest,route=projectRoute()+'enclosure-fit'
  const params=Object.fromEntries(offsets.map(el=>[el.id,file?0:el.valueAsNumber]))
  if(!Object.values(params).every(Number.isFinite))throw Error('请填写有效的偏移量')
  shellBusy(true)
  sceneStatus.textContent='正在检查装配净空…'
  try{
    const body=file?await encodeFile(file):{reuseSaved:true,name:savedShell}
    if(request!==sceneRequest)return
    const result=await api(route,{...body,...params})
    if(request!==sceneRequest)return
    savedShell=result.shell.name
    for(const input of offsets)input.value=params[input.id]
    $('#shellOffsets').hidden=false
    viewer3d.setEnclosure({...result,...params})
    showFit(result)
    wbV1?.setEnclosureFit(result)
  }finally{
    if(request===sceneRequest){shellBusy(false);sceneStatus.textContent=stackup}
  }
}
$('#importShell').onclick=()=>$('#enclosureImport').click()
$('#enclosureImport').onchange=safe(async e=>{
  const file=e.target.files[0]
  e.target.value=''
  if(file)await checkShell(file)
})
$('#recheckShell').onclick=safe(()=>checkShell())

const previewStates=new Map()
async function load3D(request){
  const key=revisionKey(board.projectId,board.revision)
  const updatePreview=status=>{
    previewStates.set(key,{request,status})
    renderTasks()
  }
  updatePreview('loading')
  sceneStatus.textContent='正在加载三维板图…'
  host3d.style.visibility='hidden'
  shellBusy(true)
  try{
    const [{createViewer3D},scene]=await Promise.all([import('./viewer-3d.js'),
      api('boards/scene3d',{projectId:board.projectId,boardId:board.id})])
    if(request!==sceneRequest)return
    viewer3d??=createViewer3D(host3d,{toast,onSelectRef:ref=>renderer.spotlight(ref)})
    viewer3d.setScene(scene)
    viewer3d.setSolderMask(maskSelect.value)
    viewer3d.setSelected(selectedRef)
    clip()
    cameraPreset('iso')
    viewer3d.resize()
    host3d.style.visibility=''
    updatePreview('shown')
    stackup=scene.layerCount>=4?'4 层内电栈':''
    sceneStatus.textContent=stackup
    cloudHeights=scene.components.filter(c=>c.heightSource==='cloud').length
    shellBusy(false)
    if(savedShell)await checkShell()
  }catch(error){
    if(request===sceneRequest){
      if(host3d.style.visibility==='hidden')updatePreview('failed')
      sceneStatus.textContent=error.message
    }
  }finally{
    const current=previewStates.get(key)
    if(request!==sceneRequest&&current?.request===request&&current.status==='loading'){
      previewStates.delete(key)
      renderTasks()
    }
  }
}
function switchView(mode){
  const request=++sceneRequest
  view=mode
  const flat=mode==='pcb'
  $('#viewTabs').hidden=false
  $('#schTab').hidden=!board.schematicUrl
  for(const tab of all('#viewTabs button'))tab.classList.toggle('active',tab.id===mode+'Tab')
  $('#pcbCanvas').hidden=$('.minimap').hidden=!flat
  stage.hidden=mode!=='view3d'
  report.hidden=$('#shellOffsets').hidden=true
  for(const el of all('#tools,#rotateBtn,#layerBtn,#diffBtn,footer span:not(#viewHint)'))el.hidden=!flat
  $('#canvasDock').hidden=!flat
  if(!flat)$('#selectionSummary').hidden=true
  $('#viewHint').hidden=flat
  $('#viewHint').textContent=mode==='view3d'?'左键旋转 · 右键平移 · 滚轮缩放 · 点击器件选中位号':'拖动平移 · 滚轮缩放 · 点击位号定位 PCB'
  loadSheet(mode==='sch'?board.schematicUrl:null,$('#spotlightInput').value)
  if(!flat){drawer('layerBtn',false);clearDiff()}
  if(!stage.hidden)load3D(request)
  if(flat)renderer.invalidate()
  wbV1?.refresh()
  syncResizers()
  syncFocusState()
}
for(const tab of all('#viewTabs button'))tab.onclick=()=>switchView(tab.id.slice(0,-3))
window.addEventListener('pagehide',e=>{if(!e.persisted)viewer3d?.dispose()})
setupCatalog({api,safe,back:text=>{
  navigate(returnView)
  if(returnView==='workbench')drawer('aiBtn',true)
  const el=$(returnView==='workbench'?'#copilotInput':'#launchInput')
  if(text)el.value+=(el.value?'\n':'')+text
  el.focus()
}})
$('#single').onclick=renderer.toggle
$('#spotlightInput').oninput=e=>board&&(view==='sch'?loadSheet.select(e.target.value.trim()):renderer.spotlight(e.target.value))
const metrics=b=>Number(Number(b.width).toFixed(3))+' × '+Number(Number(b.height).toFixed(3))+' mm · '+(b.layers.length??b.layers)+'L · '+(b.components.length??b.components)+' 器件 · '+(b.nets.length??b.nets)+' 网络'
async function recent(){
  const list=await api('boards/recent')
  $('#recent').innerHTML=list.length?list.map(b=>
    '<div class="board-project"><button class="recent" data-recent="'+esc(b.id)+'">'+
    '<canvas class="board-thumb" aria-hidden="true" width="144" height="88" hidden></canvas><span class="thumb-missing">'+icon('chip')+'</span>'+
    '<span class="project-copy"><b>'+esc(b.name)+'</b><small>'+metrics(b)+'</small></span>'+
    '<time title="最后修改"></time><span class="project-state"></span></button>'+
    (b.workspaceDir?'<button class="project-folder" data-folder="'+esc(b.workspaceDir)+'" aria-label="打开工程目录" title="打开工程目录">'+icon('folder')+'</button>':'')+
    '</div>').join(''):'<div class="empty recent-empty"><div><strong>暂无本地工程记录</strong><small>打开或新建的 PCB 工程会自动保存在这里</small></div><button type="button" class="subtle" data-open>选择工程</button></div>'
  updateRecent($('.home-center'),recentTasks(),status)
}
const revSelect=$('#revSelect'),diffBadge=$('#diffBadge')
const localEditCard=$('#localEditCard'),localEditForm=$('#localEditForm'),localEditStatus=$('#localEditStatus')
const localEditReport=$('#localEditReport')
const revisionVerification=new Map()
let localEdit,shownReport
let historyCursor=null,historyIds=[],historyProject,historyHead
let revisions=[],selectedRef,saving=false,diffRequest=0,opening=0
const getProjectId=()=>board?.id!=='large-150'&&board?.projectId
const projectRoute=()=> 'projects/'+getProjectId()+'/'
function updateRevisionControls(){
  const selected=revisions[revSelect.selectedIndex],latest=revisions.at(-1)
  $('#rotateBtn').disabled=saving||!getProjectId()||!selectedRef
  $('#localEditBtn').disabled=saving||!getProjectId()||!board?.components.length
  $('#deliveryBtn').disabled=saving
  $('#mentorBtn').disabled=saving||!getProjectId()
  revSelect.disabled=saving||!latest
  $('#diffBtn').disabled=saving||revSelect.selectedIndex<1
  $('#rollbackBtn').disabled=saving||!selected||selected===latest
  $('#revisionInfo').textContent=selected?'当前 '+latest.id+' · '+(selected===latest?'':'所选 '+selected.id+' · ')+selected.summary:''
}
function clearDiff(){
  diffRequest++
  renderer.setDiff(null)
  diffBadge.hidden=true
  $('#diffBtn').setAttribute('aria-pressed','false')
}
function showRevisions(list){
  revisions=list
  revSelect.dataset.project=getProjectId()||''
  revSelect.replaceChildren(...list.map(r=>new Option(r.id+(r.revision===0?' 原图':''),r.id)))
  revSelect.selectedIndex=list.length-1
  $('#revBar').hidden=!getProjectId()
  clearDiff()
  updateRevisionControls()
  wbV1?.refresh()
}
revSelect.onchange=()=>{clearDiff();updateRevisionControls();wbV1?.refresh()}
$('#rotateBtn').onclick=renderer.rotateSelected
diffBadge.onclick=clearDiff
$('#diffBtn').onclick=safe(async()=>{
  if(!diffBadge.hidden)return clearDiff()
  const request=++diffRequest
  const from=revisions[0].id,to=revSelect.value
  const data=await api(projectRoute()+'diff?'+new URLSearchParams({from,to}))
  if(request!==diffRequest)return
  const d=data.summary
  renderer.setDiff(data)
  $('#diffBtn').setAttribute('aria-pressed','true')
  diffBadge.hidden=false
  diffBadge.title=from+' → '+to
  diffBadge.innerHTML='<span class="added">新增 '+(d.addedComponents+d.addedTracks+d.addedVias)+'</span> · '+
    '<span class="removed">删除 '+(d.removedComponents+d.removedTracks+d.removedVias)+'</span> · '+
    '<span class="moved">移动 '+d.movedCount+'</span> · <span class="changed">改线 '+d.changedTracks+'</span> · 撤回对比 ×'
})
async function saveRevision(action){
  if(!getProjectId()||saving)return
  saving=true;updateRevisionControls()
  const original=board
  try{await action(original)}
  finally{saving=false;updateRevisionControls()}
}
function clearLocalEdit(){
  localEdit=null
  localEditCard.hidden=true
  $('#localEditBtn').setAttribute('aria-expanded','false')
  localEditForm.reset()
  clearPreviewResult()
}
function clearPreviewResult(){
  if(localEdit)localEdit.preview=null
  const preview=$('#localEditPreview')
  preview.hidden=true
  preview.replaceChildren()
  $('#confirmLocalEdit').disabled=true
  localEditStatus.replaceChildren()
}
function openLocalEdit(){
  if(saving||!getProjectId()||!board.components.length)return
  clearLocalEdit()
  const refs=board.components.map(c=>c.ref)
  $('#localEditRefs').replaceChildren(...refs.map(ref=>new Option(ref)))
  const ref=[selectedRef,'C4','R1'].find(value=>refs.includes(value))||refs[0]
  localEdit={projectId:board.projectId,revision:board.revision,preview:null}
  for(const [name,value] of Object.entries({ref,dxMm:0.5,dyMm:0,rotateDeg:0}))localEditForm.elements[name].value=value
  localEditCard.hidden=false
  $('#localEditBtn').setAttribute('aria-expanded','true')
  drawer('aiBtn',true)
  localEditBusy(false)
  return localEdit
}
function detailRows(rows){
  return '<dl>'+rows.map(([label,value])=>'<dt>'+esc(label)+'</dt><dd>'+esc(value??'—')+'</dd>').join('')+'</dl>'
}
function renderLocalPreview(data){
  const preview=$('#localEditPreview')
  const changes=data.movedComponents.map(m=>m.ref+' · ΔX '+m.dxMm+' mm · ΔY '+m.dyMm+' mm · '+m.dAngle+'°')
  const improvement=data.expectedImprovement,boundaries=data.lockedBoundaries
  preview.innerHTML='<div class="acc-grid"><span class="acc-pill is-'+(data.invariants.ok?'passed':'failed')+'">锁定条件：'+
    (data.invariants.ok?'通过':'未通过')+'</span><code>SHA-256 '+esc(data.sourceSha256.slice(0,12))+'</code></div>'+
    detailRows([['移动器件',changes.join('；')||'无位移'],['受影响网络',data.affectedNets.join('、')||'无'],
      ['电源铜路',improvement.powerLengthBeforeMm+' → '+improvement.powerLengthAfterMm+' mm'],
      ['过孔数',improvement.viaCountBefore+' → '+improvement.viaCountAfter]])+
    '<details open><summary>锁定边界</summary>'+detailRows([['板框',boundaries.outline],['层数',boundaries.layers.length+' 层 · '+boundaries.layers.join('、')],
      ['完整网表',boundaries.fullNetlist],['外部触点',boundaries.externalContacts],['范围外器件与铜箔',boundaries.outOfScope],
      ['设计规则',boundaries.rules]])+'</details>'
  preview.hidden=false
}
function localEditBusy(busy,confirming=false){
  for(const name of ['ref','dxMm','dyMm','rotateDeg'])localEditForm.elements[name].disabled=busy
  $('#previewLocalEdit').disabled=busy
  $('#confirmLocalEdit').disabled=busy||!localEdit?.preview?.invariants.ok
  $('#cancelLocalEdit').disabled=confirming
}
async function requestLocalPreview(){
  const session=localEdit
  if(!session||saving||$('#previewLocalEdit').disabled||!localEditForm.reportValidity())return
  clearPreviewResult()
  const fields=localEditForm.elements
  const plan=[{op:'move_component',ref:fields.ref.value.trim(),dxMm:fields.dxMm.valueAsNumber,
    dyMm:fields.dyMm.valueAsNumber,rotateDeg:fields.rotateDeg.valueAsNumber,follow:true}]
  localEditBusy(true)
  localEditStatus.textContent='正在计算差异…'
  try{
    const preview=await api('projects/'+session.projectId+'/local-edit/preview',{plan})
    if(localEdit!==session)return
    session.preview=preview
    renderLocalPreview(preview)
    localEditStatus.textContent=''
  }catch(e){
    if(localEdit===session)localEditStatus.textContent=e.message
  }finally{if(localEdit===session)localEditBusy(false)}
}
$('#localEditBtn').onclick=()=>{if(openLocalEdit())localEditForm.elements.ref.focus()}
$('#cancelLocalEdit').onclick=clearLocalEdit
localEditForm.oninput=clearPreviewResult
localEditForm.onsubmit=e=>{e.preventDefault();requestLocalPreview()}
$('#confirmLocalEdit').onclick=safe(()=>saveRevision(async original=>{
  const session=localEdit
  if(!session?.preview?.invariants.ok)return
  const {approvalToken}=session.preview
  localEditBusy(true,true)
  localEditStatus.textContent='正在验收候选修订…'
  try{
    const result=await api(projectRoute()+'local-edit/confirm',{approvalToken})
    if(board!==original)return
    const ref=localEditForm.elements.ref.value.trim()
    clearLocalEdit()
    await openBoard({projectId:original.projectId},{loaded:result.board,ref})
    if(board?.projectId!==original.projectId||board.revision!==result.revision)return
    drawer('aiBtn',true)
    updateVerification(result.verification,original.projectId,result.revision)
    toast('原生检查：通过 · 制造检查：未运行 · 实物验证：未运行')
  }catch(e){
    if(localEdit!==session)throw e
    clearPreviewResult()
    if(e.status===422){
      localEditStatus.textContent=(e.data.reason||e.message)+'。原修订保持原样。'
      if(e.data.failedArchiveDir){
        const archive=document.createElement('div')
        archive.textContent='候选留档 '+e.data.failedArchiveDir
        localEditStatus.append(archive)
      }
    }else{
      localEditStatus.textContent=e.status===409?'请重新预览差异。'+e.message:e.message
    }
  }finally{if(localEdit===session)localEditBusy(false)}
}))
window.addEventListener('keydown',safe(async e=>{
  const blocked=e.target.closest('input,textarea,select,[contenteditable]')||document.querySelector('dialog[open]')||e.isComposing
  if(!blocked&&board&&wbV1?.getStage()==='review'&&!e.ctrlKey&&!e.altKey&&!e.metaKey&&e.key==='\\'){
    e.preventDefault()
    toggleFocusMode()
    return
  }
  if(!blocked&&board&&view!=='sch'&&wbV1?.getStage()==='review'&&$('#planPreview').hidden&&$('#liveDesign').hidden){
    if(e.altKey&&!e.ctrlKey&&!e.metaKey&&e.key==='3'){
      e.preventDefault()
      switchView(view==='view3d'?'pcb':'view3d')
      return
    }
    if(view==='pcb'&&!e.ctrlKey&&!e.metaKey&&!e.altKey&&e.key==='Home'){
      e.preventDefault()
      renderer.fit()
      return
    }
    if(view==='pcb'&&!e.ctrlKey&&!e.metaKey&&!e.altKey&&!e.shiftKey&&/^[1-4]$/.test(e.key)){
      const layerName=board.layers?.[Number(e.key)-1]
      if(layerName){renderer.layer(layerName);toast('激活层：'+layerName)}
      return
    }
    if(view==='pcb'&&e.ctrlKey&&!e.altKey&&!e.metaKey&&e.key.toLowerCase()==='h'){
      const net=scope?.nets?.[0]||(selectedRef&&board.pads?.find(p=>p.ref===selectedRef&&p.net)?.net)
      if(net){e.preventDefault();renderer.spotlight(net);toast('高亮网络：'+net)}
      return
    }
  }
  if(!$('#liveDesign').hidden||!e.ctrlKey||e.altKey||!['z','y'].includes(e.key.toLowerCase())||e.repeat||saving||view!=='pcb'||!getProjectId()||
    !$('#pcbCanvas').clientWidth||blocked)return
  e.preventDefault()
  const latest=revisions.at(-1)?.id
  if(historyProject!==board.projectId||historyHead!==latest){
    historyProject=board.projectId;historyIds=revisions.map(r=>r.id);historyCursor=historyIds.length-1;historyHead=latest
  }
  const index=historyCursor+(e.key.toLowerCase()==='y'||e.shiftKey?1:-1)
  if(!historyIds[index])return
  await saveRevision(async original=>{
    const result=await api(projectRoute()+'rollback',{targetRevision:historyIds[index],revision:original.revision??0})
    if(board!==original)return
    historyHead=result.revisionId;historyCursor=index
    await openBoard({projectId:original.projectId})
    toast('已恢复 '+historyIds[index]+' · '+historyHead)
  })
}))
async function moveComponent(change){
  await saveRevision(async original=>{
    const result=await api('boards/edit-component',{projectId:board.projectId,boardId:board.id,revision:board.revision??0,follow:$('#followWires').checked,...change})
    if(board!==original)return
    await openBoard({projectId:original.projectId},{loaded:result.board,ref:change.ref})
    if(board===result.board)toast('已保存为 '+result.revisionId+(board.proof?.verified?' · 已验证':' · 未验证草稿')+'，AI 副驾将基于新布局继续工作')
  })
}
$('#rollbackBtn').onclick=safe(()=>saveRevision(async original=>{
  const targetRevision=revSelect.value
  const result=await api(projectRoute()+'rollback',{targetRevision})
  if(board!==original)return
  await openBoard({projectId:original.projectId})
  if(board?.projectId===original.projectId)toast('已恢复至 '+targetRevision+'（生成最新修订 '+result.revisionId+'）')
}))
async function openFolder(path){
  const result=window.circuilab?await window.circuilab.openPath(path):await api('workspace/open-folder',{path})
  if(!result.opened)toast(result.path)
  return result
}
const mentor=setupMentor({
  api,esc,toast,getProjectId,openFolder,renderer,
  boardHash:()=>board?.proof?.hash??revisions.at(-1)?.sha256,
  showBoard(){wbV1?.setStage('review');switchView('pcb');drawer('layerBtn',false);clearDiff()},
  getProfile:()=>manager.activeProfile()
})
setupDelivery({api,esc,safe,toast,getProjectId,onOpenFolder:openFolder,onVerificationUpdate:updateVerification,onDfmUpdate:data=>wbV1?.setDfm(data),onMentor:mentor.open})
async function openBoard(args,{loaded,ref,title}={}){
  const request=++opening
  let b=loaded||cache.get(args.cached)||await api('boards/open',args)
  const list=b.projectId?await api('projects/'+b.projectId+'/revisions'):[]
  // Re-importing a known file returns its source, while edits always apply to the latest board.
  if(list.at(-1)?.revision>(b.revision??0)){
    title??=b.name
    b=await api('boards/open',{projectId:b.projectId})
  }
  if(request!==opening)return
  mentor.close()
  const sameProject=b.projectId&&b.projectId===board?.projectId
  if(!sameProject||b.revision!==board?.revision){
    clearLocalEdit()
    clearRevisionReport()
  }
  if(sameProject)title??=$('#boardTitle').textContent
  if(b.projectId)cache.set(b.projectId,b)
  else cache.set(b.id,b)
  if(b.proof?.verification)revisionVerification.set(revisionKey(b.projectId,b.revision),b.proof.verification)
  board=b
  rememberPreview(b,list.at(-1))
  if(!sameProject)savedShell=null
  const nextView=view==='view3d'?'view3d':'pcb'
  showRevisions(list)
  if(ref&&loaded===b&&sameProject){
    renderChecks(recentTasks())
    if(active&&jobs.get(active)?.projectId!==b.projectId){setActive(null);renderTasks()}
    renderer.load(b,{preserve:true,ref})
    switchView(nextView)
    return
  }
  setActive(null);renderTasks()
  navigate('workbench');drawer('layerBtn',false);drawer('aiBtn',false)
  $('#pcbCanvas').hidden=$('.minimap').hidden=false
  $('#boardTitle').textContent=title||b.name
  $('#boardTitle').title=title||b.name
  $('#metrics').textContent=metrics(b)
  $('#metrics').title=metrics(b)
  $('#targets').innerHTML=[...b.nets,...b.components.map(c=>c.ref)].map(n=>'<option value="'+esc(n)+'"></option>').join('')
  $('#layers').innerHTML=b.layers.map(l=>'<label><input type="checkbox" checked data-visible="'+esc(l)+'"><button data-layer="'+esc(l)+'"><span class="dot" style="background:'+(colors[l]||colors.INNER_1)+'"></span>'+esc(l)+'</button></label>').join('')
  renderer.load(b)
  switchView(nextView)
  wbV1?.setStage('review')
  if(b.estimatedBounds)toast('未检测到板框，尺寸按图元范围估算')
}
async function upload(file){
  if(!file)return
  if(window.circuilab)return openBoard({path:window.circuilab.pathForFile(file)})
  await openBoard(await encodeFile(file))
}
async function choose(dir=false){
  if(!window.circuilab)return $(dir?'#dirImport':'#import').click()
  const path=await window.circuilab.openProject(dir)
  if(path)await openBoard({path})
}
$('#openDir').onclick=safe(()=>choose(true))
$('#fixture').onclick=safe(()=>openBoard({fixture:'large-150'}))
for(const el of all('#import,#dirImport'))el.onchange=safe(async()=>{
  const file=el.id==='import'?el.files[0]:[...el.files].find(f=>/\.epcb2$/i.test(f.name))
  el.value=''
  if(!file)throw Error('未找到 PCB 文件')
  await upload(file)
})
document.ondragover=e=>{e.preventDefault();$('#dropzone').classList.add('drag')}
document.ondragleave=()=>$('#dropzone').classList.remove('drag')
document.ondrop=safe(async e=>{e.preventDefault();document.ondragleave();await upload(e.dataTransfer.files[0])})
const account=p=>!p.available?'未安装':p.credentials?'已检测凭据':'待验证'
async function updateRuntime(){
  const eda=await api('eda/status')
  edaStatus=eda
  $('#edaStatusDot').classList.toggle('ok',eda.available)
  $('#edaStatusDot').title='嘉立创 EDA 专业版 · '+(eda.available?'已检测到 CLI':'未检测到 CLI')
  const row=(i,n,v,ok)=>'<div class="row">'+icon(i)+n+'<span><b class="dot '+(ok?'ok':'')+'"></b>'+v+'</span></div>'
  const n=manager.apiCount()
  const {enabledSkills,totalSkills,enabledMcp,connectedMcp}=ecosystem.summary()
  $('#edaTools').innerHTML=row('chip','JLCEDA Pro CLI',eda.available?'已检测到':'未检测到',eda.available)+
    row('workbench','KiCad CLI',eda.kicad.available?'已检测到':'未检测到',eda.kicad.available)
  $('#runtime').innerHTML=providers.filter(p=>p.group==='cli-account').map(p=>row('terminal',p.id,account(p),p.available&&p.credentials)).join('')+
    row('link','API 接口',n?'已配置 '+n+' 项':'未配置',n)+
    row('workbench','嘉立创 EDA 专业版',eda.available?'已检测到 CLI':'未安装',eda.available)+
    row('layers','Hardware Skills','已启用 '+enabledSkills+' / '+totalSkills+' 项',enabledSkills)+
    row('terminal','MCP 工具扩展','已连接或配置 '+enabledMcp+' 项',enabledMcp||connectedMcp)
  wbV1?.refresh()
}
const assistant=chatView($('#assistantThread'),{
  api,safe,toast,jobs,status:key=>status[key],
  loadOptions(plan){
    const get=s=>$('#launchComposer '+s)
    const values={'.target':plan.target,'.board-layers':plan.layers,'.board-profile':plan.boardProfile,
      '.layout-policy':plan.useExperience===false&&plan.layoutPolicy==='compare'?'compare-fresh':plan.layoutPolicy,
      '.policy':plan.requireApproval?'approve':'auto'}
    for(const [sel,value] of Object.entries(values)){
      const input=get(sel)
      if([...input.options].some(o=>o.value===String(value)))input.value=value
    }
    delete get('.board-layers').dataset.explicit
    if(plan.webResearch!=null)get('.research-toggle input').checked=plan.webResearch
    get('.peer-review:not(.research-toggle) input').checked=!!plan.peerReview
    get('.mode').onchange()
  },
  started(job){
    setActive(job.id);watch(job.id);navigate('workbench')
    wbV1?.setStage('review');drawer('aiBtn',true);renderTasks()
  },
  projects(){
    const tasks=recentTasks().filter(t=>t.projectId&&!t.checkpointConsumedBy)
    const rows=tasks.map(t=>({taskId:t.id,title:t.title,projectId:t.projectId,
      label:(status[t.status]||t.status)+' · 修订 '+t.revision}))
    const seen=new Set(rows.map(r=>r.projectId))
    for(const b of all('#recent [data-recent]')){
      const projectId=b.dataset.recent
      if(!seen.has(projectId))rows.push({projectId,title:b.querySelector('b').textContent,label:'本地工程'})
    }
    return rows
  },
  async go({projectId,task,memory,target}){
    if(saving)throw Error('请等待当前修订保存')
    const title=all('#recent [data-recent]').find(b=>b.dataset.recent===projectId)?.querySelector('b')?.textContent
    if(memory.hash||!task)await openBoard({projectId},{title})
    else if(board&&getProjectId()!==projectId){
      setActive(task.id);navigate('workbench');drawer('aiBtn',true);renderTasks()
      return toast('此任务尚无已核验的板图，请查看任务进度')
    }
    const id=memory.mismatch?null:task?.id
    setActive(id);navigate('workbench');wbV1?.setStage('review')
    drawer('aiBtn',true);renderTasks()
    if(memory.mismatch)return toast('已打开较新的板图，请核对修订差异')
    if(task&&['running','queued'].includes(task.status))watch(id)
    if(target&&getProjectId()===projectId){
      switchView('pcb');renderer.spotlight(target);$('#spotlightInput').value=target
    }
  }
})
import {liveConsult} from './live-consult.js'
let consult
function composer(launch){
  const host=$(launch?'#launchComposer':'#copilotComposer')
  host.innerHTML='<div class="composer"><input class="attachment-input" type="file" multiple hidden><div class="attachments"></div><button class="scope" hidden></button><textarea id="'+(launch?'launchInput':'copilotInput')+'" placeholder="'+(launch?'':'输入工程任务，可限定网络、位号或框选区域…')+'"></textarea><div class="actions">'+
    '<button class="upload" title="拖入附件或选择文件，每次最多 8 个，单个不超过 20 MiB">'+icon('clip')+'上传文件</button>'+
    '<select aria-label="执行策略" class="policy"><option value="auto">智能自动</option><option value="approve">先规划后确认</option></select>'+
    '<select aria-label="模型" class="service"></select><button class="manage-providers" data-nav="settings">模型设置</button>'+
    '<select aria-label="思考强度" class="effort" title="自动按阶段选择，后台 CLI 保持轻量。实际支持取决于模型"><option value="auto">自动</option><option value="low">低</option><option value="medium">中</option><option value="high">高</option></select>'+
    '<select aria-label="模式" class="mode"><option value="read">只读诊断</option><option value="edit">局部改板</option><option value="design">模块设计</option></select>'+
    '<select class="target" aria-label="设计后端" hidden><option value="auto">自动选用 EDA</option><option value="jlc">嘉立创专业版 (.eprj3)</option><option value="altium">Altium Designer (.PrjPcb/.PcbDoc)</option><option value="kicad">KiCad (.kicad_pcb)</option></select>'+
    '<select class="board-layers" id="'+(launch?'launchBoardLayers':'copilotBoardLayers')+'" aria-label="板层结构" hidden><option value="2">2 层板 (默认)</option><option value="4">4 层板 (内电层 GND+PWR)</option></select>'+
    '<select class="board-profile" aria-label="四层设计策略" hidden><option value="mcu">MCU 通用</option><option value="usb">USB 接口</option><option value="analog">模拟采集</option><option value="power">电源控制</option></select>'+
    '<select class="layout-policy" aria-label="布局选优方式" hidden><option value="balanced">综合选优</option><option value="quality">工程质量优先</option><option value="compact">紧凑优先</option><option value="compare">多方案 · 验证前三名</option><option value="compare-fresh">多方案 · 停用经验</option><option value="manual">布局后等我接手</option></select>'+
    '<button class="primary run">'+icon('run')+'运行</button>'+(launch?'':'<button class="stop" hidden>停止当前任务</button>')+'</div></div>'
  const get=s=>host.querySelector(s)
  const attachments=attachFiles(host,async args=>{await openBoard(args);drawer('aiBtn',true)},toast)
  if(launch)assistant.bindAttachments(attachments)
  const review=document.createElement('label')
  review.className='peer-review'
  review.innerHTML='<input type="checkbox"> 另请审图模型复核'
  review.hidden=true
  get('.run').before(review)
  const research=document.createElement('label')
  research.className='peer-review research-toggle'
  research.title='只用公开料号检索，关闭后仍可调用所选模型和器件库。完全离线请使用本地结构化方案。'
  research.innerHTML='<input type="checkbox"> 检索公开资料'
  research.hidden=true
  research.firstChild.checked=localStorage.publicResearch!=='off'
  research.onchange=()=>{
    localStorage.publicResearch=research.firstChild.checked?'on':'off'
    all('.research-toggle input').forEach(box=>{box.checked=research.firstChild.checked})
  }
  review.before(research)
  let syncParams=()=>{}
  if(!launch){
    const toggle=document.createElement('button')
    toggle.type='button'
    toggle.className='params-toggle'
    toggle.setAttribute('aria-expanded','true')
    toggle.innerHTML=icon('sliders')+'<span>执行参数</span><small class="params-summary"></small><span class="params-caret" aria-hidden="true">▾</span>'
    get('.actions').before(toggle)
    syncParams=()=>{
      const summary=[get('.policy').selectedOptions[0]?.textContent,get('.effort').selectedOptions[0]?.textContent,get('.mode').selectedOptions[0]?.textContent].filter(Boolean)
      if(!get('.board-layers').hidden)summary.push(get('.board-layers').selectedOptions[0]?.textContent)
      toggle.querySelector('.params-summary').textContent=summary.join(' · ')
    }
    toggle.onclick=()=>{
      const box=get('.composer')
      const collapsed=box.dataset.paramsCollapsed==='true'
      box.dataset.paramsCollapsed=collapsed?'false':'true'
      toggle.setAttribute('aria-expanded',String(collapsed))
    }
    for(const sel of ['.policy','.effort','.mode','.target','.board-layers','.board-profile']){
      get(sel).addEventListener('change',syncParams)
    }
  }
  get('.board-layers').onchange=get('.mode').onchange=e=>{
    review.hidden=get('.mode').value!=='design'
    research.hidden=!launch&&review.hidden
    get('.layout-policy').hidden=review.hidden||!['auto','jlc'].includes(get('.target').value)
    if(e?.target===get('.board-layers'))e.target.dataset.explicit='yes'
    get('.target').hidden=get('.board-layers').hidden=get('.mode').value!=='design'
    get('.board-profile').hidden=get('.board-layers').hidden||get('.board-layers').value!=='4'
    syncParams()
  }
  syncParams()
  if(launch){
    const advanced=document.createElement('div'),toggle=document.createElement('button')
    advanced.className='advanced'
    advanced.hidden=true
    toggle.textContent='更多'
    toggle.className='advanced-toggle'
    toggle.setAttribute('aria-expanded','false')
    toggle.onclick=()=>{advanced.hidden=!advanced.hidden;toggle.setAttribute('aria-expanded',String(!advanced.hidden))}
    get('.mode').prepend(new Option('智能模式','auto',true,true))
    get('.mode').querySelector('[value=design]').textContent='计划模式'
    get('.effort').before(get('.mode'))
    get('.mode').value='auto'
    for(const key of ['policy','target','board-layers','board-profile','layout-policy'])advanced.append(get('.'+key))
    advanced.append(research,review)
    research.hidden=false
    get('.run').before(toggle)
    get('.composer').append(advanced)
    get('textarea').setAttribute('aria-label','输入消息或工程需求')
    get('.run').textContent='发送'
    get('.run').title='Enter 发送，Shift + Enter 换行'
  }
  const savedTarget=localStorage.edaTarget
  if(savedTarget&&[...get('.target').options].some(o=>o.value===savedTarget))get('.target').value=savedTarget
  get('.target').onchange=()=>{
    localStorage.edaTarget=get('.target').value
    all('.target').forEach(s=>{
      s.value=localStorage.edaTarget
      s.closest('.composer').querySelector('.mode').onchange()
    })
  }
  get('.effort').value='auto'
  const input=get('textarea')
  if(!launch)consult=liveConsult(input)
  input.setAttribute('aria-label',launch?'输入消息':'输入工程任务')
  input.title='Enter 发送，Shift + Enter 换行'
  input.onkeydown=e=>{
    if(e.key!=='Enter'||e.isComposing||e.keyCode===229||e.shiftKey||e.altKey||e.metaKey)return
    e.preventDefault()
    if(e.repeat||host.inert||get('.run').hidden||!input.value.trim())return
    get('.run').click()
  }
  get('.run').onclick=safe(async()=>{
    const prompt=get('textarea').value.trim(),profileId=get('.service').value
    let mode=get('.mode').value
    const auto=mode==='auto'
    if(host.inert||get('.run').hidden||launch&&assistant.busy)return
    if(launch&&auto&&!attachments.files.length&&/(循迹|寻迹|光电智能车|巡线|循线)/.test(prompt)&&/(设计|做|开发|制作|生成|规划|新建|搭建|造)/.test(prompt)&&!/(PCB|画板|控制板|电路|可以吗|如何|怎么|[?？])/i.test(prompt)){
      openVehicle({text:prompt});get('textarea').value='';return
    }
    if(auto)mode=intent(prompt,{hasBoard:!!board,files:attachments.files,followup:assistant.active})
    if(!prompt)throw Error('请输入工程任务')
    const inProgress=!launch&&jobs.get(active)
    if(busy(inProgress)&&inProgress.mode==='design'){
      if(attachments.files.length)throw Error('进行中仅支持文字咨询与补充要求，请另开任务处理文件')
      const revise=!/[?？]|如何|怎么|能否|是否|为什么|先别|不要|不改|只问/.test(prompt)&&
        /^(?:请|帮我|再|麻烦|直接|先|给我|\s)*(?:把|将|改成|换成|增加|新增|加上|加一个|加蓝牙|去掉|移除|删除|调整|移动|重布|[JPURC]\d+\s*(?:移|挪|放))/i.test(prompt)
      if(revise){
        if(!inProgress.canSteer||inProgress.guided||inProgress.status!=='paused'&&!inProgress.canPause)
          throw Error('当前步骤不能修改，请保留草稿并在安全断点接手')
        if(notes.get(inProgress.id))throw Error('请先处理暂停卡片中已有的要求')
        notes.set(inProgress.id,prompt)
        try{
          if(inProgress.status!=='paused'&&!inProgress.pauseRequested)await api('tasks/'+inProgress.id+'/pause',{})
        }catch(e){notes.delete(inProgress.id);throw e}
        if(active===inProgress.id&&input.value.trim()===prompt)input.value=''
        renderTasks();toast('补充要求已放入暂停卡片，请核对后继续')
        return
      }
      if(profileId&&!await manager.flush())throw Error('模型未保存，请检查设置')
      if(active!==inProgress.id||prompt!==input.value.trim())return
      input.value=''
      return consult.ask(inProgress,prompt,{profileId,reasoningEffort:get('.effort').value,...assistant.consultSession(inProgress)})
    }
    if(launch&&assistant.pending&&(auto||mode==='design')){
      if(/^(?:先别|不要|禁止|别改|不改|不是|只问|暂不|无需|不想|不用|先不)|^(?:继续|执行|开始画板|同意|确认|开始执行|继续执行)[。！! ]*$/.test(prompt)||/[?？]|如何|怎么|是否|为什么|能不能|请问/.test(prompt))mode='ask'
      else if(/^(?:请|帮我|再|还|想|能|麻烦|给我|一下|\s)*(?:解释|查一下|看看|看下|分析|介绍|说明|讲|说|讨论|评估|检查|核对|总结|对比|确认一下|展示|查看|复述|有什么)/.test(prompt))mode='ask'
      else if(mode==='edit'||/^(?:请|帮我|麻烦|再|还|\s)*(?:把|将|改|换|增加|加|减少|去掉|保留|调整|取消|删除|补充|先用|移|重新核对|重试)/.test(prompt))mode='design'
      else if(auto&&mode==='read'&&!attachments.files.length)mode='ask'
    }
    if(launch&&assistant.pending?.state==='clarify'&&mode==='ask'&&!/[?？]|怎么|如何|是否|为什么|^(?:继续|执行|确认|你好)$/.test(prompt))mode='design'
    if(mode==='resume'){
      if(assistant.onContinue(prompt,()=>{input.value='接着刚才的讨论讲下去';get('.run').click()}))return
      mode='ask'
    }
    if(launch&&auto&&assistant.projectId&&mode==='read'&&!attachments.files.length&&/如何|是否|看看|怎么|这个板|这块板|当前|为什么|[?？]/.test(prompt))mode='ask'
    if(launch&&assistant.temporary&&mode!=='ask')return assistant.transfer(()=>{input.value=prompt;get('.run').click()})
    if(launch&&assistant.projectId&&['read','edit'].includes(mode)&&!attachments.files.length){
      if($('#copilotInput').value.trim())throw Error('请先处理画布里的草稿')
      await assistant.jump()
      if(getProjectId()!==assistant.projectId||$('[data-view=workbench]').hidden)return
      const wbMode=$('#copilotComposer .mode')
      wbMode.value=mode;wbMode.onchange()
      $('#copilotInput').value=prompt
      if(mode==='edit')$('#copilotComposer .policy').value='approve'
      toast('请在画布核对对象和范围后运行')
      return
    }
    if(mode==='ask'){
      const settings={profileId,reasoningEffort:get('.effort').value,research:research.firstChild.checked}
      get('.effort').value='auto'
      return assistant.send(prompt,settings,false,async()=>{
        if(profileId&&!await manager.flush())throw Error('模型未保存，请检查设置')
      })
    }
    const boards=attachments.files.filter(isBoardFile)
    if(boards.length>1||boards.length&&mode!=='read')throw Error('请先单独载入要处理的工程，再指定操作')
    if(auto&&mode==='edit'&&(!board||!scope||!Object.keys(scope).length))throw Error('请打开工程并选中要修改的对象')
    if(auto&&mode==='read'&&!boards.length&&/上传的|附件/.test(prompt)&&!attachments.files.length)throw Error('请先添加要检查的文件')
    if(!board&&mode!=='design'&&(!attachments.files.length||mode==='edit'))return choose()
    const peerReview=mode==='design'&&review.firstElementChild.checked
    const requireApproval=peerReview||get('.policy').value==='approve'
    const layerPick=get('.board-layers')
    const {layers:inferred,error:layerError}=layerRequest(prompt)
    if(mode==='design'&&layerError)throw Error(layerError)
    if(mode==='design'&&inferred&&layerPick.dataset.explicit&&Number(layerPick.value)!==inferred)throw Error('需求与所选板层数不一致，请确认')
    const freshDesign=launch&&mode==='design'
    if(freshDesign){
      const layer=inferred||(layerPick.dataset.explicit?Number(layerPick.value):assistant.pending?.layers||Number(layerPick.value))
      const options={mode:'design',continueInWorkspace:false,profileId,reasoningEffort:get('.effort').value,
        target:get('.target').value,layers:layer,boardProfile:get('.board-profile').hidden?undefined:get('.board-profile').value,
        layoutPolicy:get('.layout-policy').hidden&&!assistant.pending?'balanced':get('.layout-policy').value==='compare-fresh'?'compare':get('.layout-policy').value,
        useExperience:get('.layout-policy').value!=='compare-fresh',webResearch:research.firstChild.checked,
        peerReview,requireApproval}
      get('.effort').value='auto'
      get('.mode').value='auto';get('.mode').onchange()
      delete layerPick.dataset.explicit
      return assistant.send(prompt,options,true,async uploads=>{
        if(profileId&&!await manager.flush())throw Error('模型未保存，请检查设置')
        options.attachments=await Promise.all(uploads.map(encodeFile))
      })
    }
    let job
    host.inert=true
    try{
      const current=!launch&&jobs.get(active)
      const projectId=!launch?(current?.projectId||board?.projectId):undefined
      if(!launch&&saving)throw Error('正在保存修订，请稍后再提交')
      const model=profileId?{...manager.settings(profileId),roleRouting:manager.roleRouting()}:{}
      if(profileId&&!await manager.flush()&&Object.values(model.roleRouting).some(Boolean))
        throw Error('模型分工未同步，请重新保存后再运行')
      let inspected
      if(boards.length){
        if(/\.eprj3$/i.test(boards[0].name))throw Error('请用打开目录选择完整 .eprj3 工程')
        inspected=await api('boards/open',await encodeFile(boards[0]))
        if(!inspected.id)throw Error('未能载入附件中的板')
        toast('检查 '+inspected.name+' · 修订 '+(inspected.revision??'源文件'))
      }
      job=await api('tasks',{boardId:inspected?.id??board?.id,continueInWorkspace:!inspected&&!!projectId,projectId:inspected?undefined:projectId,target:get('.target').value,
        layers:mode==='design'?(inferred||Number(layerPick.value)):undefined,boardProfile:get('.board-profile').hidden?undefined:get('.board-profile').value,prompt,scope:inspected?undefined:scope,mode,autoIntent:auto,...model,reasoningEffort:get('.effort').value,
        layoutPolicy:get('.layout-policy').hidden?'balanced':get('.layout-policy').value==='compare-fresh'?'compare':get('.layout-policy').value,
        useExperience:get('.layout-policy').value!=='compare-fresh',
        webResearch:mode==='design'&&research.firstChild.checked,peerReview,requireApproval:requireApproval||auto&&mode==='edit',attachments:await Promise.all(attachments.files.map(encodeFile))})
      if(launch)get('.effort').value='auto'
      attachments.clear()
      get('textarea').value=''
    }finally{host.inert=false}
    if(launch&&mode!=='design')$('#homeQueue').open=true
    jobs.set(job.id,job);setActive(job.id);watch(active);renderTasks()
    if(!launch)drawer('aiBtn',true)
    wbV1?.refresh()
  })
}
function designMode(){
  const mode=$('#copilotComposer .mode')
  mode.value='design';mode.onchange()
}
function followRouting(job){
  if(job.resumedFrom){
    const source=jobs.get(job.resumedFrom)
    if(source)jobs.set(source.id,{...source,checkpointConsumedBy:job.id,status:source.status==='paused'?'cancelled':source.status})
    api('tasks/'+job.resumedFrom).then(t=>{jobs.set(t.id,t);renderTasks()}).catch(()=>{})
  }
  jobs.set(job.id,job);setActive(job.id);watch(job.id)
  navigate('workbench');drawer('aiBtn',true);renderTasks()
}
const drawing=createDrawing($('#liveDesign'),{api,onHandoff:followRouting,onPaused:async id=>{
  jobs.set(id,await api('tasks/'+id));renderTasks()
},start(){
  ensureCopilotInputReady();designMode();$('#copilotInput').focus()
}})
const notes=new Map()
function folderRow(dir){
  return dir?'<div class="workspace"><small>工作目录：'+esc(dir)+'</small><button data-folder="'+esc(dir)+'">'+icon('folder')+'打开目录</button></div>':''
}
function showRoot({projectsRoot}){
  $('#projectsRoot').value=projectsRoot
  $('#activeRoot').textContent='当前目录：'+projectsRoot
  $('#openRoot').dataset.folder=projectsRoot
}
$('#saveRoot').onclick=safe(async()=>{
  showRoot(await api('workspace/config',{projectsRoot:$('#projectsRoot').value.trim()}))
  await ecosystem.refresh()
  toast('已保存，新工程和任务将使用此目录')
})
function fileSummary(a){
  const image=a.imageMeta??a,bom=a.bomSummary
  const rows=a.bomCount??bom?.count??bom?.rowCount
  return [a.detectedParts?.slice(0,2).join('、'),a.packages?.slice(0,2).join('、'),a.voltages?.slice(0,2).join('、'),
    rows!=null?'BOM '+rows+' 行':typeof bom==='string'?bom.split('\n')[0]:bom?.summaryText?.split('\n')[0],
    image.width&&image.height?image.width+' × '+image.height+' px':''].filter(Boolean).join(' · ')
}
function planFiles(t,preview=false){
  return (t.plan?.attachments??t.attachments??[]).map(file=>{
    const a=file.info??file,meta=fileSummary(a)
    return '<div class="plan-file">'+icon('clip')+esc(a.name)+(a.board?' · '+esc(metrics(a.board)):'')+
      (meta?'<small title="'+esc(meta)+'">'+esc(meta)+'</small>':'')+
      (preview&&a.excerpt?'<details data-step="'+t.id+'-'+esc(a.name)+'"><summary>查看摘要</summary><pre>'+esc(a.excerpt)+'</pre></details>':'')+'</div>'
  }).join('')
}
function pinDetails(t){
  const review=t.plan?.pinReview
  if(!review)return ''
  return '<details class="pin-check" data-step="pins-'+t.id+'"><summary>引脚与接线 · '+review.total+' 脚</summary>'+
    review.parts.map(c=>'<details data-step="pin-'+t.id+'-'+esc(c.ref)+'"><summary>'+esc(c.ref+' · '+c.model+' · '+c.pins.length+' 脚')+'</summary><p>'+
      esc(c.pkg+' · '+c.status)+(c.source?'<br>'+esc(c.source)+'<br>'+esc(c.url):'')+
      (t.plan.pinEvidence?.[c.ref]?'<br>人工核对 · '+esc(t.plan.pinEvidence[c.ref].source):'')+
      '</p><table><thead><tr><th>脚号</th><th>功能</th><th>实际网络</th></tr></thead><tbody>'+
      c.pins.map(([num,name,net])=>'<tr><td>'+esc(num)+'</td><td>'+esc(name||'未标注')+'</td><td>'+esc(net||'未接')+'</td></tr>').join('')+
      '</tbody></table></details>').join('')+'</details>'
}
function knowledgeDetails(t){
  const k=t.plan?.knowledge
  if(!k||!k.notes.length&&!k.chips.length&&!k.warnings.length)return ''
  return '<details data-step="sources-'+t.id+'"><summary>布局依据与厂商资料 · '+k.notes.length+' 类规则</summary>'+
    k.notes.map(n=>'<p><b>'+esc(n.title+' · '+n.refs.join('、'))+'</b><br>'+esc(n.rule+n.limit)+'<br><small>'+
      esc(n.source)+'<br>'+esc(n.url)+'</small></p>').join('')+
    k.chips.map(c=>'<p>'+esc((c.model||c.part)+' · '+c.label)+(c.url?'<br><small>'+esc(c.url)+'</small>':'')+'</p>').join('')+
    (k.publicSources||[]).map(c=>'<p>'+esc(c.model+' · '+c.summary)+'<br><small>'+esc(c.at+' · '+c.vendor)+
      c.links.map(l=>'<br>'+esc(l.kind+' · '+l.url)).join('')+'</small></p>').join('')+
    k.warnings.map(w=>'<p>'+esc(w)+'</p>').join('')+'<small>产品页仅供型号核对，引脚与工作条件仍需查阅数据手册。</small></details>'
}
function partDetails(t){
  const parts=t.plan?.partEvidence
  if(!parts?.length)return ''
  const counts=parts.reduce((a,p)=>{
    const st=p.status||(p.missing?.length?'conflict':p.documents?.length?'verified':'unconfirmed')
    a[st]++
    return a
  },{verified:0,unconfirmed:0,conflict:0})
  return '<details data-step="parts-'+t.id+'"><summary>器件依据 · 已核验 '+counts.verified+' · 未确认 '+counts.unconfirmed+' · 冲突 '+counts.conflict+'</summary>'+
    '<p>缺资料标为「未确认」，不等于器件错误。照片、3D 模型与工程封装绑定分开核对。</p>'+
    parts.map(p=>{
      const id=p.identity||{},el=p.electrical||{},vb=p.visualBinding||{}
      const label=p.status==='verified'?'已核验':p.status==='conflict'?'冲突':'未确认'
      const suffixTag=id.suffixStatus==='missing_suffix'?' · 缺后缀':id.suffixStatus==='ambiguous_mpn'?' · 同名异料号':''
      return '<p><b>'+esc(p.ref)+' · '+esc(p.mpn||p.part)+'</b> <span class="group-tag">'+label+suffixTag+'</span><br>'+
        esc(p.footprint||'封装待确认')+' · '+(p.pads?p.pads+' 个焊盘编号':'焊盘待核对')+' · '+(p.heightMm?esc(p.heightMm)+' mm':'高度未知')+
        (el.polarityStatus==='unconfirmed'?' · 极性待确认':'')+
        '<br><small>照片 '+(vb.photo?.linked?'已关联':'未关联')+' · 3D 模型 '+((vb.model3d?.linked??p.modelLinked)?'已关联':'未关联')+' · 工程绑定 '+(vb.projectBinding?.bound?'已绑定':'待确认')+'</small>'+
        (p.missing?.length?'<br>未匹配焊盘的引脚 '+esc(p.missing.join('、')):'')+
        (p.documents?.length?'<br>'+p.documents.map(d=>esc(d.name)+' · '+esc(d.sha256?.slice(0,10))).join('<br>'):'')+'</p>'
    }).join('')+'</details>'
}
function placementDetails(choice){
  if(!choice?.candidates?.length)return ''
  const lines=choice.candidates.map(c=>{
    const m=c.metrics
    const info=[c.label,c.strategy===choice.selected?'采用':'',c.rejected||(c.duplicateOf?'位置相同':'')]
    if(c.round)info.push('补搜第 '+c.round+' 轮')
    if(c.pinChanges?.length)info.push(c.pinChanges.map(p=>p.target+' '+p.before+' → '+p.after+' mm').join('，'))
    if(Number.isFinite(m?.largestEmptyRatio)){
      if(m.width&&m.height)info.push(m.width+' × '+m.height+' mm')
      if(c.cuts)info.push(c.cuts.map(x=>({top:'上',bottom:'下',left:'左',right:'右'})[x.side]+'边收紧 '+x.mm+' mm').join('，'))
      info.push('最大空白 '+Number((m.largestEmptyRatio*100).toFixed(1))+'%','预计交叉 '+m.crossings+' 处')
    }
    return '<p>'+esc(info.filter(Boolean).join(' · '))+'</p>'
  })
  const legend=choice.candidates.some(c=>c.metrics?.largestEmptyRatio!=null)
    ?'<small>最大空白指避开封装、孔位和禁布区的最大矩形占比。交叉按布线前的飞线估算。</small>':''
  return '<p>'+esc([choice.basis,choice.reason].filter(Boolean).join(' · '))+'</p>'+lines.join('')+legend
}
function designEvidence(t){
  if(t.mode!=='design')return ''
  const info=t.plan?.guidance,report=t.result?.report,comp=report?.comparison??t.comparison
  const stage={selection:'选型',wiring:'接线',inspect:'独立审查'}
  const counts=[['ERC',report?.ercErrorCount],['DRC',report?.drcCount],['飞线',report?.ratlineCount],['未连通',report?.geometry?.opens]]
  const badges=counts.map(([title,n])=>title+' '+(Number.isFinite(n)?n:'未核验')).join(' · ')
  const sources=new Map(info?.sources?.map(r=>[r.source,r]))
  const list=info?'<details data-step="sources-'+t.id+'"><summary>知识依据 · 命中 '+info.matched.length+' 个专题</summary>'+
    '<p>'+esc(info.matched.join('、')||'仅通用流程')+'</p>'+
    info.deliveries.map(d=>'<p><b>'+esc(stage[d.stage]||d.stage)+' · 模型输入 '+d.lines.length+' 条</b></p>'+
      d.lines.map(line=>'<p>'+esc(line)+'</p>').join('')+
      (d.shortened.length?'<p>已缩短 '+esc(d.shortened.join('、'))+'</p>':'')+
      (d.omitted.length?'<p>未装入 '+esc(d.omitted.join('、'))+'</p>':'')).join('')+
    '<strong>制造前需复核</strong>'+info.manufacture.lines.map(line=>'<p>'+esc(line)+'</p>').join('')+
    [...sources.values()].filter(r=>r.url).map(r=>'<p>'+esc(r.title+' · '+r.method+' · '+r.status)+'<br>'+esc(r.url)+'</p>').join('')+'</details>':''
  const rows=comp?'<section class="compare-results"><b>'+esc(comp.selected?'推荐 '+comp.selected:comp.current?'正在验证 '+comp.current:'验证结束')+
    '</b> · 可再重试 '+esc(comp.remaining)+' 次'+comp.results.map(r=>'<p><b>'+esc(r.id+' · '+r.strategy+' · 第 '+(r.attempt+1)+' 次')+'</b><br>'+
      (r.passed?esc(r.width+' × '+r.height+' mm · 估分 '+r.score+' · 实际线长 '+r.lengthMm.toFixed(1)+' mm · '+r.viaCount+' 个过孔')+
        '<br>'+esc('ERC '+(r.erc??'未核验')+' · DRC '+r.drcCount+' · 飞线 '+r.ratlineCount+' · 回读通过')+
        (r.engineering?'<br>'+esc(r.engineering.rails.map(p=>p.net+' '+(p.minMm??'待核')+' mm').join(' · ')+' · 器件下穿线 '+r.engineering.crossings+' 段'):'')+
        (t.result?.verified?'<br><button data-candidate="'+r.id+'" data-job="'+t.id+'">查看 '+r.id+' 的 3D</button>':''):esc('未通过 · '+r.error))+'</p>').join('')+
    '<small>'+esc(comp.reason||'仅从通过检查的候选中推荐')+'</small></section>':''
  return '<div class="design-evidence">'+rows+preflightCard(t)+'<p>'+badges+'</p>'+list+'</div>'
}
async function previewCandidate(task,id){
  const row=task.result.report.comparison.results.find(r=>r.id===id&&r.passed)
  const [{createViewer3D},data]=await Promise.all([import('./viewer-3d.js'),api('tasks/'+task.id+'/candidate/'+id)])
  if(data.id!==id||data.sha!==row.sha)throw Error('候选板图与修订不一致')
  const dialog=document.createElement('dialog')
  dialog.className='candidate-dialog'
  dialog.innerHTML='<form method="dialog"><b>'+esc(id+' · 只读预览 · '+row.sha.slice(0,12))+'</b><button>关闭</button></form><div></div>'
  document.body.append(dialog)
  if(task.result.report.comparison.selected!==id&&!task.guided){
    const adopt=document.createElement('button')
    adopt.type='button';adopt.className='primary';adopt.textContent='重新检查并采用为新修订'
    adopt.onclick=async()=>{
      if(adopt.disabled)return
      adopt.disabled=true
      adopt.textContent='正在后台核验…'
      try{
        const result=await api('tasks/'+task.id+'/candidate/'+id,{revision:task.revision,sha:row.sha,before:task.result.report.pcbHash})
        if(dialog.open){
          dialog.close()
          await openBoard({projectId:task.projectId},{title:task.title})
        }
        toast('已保存 '+result.revisionId+'，原修订仍可回看')
      }catch(error){toast(error.message)}
      finally{adopt.disabled=false;adopt.textContent='重新检查并采用为新修订'}
    }
    dialog.querySelector('form button').before(adopt)
  }
  dialog.showModal()
  let viewer
  dialog.onclose=()=>{viewer?.dispose();dialog.remove()}
  try{
    viewer=createViewer3D(dialog.lastElementChild,{toast})
    viewer.setScene(data.scene)
    viewer.setView('iso')
    viewer.resize()
  }catch(e){dialog.close();throw e}
}
function layoutDetails(t){
  const g=t.result?.report?.geometry,r=g?.review
  if(!r)return t.placement?'<details class="layout-review" data-step="quality-'+t.id+'"><summary>板框与候选布局 · '+esc(t.placement.areaMm2)+' mm²</summary>'+placementDetails(t.placement)+'</details>':''
  const netRows=r.nets.map(n=>'<tr><td>'+esc(n.net)+'</td><td>'+n.lengthMm+'</td><td>'+n.minWidthMm+'</td><td>'+n.vias+'</td></tr>').join('')
  return '<details class="layout-review" data-step="quality-'+t.id+'"><summary>布线与装配 · '+r.nets.length+' 个网络 · '+r.warnings.length+' 条提醒</summary>'+
    placementDetails(g.placement)+
    (g.evidence?.checks??[]).filter(c=>c.status!=='measured').map(c=>'<p>'+esc(c.target+' · '+c.pinSource+' · '+c.action)+
      (c.trial??[]).map(a=>'<br>'+esc(a.strategy+' · '+a.reason)).join('')+'</p>').join('')+
    (g.evidence?'<p>仍需验证 · '+esc(g.evidence.pending.join('、'))+'</p>':'')+
    '<p>最小异网间距 '+(r.minGapMm??'待核对')+' mm · 合并 '+r.tidy.removed+' 段 · 缩短 '+r.tidy.savedMm+' mm</p>'+
    '<table><thead><tr><th>网络</th><th>长度 mm</th><th>最窄 mm</th><th>过孔</th></tr></thead><tbody>'+netRows+'</tbody></table>'+
    '<p>器件库高度 '+r.knownHeights+'/'+r.parts+' · 关联模型 '+r.modelLinks+'/'+r.parts+'。预览采用近似外形。</p>'+
    (r.bypass.length?'<b>电源脚与电容</b><p>按焊盘中心直线距离估算，超过 3 mm 提醒。需复核容值及回流路径。</p>'+
      r.bypass.map(b=>esc(b.pin+' · '+b.net+' → '+(b.ref?b.ref+' · '+b.mm+' mm':'待核对'))).join('<br>'):'')+
    r.warnings.map(w=>'<p>△ '+esc(w)+'</p>').join('')+'</details>'
}
function recovery(t){
  if(t.status!=='failed')return ''
  const hint=[
    [/REQUEST_TIMEOUT|超时|Unexpected end of JSON/,'服务响应超时或不完整。请核对网络和登录状态，再尝试原需求。'],
    [/DEVICE_NOT_FOUND|查库|料号|未检索到/,'请补充制造商型号、封装或准确 C 编号。'],
    [/ERC|引脚|接线/,'请核对器件引脚表和未接脚，补充电源与接口要求。'],
    [/DRC|布线|间距|板框/,'请复核固定尺寸、接口位置与走线空间。'],
    [/额度|频率|429/,'请求受到限制，请检查额度或稍后再继续。'],
    [/401|403|鉴权|登录|权限/,'请在模型设置里核对账号及权限。']
  ].find(([pattern])=>pattern.test(t.error))
  return '<p>'+esc(hint?.[1]||'请检查最后一个步骤的输出。')+'</p>'+
    (t.planningSeal&&!t.checkpointConsumedBy&&!t.layoutSeal&&!t.routingSeal&&!t.note?'<button data-plan-retry="'+t.id+'">从选料与接线续画（可能调用模型）</button>':'')+
    (t.retryPrompt?'<button data-retry="'+t.id+'">取回需求并修改</button>':'')
}
function sendStats(t){
  const rows=t.modelSends
  if(!rows?.length)return ''
  const secs=rows.reduce((n,r)=>n+(r.elapsedMs||0),0)/1000
  return '<details><summary>模型请求 '+rows.length+'/8 · 重试 '+rows.filter(r=>r.retry).length+' · '+secs.toFixed(1)+' 秒</summary>'+
    rows.map(r=>'<div>'+esc([r.provider,({selection:'选型',wiring:'接线',fast:'审图',planner:'规划'})[r.stage]||r.stage,({low:'请求低档',medium:'请求中档',high:'请求高档',default:'服务默认'})[r.effort]||'强度未确认',
      r.elapsedMs==null?'未收到结果':r.elapsedMs+' ms',r.state==='failed'?'请求失败':'',
      '输入 / 输出 '+(r.inputCount??'未知')+' / '+(r.outputCount??'未知')].filter(Boolean).join(' · '))+'</div>').join('')+
    '<small>实际推理强度未确认，费用未知。用量以服务返回为准。</small></details>'
}
function engineeringBadges(t){
  const skills=t.matchedSkills??t.plan?.matchedSkills??[]
  const report=t.result?.report,geometry=report?.geometry
  const route=t.result?.modelRoutingSummary??t.modelRoutingSummary??t.modelRoute
  const switched=route?.failovers?.length||t.steps.some(s=>s.node==='failover'||s.label?.includes('自动容灾切换'))
  const routing=[route?.role==='fast'?'快速审图':route?.role==='planner'?'规划设计':'',
    route?.label||route?.provider,route?.model,switched?'自动容灾切换':''].filter(Boolean)
  const pairs=report?.diffPairs?.length||geometry?.diffPairs?.length
  const history=report?.repairHistory
  // Pass 1 records the initial layout as attempt 0, before any repairs.
  const repairs=history?.filter(entry=>entry.attempt!==0).length
  const stats=[(report?.layers??t.plan?.layers)===4?'4 层内电栈':'',pairs?'差分对 '+pairs+' 组':'',geometry?.stitchVias!=null?'缝合过孔 '+geometry.stitchVias+' 颗':'',
    history?.length?'DRC 自修复 '+repairs+' 次':''].filter(Boolean)
  return (skills.length?'<div class="task-skills">Skills '+skills.map(s=>
    '<code title="'+esc(s.title||s.id||s)+'">'+esc(s.id||s)+'</code>').join('')+'</div>':'')+
    (stats.length?'<div class="task-geometry">'+stats.join(' · ')+'</div>':'')+
    (geometry?.signal?.pairs?.length?'<details><summary>差分检查 · '+geometry.signal.warnings.length+' 条提示</summary>'+geometry.signal.pairs.map(p=>esc(p.pos+' / '+p.neg+' · 长度差 '+p.deltaMm.toFixed(3)+' mm · 换层 '+p.vias.join('/'))).join('<br>')+'<br>'+esc(geometry.signal.warnings.join(' · '))+'<br>阻抗及参考平面需结合实际叠层复核</details>':'')+
    (routing.length?'<div class="task-routing">'+esc(routing.join(' · '))+'</div>':'')
}
const pendingChoices=new Map()
document.addEventListener('change',e=>{
  const key=e.target.dataset.wireKey
  if(key)pendingChoices.set(key,e.target.value)
})
function approvalCard(t){
  const batch=t.wiringReview
  if(batch){
    const prefix=t.id+'-'+batch.hash+'-'
    return '<div class="plan-approval-card" data-batch="'+batch.hash+'"><strong>原理图前核对 · '+batch.issues.length+' 项待定</strong>'+
      '<p>已检查 '+batch.checked+' 个器件的引脚表。仅提交选中项，完成后重新检查全部接线。</p>'+
      batch.issues.map(({ref,before,choices},i)=>'<label class="wire-row">'+esc(ref+' · '+before)+
        '<select data-index="'+i+'" data-wire-key="'+prefix+i+'"><option value="">暂不决定</option>'+
        choices.map((o,j)=>'<option value="'+j+'" '+(pendingChoices.get(prefix+i)===String(j)?'selected':'')+'>'+esc(o.label)+'</option>').join('')+'</select></label>').join('')+
      '<div class="actions"><button class="primary" data-choose-wiring="'+t.id+'">确认已选项</button><button data-cancel="'+t.id+'">取消</button></div></div>'
  }
  const p=t.plan
  return '<div class="plan-approval-card"><strong>执行规划</strong><p>'+esc(p.summary)+'</p>'+
    (t.changeReview?'<strong>请确认本次电气变更 · '+esc(t.revision)+'</strong>'+
      t.changeReview.diff.map(r=>'<p>'+esc(r.target+' · '+r.before+' → '+r.after+' · '+r.impact+' · '+r.source)+'</p>').join(''):'')+
    (p.pinReview?.needsReview||[]).map(r=>'<fieldset class="manual-pin" data-pin-ref="'+esc(r.ref)+'"><legend>'+esc(r.ref+' · '+r.model)+'</legend><p>'+
      esc(r.reason)+'。请先展开引脚与接线，逐脚对照原厂手册。</p><input type="text" maxlength="200" placeholder="手册编号、版本和页码">'+
      '<label><input type="checkbox"> 已核对型号、封装和全部引脚</label></fieldset>').join('')+
    (p.peerReview?'<p><b>独立复核</b> '+esc(p.peerReview)+'</p>':'')+bom(p.catalogPreview)+'<p>范围 · '+esc(p.targets.join('、'))+'</p><ol>'+p.steps.map(s=>'<li><b>'+esc(s.title)+'</b><p>'+esc(s.detail)+'</p></li>').join('')+'</ol>'+
    planFiles(t,true)+
    '<p>'+esc(p.risks.join(' · '))+'</p>'+folderRow(t.workspaceDir)+
    (t.changeReview?'':'<input data-note="'+t.id+'" maxlength="4000" placeholder="补充说明（可选）" value="'+esc(notes.get(t.id))+'">')+
    '<div class="actions"><button class="primary" data-change="'+esc(t.changeReview?.hash||'')+'" data-approve="'+t.id+'">确认并开始执行</button>'+(t.changeReview?.reversible?'<button data-decline="1" data-change="'+esc(t.changeReview.hash)+'" data-approve="'+t.id+'">放弃变更，继续原方案</button>':'')+'<button data-cancel="'+t.id+'">取消</button></div></div>'
}
document.addEventListener('input',e=>{
  const id=e.target.dataset.note
  if(id){
    notes.set(id,e.target.value)
    for(const input of all('[data-note="'+id+'"]'))if(input!==e.target)input.value=e.target.value
  }
})
const status={paused:'已暂停',awaiting_approval:'等待确认',queued:'排队中',running:'运行中',completed:'已完成',failed:'失败',cancelled:'已取消'}
function timer(t){
  if(!t)return '00:00'
  const sec=Math.max(0,Math.floor(((t.ended||Date.now())-(t.started||t.created))/1000))
  return [Math.floor(sec/60),sec%60].map(v=>String(v).padStart(2,'0')).join(':')
}
function formatMs(ms){
  if(!Number.isFinite(ms)||ms<0)return ''
  if(ms<1000)return Math.round(ms)+'ms'
  const sec=ms/1000
  if(sec<60)return sec.toFixed(sec<10?1:0)+'s'
  const m=Math.floor(sec/60),s=Math.floor(sec%60)
  return m+'m '+String(s).padStart(2,'0')+'s'
}
function formatWorkDuration(t){
  if(!t)return ''
  const sec=Math.max(0,Math.floor(((t.ended||Date.now())-(t.started||t.created))/1000))
  const m=Math.floor(sec/60),s=sec%60
  return m>0?'已工作 '+m+' 分 '+s+' 秒':'已工作 '+s+' 秒'
}
function formatStepDuration(s,task){
  if(!s)return ''
  if(s.ms!=null)return formatMs(s.ms)
  if(s.startedAt!=null&&['active','retry'].includes(s.status)){
    const elapsed=Math.max(0,(task?.ended||Date.now())-s.startedAt)
    const sec=Math.floor(elapsed/1000)
    return [Math.floor(sec/60),sec%60].map(v=>String(v).padStart(2,'0')).join(':')
  }
  return ''
}
const failureLabels={
  SEARCH_BUDGET_EXCEEDED:'搜索超预算',
  NO_SAFE_PATH_FOUND:'本次未找到安全路径',
  LOCAL_ESCAPE_BLOCKED:'局部出口受阻'
}
const verifyText=s=>({passed:'通过',failed:'未通过',invalidated:'已失效',not_run:'未运行'})[s]||'未运行'
const revisionKey=(id,revision)=>id+'/'+revision
const revisionId=revision=>'rev-'+String(revision).padStart(3,'0')
function verificationPills({native,manufacturing,hardware}){
  return '<div class="acc-grid">'+[['原生检查',native],['制造检查',manufacturing],['实物验证',hardware]]
    .map(([label,state='not_run'])=>'<span class="acc-pill is-'+esc(state)+'">'+label+'：'+verifyText(state)+'</span>').join('')+'</div>'
}
function clearRevisionReport(){
  shownReport=null
  localEditReport.hidden=true
  localEditReport.replaceChildren()
}
function showRevisionReport(projectId,revision,result){
  shownReport={projectId,revision}
  const {verification:v={},valid,status,error}=result
  const native=v.native??{},manufacturing=v.manufacturing??{},hardware=v.hardware??{}
  const binding=valid?'有效':status==='invalidated'?'已失效':status==='missing'?'缺少报告':'未绑定'
  localEditReport.innerHTML='<button data-close-report aria-label="关闭修订验收报告">×</button><h4>修订验收'+
    (revision==null?'':' · '+revisionId(revision))+'</h4>'+
    (error?'<p>'+esc(error)+'</p>':verificationPills({native:native.status,manufacturing:manufacturing.status,hardware:hardware.status})+
      detailRows([['报告绑定',binding],['ERC',verifyText(native.status==='invalidated'?'invalidated':native.erc)],
        ['DRC / 飞线',(native.drcCount??'—')+' / '+(native.ratlineCount??'—')],
        ['EDA 版本',native.edaVersion],['制造评分',manufacturing.score],
        ['Gerber / STEP',manufacturing.checkedAt?[manufacturing.nativeGerber?'已生成':'未生成',manufacturing.step3D?'已生成':'未生成'].join(' / '):null],
        ['交付包',manufacturing.packId],['制造检查时间',manufacturing.checkedAt],['实物验证时间',hardware.checkedAt]]))
  localEditReport.hidden=false
}
function updateVerification(verification,projectId,revision){
  if(!verification||revision==null)return
  revisionVerification.set(revisionKey(projectId,revision),verification)
  if((shownReport?.projectId===projectId&&shownReport.revision===revision)||
    (!shownReport&&board?.projectId===projectId&&board.revision===revision))
    showRevisionReport(projectId,revision,{valid:true,verification})
  renderTasks()
}
function acceptanceState(t){
  const v=revisionVerification.get(revisionKey(t.projectId,t.revision))||t.result?.verification||t.verification||t.result?.proof?.verification
  if(v)return {native:v.native?.status||'not_run',manufacturing:v.manufacturing?.status||'not_run',hardware:v.hardware?.status||'not_run',nativeMeta:v.native||{}}
  if(t.result?.report?.passed===true&&t.result?.report?.drcCount===0&&t.result?.report?.ratlineCount===0)
    return {native:'passed',manufacturing:'not_run',hardware:'not_run',nativeMeta:{drcCount:0,ratlineCount:0,edaVersion:t.result?.report?.edaVersion||'unknown'}}
  if(t.result?.report?.passed===false)
    return {native:'failed',manufacturing:'not_run',hardware:'not_run',nativeMeta:{drcCount:t.result?.report?.drcCount??null,ratlineCount:t.result?.report?.ratlineCount??null}}
  return {native:'not_run',manufacturing:'not_run',hardware:'not_run',nativeMeta:{}}
}
const designHistory=createDesignHistory(api,esc)
const liveNets=new Map()
function renderTimeline(t,rows){
  return (t.mode==='design'?splitRouting(rows,t,liveNets.get(t.id)):rows).map(({label,state})=>
    '<li class="'+state+'"'+(state==='is-current'?' aria-current="step"':'')+'>'+esc(label)+'</li>').join('')
}
function recordLiveNet(id,frame){
  const net=frame.geometry?.activeNet
  if(!net){
    if(liveNets.delete(id)&&id===active&&jobs.get(id)?.mode==='design'){
      const row=$('#stream .stage-timeline')
      if(row)row.innerHTML=renderTimeline(jobs.get(id),designStatus(jobs.get(id)).timeline)
    }
    if(id===active&&$('#stream .live-net'))$('#stream .live-net').hidden=true
    return
  }
  const changed=!liveNets.has(id)
  liveNets.set(id,net)
  if(id!==active)return
  const job=jobs.get(id)
  const timeline=$('#stream .stage-timeline')
  if(timeline&&job?.mode==='design'&&changed)timeline.innerHTML=renderTimeline(job,designStatus(job).timeline)
  const label=$('#stream .live-net')
  if(label){label.hidden=false;label.textContent=frame.caption||'正在布线 '+net}
}
function taskCard(t,kind){
  const paused=t.status==='paused',waiting=t.status==='awaiting_approval',running=busy(t)&&!waiting,current=t.steps.find(s=>['active','retry'].includes(s.status))
  const n=t.steps.filter(s=>s.status==='done').length
  const totalSteps=t.totalSteps??t.steps.length
  const doneSteps=t.completedSteps??n
  const iconGlyph=st=>st==='done'?'✓':st==='stopped'||st==='failed'||st==='cancelled'?'✕':st==='retry'?'↻':''
  const steps=t.steps.map((s,i)=>{
    const dur=formatStepDuration(s,t)
    const liveAttr=['active','retry'].includes(s.status)&&s.startedAt!=null?' data-step-time="'+t.id+':'+i+'"':''
    return '<details class="step '+s.status+'" data-step="'+t.id+'-'+i+'"><summary>'+
      '<i class="step-icon" aria-hidden="true">'+iconGlyph(s.status)+'</i>'+
      '<span class="step-title">'+(i+1)+'. '+esc(s.label)+'</span>'+
      '<time'+liveAttr+'>'+esc(dur)+'</time></summary><pre>'+
      esc(s.summary||(s.node==='failover'?s.label:(['stopped','cancelled','failed'].includes(s.status)?(t.error||'已停止'):s.status==='pending'?'等待执行':s.status==='done'?'已完成':'等待工具输出')))+
      (s.detail?'\n'+esc(JSON.stringify(s.detail,null,2)):'')+'</pre></details>'
  }).join('')
  const work='<div class="work-header"><span data-work-time="'+t.id+'">'+formatWorkDuration(t)+'</span>'+
    '<span aria-hidden="true">›</span><b class="step-count '+(t.status==='failed'?'is-failed':'')+'">'+doneSteps+' / '+totalSteps+' 步骤 · '+t.progress+'%</b>'+
    '<time data-time="'+t.id+'">'+timer(t)+'</time></div><progress value="'+t.progress+'" max="100"></progress>'
  const fragment=String(t.output??"").match(/"summary"\s*:\s*"((?:[^"\\]|\\.)*)/)?.[1]
  const result=(t.mode!=='design'&&/DEVICE_NOT_FOUND/.test(t.error)?'器件库无法放置指定器件，已保留可以查看的草稿。请核对料号后重试。':t.error)||t.result?.summary||fragment?.replace(/\\n/g,'\n')
  const hasResume=Boolean((t.resumableCheckpoint?.available===true||(t.layoutSeal||t.routingSeal))&&!t.checkpointConsumedBy&&['failed','paused'].includes(t.status))
  const resumeAttr=t.routingSeal?'data-resume-routing="'+t.id+'"':'data-resume-layout="'+t.id+'"'
  const acc=acceptanceState(t)
  const failText=t.failureCode?failureLabels[t.failureCode]||t.failureCode:''
  const obstacles=t.nearbyObstacles?.length?'<details class="obs-note"><summary>附近障碍观测（非已证实根因 · '+t.nearbyObstacles.length+' 项）</summary><pre>'+esc(JSON.stringify(t.nearbyObstacles,null,2))+'</pre></details>':''
  const design=designStatus(t,previewStates.get(revisionKey(t.projectId,t.revision))?.status)
  const stages=['读原修订','差异预览','确认','写入副本','原生检查','交付']
  const activeStage=t.status==='completed'?6:t.status==='awaiting_approval'?2:t.status==='failed'?4:running?3:1
  const timeline=design?.timeline??stages.map((label,idx)=>({label,state:idx<activeStage?'is-done':idx===activeStage?'is-current':''}))
  const stageBar=kind==='dock'?'':'<ol class="stage-timeline" aria-label="阶段时间线">'+renderTimeline(t,timeline)+'</ol>'
  const acceptancePanel=kind==='dock'?'':'<div class="task-col task-section-acceptance"><h4>工程验收</h4>'+
    verificationPills(acc)+'</div>'
  const statusCol='<div class="task-col task-section-status">'+
    (kind==='dock'?'':'<h4>任务状态</h4>')+
    '<h3><b class="dot"></b><span>'+(t.planVersion?'V'+esc(t.planVersion)+' · ':'')+esc(t.title)+'</span><small>'+status[t.status]+'</small></h3>'+
    (failText?'<div class="failure-badge">'+esc(failText)+'</div>':'')+
    (design?.message?'<div class="task-routing">'+esc(design.message)+'</div>':'')+
    (design&&kind==='stream'&&running?'<div class="live-net"'+(liveNets.has(t.id)?'>正在布线 '+esc(liveNets.get(t.id)):' hidden>')+'</div>':'')+
    (t.status==='failed'?'<div class="error-summary"><strong>'+esc(result||'任务未完成')+'</strong>'+
      '<small>'+(design?'当前草稿未通过全部核验':'请核对本次操作结果')+'</small>'+
      (kind==='dock'?'':recovery(t)+(hasResume?'<button class="primary" '+resumeAttr+'>'+(t.routingSeal?'恢复布线':'恢复')+'</button>':'')+
        (hasResume&&t.layoutSeal&&t.routingSeal&&!t.guided?'<button data-resume-layout="'+esc(t.id)+'" title="从已校验的转板断点开始，保留原修订">从转板处重新布局</button>':''))+'</div>':'')+
    (t.amendment?'<p class="task-routing">'+esc(t.amendment)+'</p>':'')+
    obstacles+engineeringBadges(t)+sendStats(t)+
    (kind!=='dock'?designEvidence(t)+pinDetails(t)+knowledgeDetails(t)+partDetails(t)+layoutDetails(t):'')+'</div>'
  const stagesCol='<div class="task-col task-section-stages">'+
    (kind==='dock'?'':'<h4>阶段进度</h4>')+stageBar+
    (kind==='stream'?designHistory.card(t):'')+
    (paused?'<div class="plan-approval-card"><strong>已暂停 · '+esc(t.checkpoint)+'</strong>'+
      (t.canSteer&&(t.replans||0)<3?'<p>留空继续原方案。填写后将重新调用模型，保留本轮草稿。</p><input data-note="'+t.id+'" maxlength="4000" placeholder="补充或调整要求" value="'+esc(notes.get(t.id))+'">':'')+
      '<div class="actions"><button class="primary" data-approve="'+t.id+'">继续画板</button></div></div>':'')+
    (t.replans?'<small>已按补充要求重新规划 '+t.replans+' 次</small>':'')+
    (waiting?approvalCard(t):folderRow(t.workspaceDir))+
    (!waiting&&t.plan&&kind!=='dock'?'<details class="plan-history" data-step="plan-'+t.id+'"><summary>执行规划</summary><p>'+esc(t.plan.summary)+'</p><ol>'+t.plan.steps.map(s=>'<li>'+esc(s.title)+'</li>').join('')+'</ol>'+planFiles(t)+'</details>':'')+
    (waiting?'':'<div class="agent-work-card">'+work+(kind==='dock'?'':running&&!(kind==='stream'&&t.activity)?'<div class="step-checklist">'+steps+'</div>':'<details class="step-checklist-wrap" data-step="'+t.id+'"><summary>'+doneSteps+' / '+totalSteps+' 步骤详情</summary><div class="step-checklist">'+steps+'</div></details>')+'</div>')+
    (kind!=='dock'&&result&&t.status!=='failed'?'<div class="answer">'+esc(result)+(t.result?.artifact?'<pre>'+esc(JSON.stringify(t.result.artifact,null,2))+'</pre>':'')+'</div>':'')+
    '</div>'
  const coreActions=kind==='dock'?'<div class="actions"><button data-jump="'+t.id+'">查看工作台</button>'+(running?'<button data-cancel="'+t.id+'">取消</button>':'')+'</div>':
    '<div class="actions task-core-actions">'+
      '<button data-preview-diff="'+t.id+'">预览差异</button>'+
      '<button data-confirm-edit="'+t.id+'"'+(waiting?' title="请在上方规划卡点击确认"':'')+' disabled>确认</button>'+
      (t.canPause&&t.status==='running'?(t.pauseRequested?'<small>本步骤结束后暂停</small>':'<button data-pause="'+t.id+'">暂停</button>'):(hasResume&&t.status!=='failed'?'<button class="primary" '+resumeAttr+'>恢复</button>':''))+
      '<button data-jump="'+t.id+'">打开候选</button>'+
      '<button data-view-report="'+t.id+'">查看报告</button>'+
      (running?'<button data-cancel="'+t.id+'">取消</button>':'')+
    '</div>'
  return '<article class="task '+t.status+(kind!=='dock'?' task-card-3col':'')+'" data-id="'+t.id+'">'+
    statusCol+stagesCol+acceptancePanel+coreActions+'</article>'
}
function recentTasks(){return [...jobs.values()].sort((a,b)=>b.created-a.created)}
function renderChecks(newest){
  const el=$('#boardChecks')
  const v=revisionVerification.get(revisionKey(board?.projectId,board?.revision??0))??board?.proof?.verification
  el.innerHTML=checkCounts(board,v,newest).map(([name,n])=>
    '<b class="'+(n==null?'':n===0?'is-pass':'is-bad')+'">'+name+' '+(n??'—')+'</b>').join('')
  el.title='当前修订 · ERC 错误 / DRC 问题 / 未连接飞线 · — 表示无可用记录'
}
function renderTasks(){
  assistant.sync()
  const focused=document.activeElement
  const note=focused.dataset.note
  const region=note&&focused.closest('#stream,#dock,#taskList').id
  const newest=recentTasks()
  const list=[...newest].sort((a,b)=>Number(busy(b))-Number(busy(a)))
  const count=list.filter(busy).length
  renderChecks(newest)
  $('#badge').hidden=!count;$('#badge').textContent=count
  const empty='<div class="empty"><svg class="wave" viewBox="0 0 190 46" fill="none" stroke="currentColor"><path d="M0 23h55l6-5 8 10 9-18 10 31 11-37 10 25 8-11 6 5h67" stroke-width="1.6"/><circle cx="132" cy="23" r="3" fill="var(--copper)" stroke="none"/></svg><strong>暂无运行中的任务</strong>提交工程任务后，可在这里查看进度</div>'
  const open=all('details[open][data-step]').map(d=>d.dataset.step)
  $('#homeJobs').innerHTML=list.slice(0,4).map(t=>{
    const ready=t.mode==='design'&&t.status==='completed'&&t.result?.projectId
    const thumb=ready?'<canvas class="board-thumb" aria-hidden="true" width="144" height="88" hidden></canvas><span class="thumb-missing">'+icon('chip')+'</span>':icon('chip')
    return '<button class="home-job" data-jump="'+esc(t.id)+'"'+(ready?' data-board="'+esc(t.projectId)+'"':'')+'>'+
      thumb+'<span>'+esc(t.title)+'</span>'+(ready?'<time title="最后修改"></time>':'')+
      '<small class="project-state">'+esc(status[t.status]||t.status)+'</small></button>'
  }).join('')
  if(!$('#recent').closest('section').hidden)updateRecent($('.home-center'),newest,status)
  $('#workspaces').innerHTML=list.filter(t=>t.workspaceDir).map(t=>'<div class="saved-task"><button class="subtle" data-jump="'+t.id+'">'+icon('tasks')+esc(t.title)+'</button>'+folderRow(t.workspaceDir)+'</div>').join('')
  $('#dock').innerHTML=list.slice(0,Math.max(count,4)).map(t=>taskCard(t,'dock')).join('')||empty
  $('#taskList').innerHTML=list.map(t=>taskCard(t,'list')).join('')||empty
  const strip=$('#strip'),left=strip.scrollLeft
  strip.innerHTML='<button id="newTask" title="新并行任务">'+icon('plus')+'并行新任务</button>'+[...jobs.values()].sort((a,b)=>a.created-b.created).map((t,i)=>'<button data-jump="'+t.id+'" class="'+t.status+(t.id===active?' active':'')+'"><b class="dot"></b>#'+(i+1)+' '+esc(t.title.slice(0,8))+'</button>').join('')
  strip.scrollLeft=left
  const streamEl=$('#stream')
  const prevStreamTop=streamEl.scrollTop
  const streamAtBottom=streamEl.scrollHeight-streamEl.clientHeight-prevStreamTop<28
  const prevActiveJob=streamEl.dataset.job||''
  streamEl.dataset.job=active||''
  streamEl.innerHTML=active?taskCard(jobs.get(active),'stream'):'<div class="empty">'+(board?'选择网络或框选区域，限定本次任务的范围。':'输入芯片型号、接口和供电要求，开始绘制。')+'</div>'
  const current=jobs.get(active)
  designHistory.update(current)
  drawing.show(current,!!board)
  if(!board&&current?.mode==='design'&&busy(current))designMode()
  const preview=$('#planPreview'),items=current?.plan?.catalogPreview
  preview.hidden=current?.status!=='awaiting_approval'||!items?.length||!!board&&current.mode!=='design'
  if(!preview.hidden&&preview.dataset.job!==current.id){
    preview.dataset.job=current.id
    preview.innerHTML=planningView(items)
    showPart(preview,items)
    preview.onclick=e=>{
      const value=e.target.closest('[data-preview]')?.dataset.preview
      if(value!=null)showPart(preview,items,Number(value))
    }
  }
  const thread=$('#thread')
  thread.hidden=!current
  if(current&&thread.dataset.revision!==current.id){
    thread.dataset.revision=current.id
    thread.open=false
    $('#history').replaceChildren()
  }
  $('#continuity').textContent=current?'继续当前工程 · rev-'+String(current.revision||1).padStart(3,'0'):''
  $('.stop').hidden=!busy(current)||current.status==='awaiting_approval'
  $('#copilotComposer').hidden=current?.status==='awaiting_approval'
  const live=busy(current)&&current.mode==='design'
  consult?.select(current?.id)
  const send=$('#copilotComposer .run')
  send.hidden=busy(current)&&!live
  if(live&&!send.dataset.oldLabel){send.dataset.oldLabel=send.innerHTML;send.textContent='发送'}
  if(!live&&send.dataset.oldLabel){send.innerHTML=send.dataset.oldLabel;delete send.dataset.oldLabel}
  if(note){
    const input=$('#'+region+' [data-note="'+note+'"]')
    input?.focus({preventScroll:true})
    input?.setSelectionRange(focused.selectionStart,focused.selectionEnd)
  }
  all('details[data-step]').forEach(d=>{if(open.includes(d.dataset.step))d.open=true})
  if(prevActiveJob===(active||'')){
    streamEl.scrollTop=streamAtBottom&&busy(current)?streamEl.scrollHeight:prevStreamTop
  }else{
    streamEl.scrollTop=0
  }
  wbV1?.refresh()
}
$('#thread').ontoggle=safe(async e=>{
  const t=jobs.get(active)
  if(!e.target.open||!t)return
  const history=await api('projects/'+t.projectId+'/conversation')
  if(active===t.id)$('#history').innerHTML=history.slice(-16).map(row=>
    '<p><b>'+esc(row.role==='user'?'你':'副驾')+' · rev-'+esc(row.revision)+'</b><br>'+esc(row.content)+'</p>').join('')
})
function watch(id){
  if(feeds.has(id))return
  feeds.add(id)
  const events=new EventSource('/api/tasks/'+id+'/stream?live')
  events.onmessage=e=>{
    const msg=JSON.parse(e.data)
    if(msg.type==='frame'){
      drawing.receive(id,msg)
      recordLiveNet(id,msg)
      const t=jobs.get(id)
      if(t?.activity&&msg.activitySeq&&id===active){
        t.activity.seq=msg.activitySeq
        designHistory.update(t)
      }
      return
    }
    if(msg.frame){drawing.receive(id,msg.frame);recordLiveNet(id,msg.frame)}
    if(['replan','end','layout'].includes(msg.type)||msg.task?.steps?.some(s=>['drc','readback'].includes(s.node)&&s.status==='active'))liveNets.delete(id)
    if(msg.type==='replan')drawing.clear(id)
    if(msg.task)jobs.set(id,msg.task)
    else if(msg.type==='delta')jobs.get(id).output+=msg.text
    if(msg.type==='end'){
      if(id===active&&msg.task?.mode==='design'&&msg.task?.status!=='completed')designMode()
      notes.delete(id)
      if(msg.task?.status==='completed'&&msg.task.result?.projectId&&id===active)
        safe(async()=>{
          const b=await api('boards/open',{projectId:msg.task.projectId})
          if(id!==active)return
          await openBoard({projectId:b.projectId},{loaded:b})
          if(board!==b)return
          setActive(id);drawer('aiBtn',true);renderTasks()
          if(msg.task.mode==='design'&&msg.task.result?.verified&&msg.task.result?.report?.readback)switchView('view3d')
          $('#copilotComposer .mode').value='read'
          $('#copilotComposer .mode').onchange()
        })()
    }
    // Park approval cards without consuming a browser HTTP connection.
    if(msg.type==='end'||['paused','awaiting_approval'].includes(msg.task?.status)){
      events.close()
      feeds.delete(id)
    }
    renderTasks()
  }
}
document.addEventListener('change',e=>{if(e.target.dataset.visible)renderer.layer(e.target.dataset.visible,e.target.checked)})
document.addEventListener('click',safe(async e=>{
  const el=e.target.closest('button')
  if(!el)return
  const d=el.dataset
  const resumeId=d.approve||d.resumeRouting||d.resumeLayout
  if(d.budget)return openBudget(d.budget,api)
  if(d.reviewTarget){
    const job=jobs.get(d.task)
    if(!job)throw Error('找不到对应任务')
    if(board?.projectId!==job.projectId)await openBoard({projectId:job.projectId})
    if(board?.revision!==job.revision||board?.proof?.hash!==job.result.report.pcbHash)throw Error('请打开对应的原始修订再定位')
    navigate('workbench')
    wbV1?.setStage('review')
    switchView('pcb')
    const track=d.index?board.tracks.find(t=>t.index===Number(d.index)&&t.net===d.reviewTarget):null
    renderer.spotlight(d.reviewTarget,track)
    return
  }
  if(d.candidate)return previewCandidate(jobs.get(d.job),d.candidate)
  if(d.logMode!=null){
    designHistory.mode(d.logMode)
    const t=jobs.get(active)
    el.closest('[data-history]').outerHTML=designHistory.card(t)
    designHistory.update(t)
    return
  }
  if(d.logFrame)return designHistory.preview(jobs.get(active),Number(d.logFrame))
  if(resumeId&&drawing.hasDraft(jobs.get(resumeId))){
    setActive(resumeId);navigate('workbench');wbV1?.setStage('review');renderTasks()
    return toast('已保留手工草稿，请在画布上交还 AI，或按 Esc 取消草稿后继续。')
  }
  if(d.nav){$('#toast').hidden=true;navigate(d.nav)}
  if(d.folder)await openFolder(d.folder)
  if(d.resumeRouting){
    el.disabled=true
    let job
    try{job=await api('tasks/'+d.resumeRouting+'/resume-routing',{live:true})}
    catch(error){
      jobs.set(d.resumeRouting,await api('tasks/'+d.resumeRouting))
      renderTasks()
      throw error
    }finally{el.disabled=false}
    followRouting(job)
  }
  if(d.previewDiff){
    const t=jobs.get(d.previewDiff)
    if(t?.projectId&&t.projectId!==getProjectId())await openBoard({projectId:t.projectId})
    if(getProjectId()&&selectedRef){
      navigate('workbench')
      if(openLocalEdit())await requestLocalPreview()
      return
    }
    const diffBtn=$('#diffBtn')
    if(diffBtn&&!diffBtn.disabled)diffBtn.click()
    else toast('当前工程暂无可对比的修订差异')
  }
  if(d.viewReport){
    const t=jobs.get(d.viewReport)
    if(t?.projectId&&t.revision!=null){
      let report
      try{
        report=await api('projects/'+t.projectId+'/revisions/'+revisionId(t.revision)+'/report')
        revisionVerification.set(revisionKey(t.projectId,t.revision),report.verification)
        renderTasks()
        if(t.projectId!==getProjectId())await openBoard({projectId:t.projectId})
      }catch(e){report??={error:e.message}}
      showRevisionReport(t.projectId,t.revision,report)
    }else{
      const acc=acceptanceState(t||{})
      showRevisionReport(t?.projectId,t?.revision,{verification:{native:{...acc.nativeMeta,status:acc.native},
        manufacturing:{status:acc.manufacturing},hardware:{status:acc.hardware}}})
    }
    navigate('workbench');drawer('aiBtn',true)
  }
  if('closeReport' in d)clearRevisionReport()
  if(d.resumeLayout){
    el.disabled=true
    let job
    try{job=await api('tasks/'+d.resumeLayout+'/resume-layout',{live:true})}
    catch(error){
      jobs.set(d.resumeLayout,await api('tasks/'+d.resumeLayout))
      renderTasks()
      throw error
    }finally{el.disabled=false}
    followRouting({...job,resumedFrom:d.resumeLayout})
  }
  if(d.planRetry){
    el.disabled=true
    try{
      const job=await api('tasks',{resumePlanning:d.planRetry,profileId:$('[data-view=launchpad] .service')?.value})
      jobs.get(d.planRetry).checkpointConsumedBy=job.id
      jobs.set(job.id,job);setActive(job.id);watch(active)
      navigate('workbench');drawer('aiBtn',true);renderTasks()
    }finally{el.disabled=false}
  }
  if(d.retry){
    const task=jobs.get(d.retry)
    const input=$('#launchInput')
    if(input.value.trim())throw Error('启动台已有草稿，请先保留或清空')
    navigate('launchpad')
    const mode=$('[data-view=launchpad] .mode')
    mode.value='design';mode.onchange()
    input.value=task.retryPrompt;input.focus()
    toast('已取回文字需求，请核对模型、附件和层数后新建工程')
  }
  if(d.pause){
    el.disabled=true
    try{await api('tasks/'+d.pause+'/pause',{})}finally{el.disabled=false}
  }
  if(d.chooseWiring){
    const box=el.closest('[data-batch]'),id=d.chooseWiring
    const picks=[...box.querySelectorAll('select')].filter(s=>s.value!=='').map(s=>({index:+s.dataset.index,choice:+s.value}))
    if(!picks.length)return toast('请先选择需要确认的项目')
    el.disabled=true
    try{
      await api('tasks/'+id+'/wiring-review',{hash:box.dataset.batch,picks})
      for(const s of box.querySelectorAll('select'))pendingChoices.delete(s.dataset.wireKey)
    }finally{el.disabled=false;watch(id)}
    return
  }
  if(d.approve){
    el.disabled=true
    try{
      const approval=d.change?{changeHash:d.change}:{note:notes.get(d.approve)}
      const checks=jobs.get(d.approve).plan?.pinReview?.needsReview||[]
      if(d.decline)approval.decline=true
      if(checks.length&&!d.decline&&jobs.get(d.approve).status==='awaiting_approval'){
        approval.pinEvidence=Object.fromEntries(checks.map(({ref,model})=>{
          const row=el.closest('.plan-approval-card').querySelector('[data-pin-ref="'+CSS.escape(ref)+'"]')
          return [ref,{model,source:row.querySelector('[type=text]').value,checked:row.querySelector('[type=checkbox]').checked}]
        }))
      }
      if(d.approve===active&&wbModelSwitched){
        await manager.flush()
        if(d.approve===active&&wbModelSwitched){
          const profile=manager.activeProfile()
          approval.modelOverride=profile?{...manager.settings(profile.id),roleRouting:manager.roleRouting(),
            reasoningEffort:$('#copilotComposer .effort')?.value||'auto'}:null
        }
      }
      await api('tasks/'+d.approve+'/approve',approval)
      if(d.approve===active)wbModelSwitched=false
      notes.delete(d.approve)
    }finally{el.disabled=false;watch(d.approve)}
  }
  if(d.open!==undefined)await choose()
  if(d.themeButton!==undefined)theme(localStorage.theme!=='light')
  if(d.recent)await openBoard({projectId:d.recent},{title:el.querySelector('b').textContent})
  if(d.close)drawer(d.close,false)
  if(d.tool)d.tool==='K'?renderer.fit():d.tool==='S'?renderer.toggle():renderer.tool(d.tool)
  if(d.layer){renderer.layer(d.layer);el.closest('label').querySelector('input').checked=true}
  if(el.classList.contains('scope'))renderer.spotlight('')
  if(el.id==='newTask'){
    setActive(null);ensureCopilotInputReady()
    const field=$('#copilotComposer .effort')
    field.value='auto'
    field.dispatchEvent(new Event('change',{bubbles:true}))
    renderTasks();$('#copilotInput').focus()
  }
  if(d.cancel||el.classList.contains('stop')){
    const id=d.cancel||active
    await api('tasks/'+id+'/cancel',{})
    watch(id)
  }
  if(d.jump){
    const t=jobs.get(d.jump)
    assistant.viewed(d.jump)
    if(t.result?.projectId)await openBoard({projectId:t.projectId})
    else if(t.boardId&&board?.id!==t.boardId){
      if(t.boardId.includes('-rev-'))await openBoard({projectId:t.projectId})
      else await openBoard({id:t.boardId,cached:t.boardId})
    }
    setActive(t.id);navigate('workbench');wbV1?.setStage('review');drawer('aiBtn',true);renderTasks()
    if(t.mode==='design'&&t.result?.verified&&t.result?.report?.readback)switchView('view3d')
    $('#strip .active')?.scrollIntoView({block:'nearest',inline:'nearest'})
  }
}))
theme((window.circuilab?.theme||localStorage.theme)==='light')
showRoot(await api('workspace/config'))
providers=await api('providers')
const initialStore=await api('providers/store').catch(error=>{toast('无法读取本机供应商配置：'+error.message)})
composer(true);composer(false)
wbV1=setupWorkbenchV1({
  esc,safe,toast,
  getState:()=>({board,scope,selectedRef,revisions,activeRevId:revSelect.value,revisionVerification,activeTask:jobs.get(active),
    jobs,edaStatus,view,singleLayer,modelProfiles:manager?.listProfiles()||[]}),
  actions:{
    selectProvider,selectModel,
    timer,
    chooseFile:()=>choose(false),
    chooseDir:()=>choose(true),
    loadFixture:()=>openBoard({fixture:'large-150'}),
    focusTarget(word,targetView='pcb'){
      if(!board)return toast('请先加载板图')
      wbV1.setStage('review')
      switchView(targetView==='view3d'?'view3d':'pcb')
      renderer.spotlight(word)
    },
    askCopilot(prompt,ref,targetView='pcb'){
      if(!board)return toast('请先加载板图')
      wbV1.setStage('review')
      if(ref){switchView(targetView==='view3d'?'view3d':'pcb');renderer.spotlight(ref)}
      ensureCopilotInputReady()
      const input=$('#copilotInput')
      if(input){
        input.value=input.value.trim()?input.value.trim()+'\n'+prompt:prompt
        input.focus()
      }
    },
    onRailToggle:()=>{syncResizers();syncFocusState()},
    selectRevision(id){
      if(!revSelect)return
      revSelect.value=id
      revSelect.dispatchEvent(new Event('change'))
      if(revisions.length>1&&id!==revisions[0].id&&$('#diffBadge').hidden&&!$('#diffBtn').disabled)$('#diffBtn').click()
    },
    clearContext:()=>renderer.spotlight(''),
    openLocalEdit:()=>{wbV1.setStage('review');if(openLocalEdit())localEditForm.elements.ref.focus()},
    rotateSelected:()=>renderer.rotateSelected(),
    highlightSelectedNet(){
      const net=scope?.nets?.[0]||(selectedRef&&board?.pads?.find(p=>p.ref===selectedRef&&p.net)?.net)
      if(net){wbV1.setStage('review');switchView('pcb');renderer.spotlight(net)}
    },
    onEnterReview:()=>{renderer.invalidate();viewer3d?.resize()},
    cancelTask:async id=>{await api('tasks/'+id+'/cancel',{});watch(id)},
    runDfm:async()=>{
      if(!getProjectId())throw Error('请先打开真实本地工程')
      const id=getProjectId()
      const data=await api('projects/'+id+'/dfm',{})
      updateVerification(data.verification,id,data.revision)
      toast('DFM 体检完成：'+data.score+' / 100')
      return data
    },
    exportPack:async opts=>{
      if(!getProjectId())throw Error('请先打开真实本地工程')
      const id=getProjectId()
      const pack=await api('projects/'+id+'/export',opts)
      updateVerification(pack.verification,id,pack.revision)
      toast('交付包已保存至 exports/ 目录')
      return pack
    }
  }
})
const ecosystem=setupEcosystem({api,esc,safe,toast,onUpdate:()=>updateRuntime()})
const onModelChange=()=>{syncWorkbenchModelBar();wbV1?.refresh()}
manager=setupProviders({presets:providers,initialStore,api,esc,safe,toast,onModelChange,
  refresh:safe(()=>$('#edaSettings').hidden?updateRuntime():ecosystem.refresh())})
onModelChange()
$('#wbProviderSelect').onchange=safe(e=>selectProvider(e.target.value))
$('#wbModelSelect').onchange=safe(e=>{
  const profile=manager.activeProfile()
  if(profile)return selectModel(profile.id,e.target.value)
})
navigate('launchpad')
for(const t of await api('tasks')){jobs.set(t.id,t);if(busy(t))watch(t.id)}
renderTasks()
await safe(ecosystem.refresh)()
setInterval(()=>{
  all('[data-time]').forEach(el=>{const t=jobs.get(el.dataset.time);if(t)el.textContent=timer(t)})
  all('[data-work-time]').forEach(el=>{const t=jobs.get(el.dataset.workTime);if(t)el.textContent=formatWorkDuration(t)})
  all('[data-step-time]').forEach(el=>{
    const [tid,idx]=el.dataset.stepTime.split(':')
    const t=jobs.get(tid),s=t?.steps?.[Number(idx)]
    if(s)el.textContent=formatStepDuration(s,t)
  })
},500)
setInterval(safe(()=> $('[data-view=launchpad]').hidden?updateRuntime():ecosystem.refresh()),30000)
// An explicit CLI --show request selects a new design once. Never follow a
// background task implicitly or move the view again after a manual change.
let lastFocus,checkingFocus=false
async function followCli(){
  if(checkingFocus||document.querySelector('dialog[open]'))return
  checkingFocus=true
  try{
    const {id}=await api('cli/focus')
    if(!id||lastFocus===id)return
    const task=await api('tasks/'+id)
    if(task.mode!=='design')return
    lastFocus=id
    jobs.set(id,task)
    setActive(id)
    navigate('workbench')
    drawer('aiBtn',true)
    designMode()
    renderTasks()
    $('#strip .active')?.scrollIntoView({block:'nearest',inline:'nearest'})
    if(busy(task))watch(id)
    else if(task.status==='completed')$('#strip [data-jump="'+id+'"]')?.click()
  }catch{/* A desktop restart can interrupt local polling. */}
  finally{checkingFocus=false}
}
if(window.circuilab){followCli();setInterval(followCli,1250)}
// Resync approvals completed in a different window.
setInterval(safe(async()=>{
  const waiting=[...jobs.values()].filter(t=>['paused','awaiting_approval'].includes(t.status)&&!feeds.has(t.id))
  if(!waiting.length)return
  const latest=await api('tasks')
  for(const task of waiting){
    if(latest.some(t=>t.id===task.id&&t.status!==task.status))watch(task.id)
  }
}),5000)
