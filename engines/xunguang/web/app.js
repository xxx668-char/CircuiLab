import {drawModel} from './scene.js'
import * as race from './race.js'
const $=k=>document.getElementById(k)
const esc=v=>String(v??'').replace(/[&<>"']/g,c=>'&#'+c.charCodeAt(0)+';')
const embedded=location.pathname.startsWith('/robot/')
let connection,telemetry
const get=async route=>{const res=await fetch('api/'+route);const x=await res.json();if(!res.ok)throw Error(x.error);return x}
let project=null,view='model',scene,task,session=0,timer,tabRun=0,requestGuide=0
const rev=()=>project?.versions[project.head-1]
const titles={training:'竞赛训练',cad:'机械回读',build:'目标板编译',single:'算法试跑',full:'算法验收',faults:'故障反例',tune:'调参对照',wave:'固件回放',mcu:'固件试跑',mcuFull:'固件验收',mcuFaults:'固件反例'}
function notify(text){$('toast').hidden=false;$('toast').textContent=text;clearTimeout(timer);timer=setTimeout(()=>$('toast').hidden=true,5900)}
function theme(t){document.body.dataset.theme=t;localStorage.setItem('xg-theme',t);race.render()}
theme(localStorage.getItem('xg-theme')||'light')
$('theme').onclick=()=>theme(document.body.dataset.theme==='light'?'dark':'light')
function modal(title,content){$('dialogTitle').textContent=title;$('body').innerHTML=content;$('modal').showModal()}
function checkLabels(){
 const results=rev().steps
 const old=project.versions.slice(0,project.head-1)
 const elapsed=project.status==='stale'?0:Object.values(results).filter(r=>r.ok).length
 if(project.status==='stale')$('review').open=true
 $('review').querySelector('summary').textContent='验证记录'+(elapsed?' · '+elapsed+' 项通过':'')
 $('checks').innerHTML=Object.entries(titles).map(([k,label])=>{
  const r=results[k],text=project.status==='stale'?'需核验':!r?old.some(v=>v.steps[k])?'待复测':'未运行':!r.ok?'未通过':r.baseline!==undefined?r.baseline+'/9 · '+r.stress+'/45':r.row?.p95Mm!==undefined&&['single','mcu'].includes(k)?'偏差 P95 '+r.row.p95Mm.toFixed(2)+' mm':'通过'
  return '<div><span>'+label+'</span><b class="'+(!r?.ok?'warn':'')+'">'+esc(text)+'</b></div>'
 }).join('')+'<div><span>实车与加工</span><b class="warn">未验证</b></div>'
 $('rebuild').hidden=project.status!=='stale'
}
function page(){
 const s=rev().spec
 $('crumb').textContent=project.name
 $('summary').textContent='V'+project.head+'　轮径 '+s.wheelMm+' mm　轮距 '+s.trackMm+' mm　探头 '+s.probeMm+' mm'
 $('versions').innerHTML=project.versions.map((v,i)=>'<option value="'+(i+1)+'">V'+(i+1)+'　'+esc(v.labels.join('，'))+'</option>').join('')
 $('versions').value=project.head
 $('messages').innerHTML=project.messages.map(m=>'<div class="msg '+m.role+'">'+(m.role==='agent'?'<small>循光　·　V'+m.rev+(m.provider?'　'+esc(({local:'本地规则',codex:'Codex',agy:'Gemini',api:'API'})[m.provider]):'')+'</small>':'')+esc(m.text)+'</div>').join('')
 $('messages').scrollTop=$('messages').scrollHeight
 const pending=project.pending
 $('pending').hidden=!pending
 if(pending){
  $('pending').innerHTML=esc(pending.reason+'\n'+pending.labels.join('，'))+'<div><button id="accept" class="accent">应用到新版</button><button id="decline">保留原版</button></div>'
  $('accept').onclick=()=>send({action:'approve',auto:$('auto').value==='yes'});$('decline').onclick=()=>send({action:'discard'})
 }
 $('run').textContent=project.status==='interrupted'?'继续检查':embedded&&project.plan?.standard?'执行整车检查':'运行检查'
 checkLabels()
 connection?.render()
 telemetry?.refresh()
 if(view==='guide')guide()
}
function rebuildScene(){
 scene?.dispose()
 $('object').textContent=''
 $('explode').classList.remove('on')
 scene=drawModel($(project?'viewer':'hero'),rev()?.spec||{wheelMm:60,trackMm:120,probeMm:50},p=>{
  $('object').textContent=p?p.name+'　'+p.size.join(' × ')+' mm':''
 },rev()?.integration?.datum)
 $('explode').disabled=!!scene.fallback
 $('fit').disabled=!!scene.fallback
 $('board').querySelector('.hint').textContent=scene.fallback?'无法启用 WebGL，显示平面预览':'拖动旋转 · 滚轮缩放 · 点击检查零件'
}
function active(p){
 const changed=project?.id!==p.id||project.head!==p.head
 project=p
 $('landing').hidden=true;$('desk').hidden=false;$('download').hidden=false
 $('chatSlot').append($('composer'))
 $('prompt').placeholder='补充条件或调整设计…'
 if(changed){tabRun++;race.clearRace();rebuildScene();if(view==='sim')replay()}
 page()
}
async function list(){
 const {list,api}=await get('list')
 $('provider').querySelector('[value=api]').disabled=!api
 return list
}
const items=arr=>arr.map(p=>'<button class="item" data-id="'+p.id+'"><span>'+esc(p.name)+'</span><small>V'+p.head+'　'+new Date(p.updated).toLocaleDateString()+'</small></button>').join('')
async function home(){
 const tag=++session
 telemetry?.home()
 project=null;view='model';$('crumb').textContent='';$('download').hidden=true
 $('landing').hidden=false;$('desk').hidden=true
 $('composerSlot').append($('composer'));$('answer').textContent='';$('prompt').value=''
 $('prompt').placeholder='描述你的目标、预算和制作条件…'
 $('last').innerHTML=''
 race.clearRace();rebuildScene()
 const arr=await list()
 if(tag===session&&arr.length)$('last').innerHTML='最近项目'+items(arr.slice(0,3))
}
$('home').onclick=$('new').onclick=home
$('recent').onclick=async()=>{const arr=await list();modal('最近项目',items(arr)||'暂无项目')}
document.addEventListener('click',async e=>{
 const id=e.target.closest('[data-id]')?.dataset.id
 if(id){
  const tag=++session
  $('modal').close()
  const next=await get('project?id='+id)
  if(tag===session){$('prompt').value='';active(next);tab(embedded?'vehicle':'model')}
 }
 const part=e.target.closest('[data-part]')?.dataset.part
 if(part&&project){tab('model');scene.pick(part)}
})
async function guide(){
 const tag=++requestGuide
 const {html,css}=await get('guide?id='+project.id)
 if(view!=='guide'||tag!==requestGuide||!project)return
 const style=document.createElement('style');style.textContent=css
 $('guide').innerHTML=html;$('guide').prepend(style)
}
function tab(t,load=true){
 view=t
 for(const el of document.querySelectorAll('[data-tab]')){
  const name=el.dataset.tab
  $(name==='model'?'board':name).hidden=t!==name
  el.classList.toggle('on',t===name)
 }
 if(t==='guide')guide()
 if(t==='sim'&&load)replay()
}
for(const el of document.querySelectorAll('[data-tab]'))el.onclick=()=>tab(el.dataset.tab)
$('focus').onclick=()=>$('desk').classList.toggle('wide')
$('top').onclick=()=>scene.fit(true);$('fit').onclick=()=>scene.fit(false)
$('explode').onclick=()=>$('explode').classList.toggle('on',scene.explode())
$('versions').onchange=e=>send({action:'restore',rev:+e.target.value})
$('params').onclick=()=>{
 const s=rev().spec
 const inputs=[['wheelMm','轮径 mm',54,70],['trackMm','轮距 mm',116,160],['probeMm','探头前伸 mm',40,80],['speedMmS','目标速度 mm/s',120,340],['controlGain','控制增益',.08,.25],['budget','预算（元，可空）',1,1000000]]
 modal('编辑设计尺寸','<form id="edit">'+inputs.map(([k,n,a,b])=>'<label>'+n+'<small>'+a+'–'+b+'</small><input name="'+k+'" type="number" min="'+a+'" max="'+b+'" step="any" value="'+(s[k]??'')+'" '+(k==='budget'?'':'required')+'></label>').join('')+'<label>没有 3D 打印机<input name="noPrinter" type="checkbox" '+(s.noPrinter?'checked':'')+'></label><p>以轮轴为原点。保存后生成新版本，保留原版记录。</p><button class="accent">保存为新版</button></form>')
 $('edit').onsubmit=e=>{e.preventDefault();if(task)return notify('请等待当前计算完成或停止。')
 const fields=new FormData(e.target),changes={noPrinter:fields.has('noPrinter')}
 for(const [k] of inputs)changes[k]=fields.get(k)===''?null:Number(fields.get(k))
 $('modal').close();send({action:'update',changes})}
}
const engine=()=>$('engine').value==='mcu'
async function replay(){
 const key=++tabRun,id=project.id
 race.clearRace()
 const name=engine()?'mcu':'single'
 $('tune').disabled=engine()
 if(!rev().steps[name]?.path||project.status==='stale')return
 try{const rec=await get('trace?id='+id+'&mode='+name)
 if(key===tabRun&&project?.id===id){race.restore(rec);$('track').value=rec.course.track}}
 catch{notify('旧记录需要重新验证')}
}
$('engine').onchange=replay
$('track').onchange=race.clearRace
const run=(mode,rebuild=false)=>send({action:'run',mode,track:$('track').value,rebuild})
$('run').onclick=()=>run('auto')
$('rebuild').onclick=()=>run('auto',true)
$('race').onclick=()=>run(engine()?'mcu':'single')
$('suite').onclick=()=>run(engine()?'mcuFull':'full')
$('faults').onclick=()=>run(engine()?'mcuFaults':'faults')
$('tune').onclick=()=>run('tune')
$('download').onclick=()=>send({action:'export'})
const headers={'x-workshop':'local','Content-Type':'application/json'}
$('stop').onclick=async()=>{
 if(!task)return
 $('progress').textContent='正在停止…'
 await fetch('api/stop',{method:'POST',headers,body:JSON.stringify({key:task.key})})
}
async function send(data){
 if(task)return notify('当前任务运行中，可阅读其他项目或停止任务。')
 const tag=session,key=crypto.randomUUID(),body={key,id:project?.id,head:project?.head,token:project?.plan?.token,...data}
 const download=data.action==='export'
 task={key};$('busy').hidden=false;$('progress').textContent=download?'正在校验文件与生成指导书…':'正在处理…';$('send').disabled=true
 let failed=false
 const handle=e=>{
  if(tag===session&&['progress','stage','check'].includes(e.type))connection?.progress(e)
  if(e.type==='stage'||e.type==='progress'||e.type==='text')$('progress').textContent=e.title??e.value??('验证 '+e.done+' / '+e.total)
  if(tag!==session)return
  if(e.type==='project'){if(!project)tab(embedded?'vehicle':'model',false);active(e.project)}
  if(e.type==='answer'){if(project)notify(e.text);else $('answer').textContent=e.text}
  if(e.type==='error'){failed=true;if(e.project)active(e.project);else if(!project)$('answer').textContent=e.message;notify(e.message)}
  if(e.type==='track'){tabRun++;$('engine').value=e.courseMode||(data.mode==='mcu'?'mcu':'native');$('tune').disabled=engine();tab('sim',false);race.startCourse(e)}
  if(e.type==='frames')race.more(e.frames)
  if(e.type==='check'&&['single','mcu'].includes(e.report.name))race.finish()
  if(e.type==='check'&&project){rev().steps[e.report.name]=e.report;checkLabels();if(!e.report.ok)$('review').open=true}
 }
 try{
  const r=await fetch('api/'+(download?'export':'command'),{method:'POST',headers,body:JSON.stringify(body)})
  if(!r.ok)throw Error((await r.json()).error)
  if(download){
   const url=URL.createObjectURL(await r.blob()),link=document.createElement('a')
   link.href=url;link.download='XunGuang-V'+body.head+'.zip';link.click();setTimeout(()=>URL.revokeObjectURL(url),60000);return
  }
  const reader=r.body.pipeThrough(new TextDecoderStream()).getReader()
  let pending=''
  while(true){
   const {done,value}=await reader.read()
   if(done)break
   const lines=(pending+value).split('\n');pending=lines.pop()
   for(const line of lines)if(line)handle(JSON.parse(line))
  }
  if(session!==tag){notify('后台任务结束，可在最近项目查看记录。');if(!project)$('last').innerHTML=items((await list()).slice(0,3))}
 }catch(e){failed=true;notify(e.message)}
 finally{
  task=null;$('busy').hidden=true;$('send').disabled=false;race.finish()
  if(session===tag){connection?.render();if(!failed&&data.mode==='auto'&&embedded&&view==='sim')tab('vehicle')}
  if(failed&&data.text&&session===tag&&!$('prompt').value)$('prompt').value=data.text
 }
 return !failed&&session===tag
}
$('file').onchange=async e=>{
 const f=e.target.files[0];if(!f)return
 if(f.size>6500||!/\.(md|txt)$/i.test(f.name))return notify('请选择不超过 6 KB 的文字需求')
 const t=await f.text();$('prompt').value=($('prompt').value+'\n'+t).trim().slice(0,2600);e.target.value=''
 notify('内容已加入输入框。选择在线模型发送前请确认已脱敏。')
}
let composing=false
$('prompt').addEventListener('compositionstart',()=>composing=true)
$('prompt').addEventListener('compositionend',()=>composing=false)
$('prompt').onkeydown=e=>{
 if(e.key==='Enter'&&!e.shiftKey&&!e.isComposing&&!composing&&e.keyCode!==229){e.preventDefault();if(!e.repeat)$('composer').requestSubmit()}
}
$('composer').onsubmit=e=>{
 e.preventDefault()
 const text=$('prompt').value.trim();if(!text||task)return
 $('prompt').value=''
 send({action:'chat',text,provider:$('provider').value,auto:$('auto').value==='yes'})
}
window.addEventListener('unhandledrejection',e=>notify(e.reason?.message||'页面操作失败'))
if(embedded){
  document.querySelector('[data-tab=guide]').textContent='指导书'
  const {installVehicle}=await import('./vehicle.js')
  connection=installVehicle({$: $,esc,send,notify,theme,tab,home,project:()=>project,busy:()=>!!task})
  const {installTelemetry}=await import('./telemetry.js')
  telemetry=installTelemetry({project:()=>project,notify,onRules:()=>connection?.render()})
  $('vehicleTab').hidden=$('telemetryTab').hidden=false
  $('auto').value='no'
}
await home()
if(embedded)parent.postMessage({type:'xg:ready'},location.origin)
