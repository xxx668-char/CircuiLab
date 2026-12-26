import {consultText} from './live-consult.js'
import {icon} from './art.js'

const categories={
  width:'线宽',clearance:'铜间距',edge:'板边距离',via:'过孔',
  collision:'器件重叠',decoupling:'去耦布局',reroute:'局部重布'
}
const statuses={pending:'原生 DRC 待验证',passed:'原生 DRC 通过',failed:'原生验证失败',stale:'检查凭证失效',undone:'已撤销修复'}
const stages={inspect:'检查',preview:'预览',apply:'保存副本',verify:'补验',undo:'撤销',report:'报告',cancel:'取消预览'}
const diagnosticCodes=new Set(['TOOL_MISSING','PROJECT_MISSING','PROJECT_AMBIGUOUS','PROJECT_MISMATCH','CHECK_PASSED',
  'RULES_MISSING','RULES_INVALID','INPUT_CHANGED','CHECK_INCOMPLETE','CHECK_FAILED','CHECK_ERROR','VERSION_MISSING'])
const allowed=(map,key)=>Object.hasOwn(map,key)?map[key]:'待核对'
const number=value=>Number.isFinite(value)?String(+value.toFixed(5)):'—'
const $=selector=>document.querySelector(selector)

// Only locally defined labels cross the feedback boundary. Server messages,
// object references, paths, source hashes and model text are never included.
export function mentorFeedback({version,format},kind,status,stage,revision){
  const v=/^\d+\.\d+\.\d+(?:-(?:alpha|beta|rc)\.?\d+)?$/i.test(version)?version:'未知版本'
  const rows=['CircuiLab '+v,allowed({kicad:'KiCad',jlceda:'嘉立创专业版'},format),allowed(categories,kind)]
  if(stage)rows.push(allowed(stages,stage)+'未完成')
  if(['pending','passed','failed'].includes(status)){
    const passed=revision?.local?.after?.passed
    if(typeof passed==='boolean')rows.push(passed?'本地 DFM 通过':'本地 DFM 仍有问题')
    const code=revision?.native?.code
    if(diagnosticCodes.has(code))rows.push(code)
  }
  rows.push(status?allowed(statuses,status):'尚未生成副本')
  return rows.join(' · ')
}

export function setupMentor({api,esc,toast,getProjectId,boardHash,renderer,openFolder,showBoard,getProfile}){
  const drawer=$('#mentorDrawer'),body=$('#mentorBody'),notice=$('#mentorNotice')
  const entry=$('#mentorBtn'),refresh=$('#mentorRefresh')
  let session
  const current=s=>s===session&&s.projectId===getProjectId()
  const post=(s,path,data)=>api('mentor/'+path,{projectId:s.projectId,...data})

  function discard(s,preview=s.preview){
    if(preview)post(s,'cancel',{previewId:preview.previewId}).catch(()=>{})
  }
  function close(){
    if(!session)return
    session.ask?.abort()
    if(session.busy!=='apply'&&session.busy!=='cancel')discard(session)
    session=null
    body.inert=refresh.disabled=false
    drawer.hidden=true
    body.replaceChildren()
    entry.setAttribute('aria-expanded','false')
    renderer.clearLocation()
  }
  function message(text,bad=false){
    notice.classList.toggle('is-error',bad)
    notice.textContent=text
  }
  async function run(s,action,data={}){
    if(!current(s)||s.busy)return
    s.ask?.abort()
    s.busy=action
    body.inert=refresh.disabled=true
    message(allowed(stages,action)+'中…')
    try{
      const result=await post(s,action,data)
      if(!current(s)){
        if(action==='preview')discard(s,result)
        return
      }
      message('')
      s.failed=null
      return result
    }catch(e){
      if(current(s)){
        s.failed=action
        message(e.message,true)
      }
    }finally{
      s.busy=null
      if(current(s))body.inert=refresh.disabled=false
    }
  }
  async function open(kind){
    const projectId=getProjectId()
    if(!projectId)return toast('请先打开本地工程')
    close()
    const s=session={projectId}
    drawer.hidden=false
    entry.setAttribute('aria-expanded','true')
    showBoard()
    const data=await run(s,'inspect')
    if(!data||!current(s))return
    s.data=data
    s.mismatch=boardHash()&&boardHash()!==data.sourceHash
    const index=data.findings.findIndex(f=>f.kind===kind)
    if(data.warning)message(data.warning,true)
    else if(index<0&&kind)message('这项 DFM 指标没有可单独定位的图元，请核对工程规则。')
    select(s,index<0&&!kind?0:index)
  }
  function locate(s){
    if(s.mismatch)return message('板图与检查版本不符，请重新打开工程。',true)
    if(!renderer.locateObject(s.finding.target)){
      s.mismatch=true
      message('未能匹配原图图元，请重新打开工程。',true)
    }
  }
  function select(s,index,focus=true){
    s.finding=s.data.findings[index]
    s.index=index
    s.revision=s.preview=null
    if(focus&&s.finding)locate(s)
    render(s)
  }
  function difference(changes){
    return '<div class="mentor-diff">'+changes.map(row=>
      '<div><b>'+esc(row.label)+'</b><dl><dt>原图</dt><dd>'+esc(row.before)+'</dd>'+
      '<dt>修改后</dt><dd>'+esc(row.after)+'</dd></dl></div>'
    ).join('')+'</div>'
  }
  function issues(s){
    const {findings}=s.data,f=s.finding
    if(!f)return '<div class="mentor-empty"><b>'+(s.data.warning?'本次未完成检查':'未发现可定位的同类问题')+'</b><p>本地预审仅覆盖部分几何和布局问题。交付前仍需原生 DRC 和人工复核。</p></div>'+
      (findings.length?'<button id="mentorAll">查看其他问题</button>':'')
    const {target:t}=f
    const label=({track:'线段',component:'器件',via:'过孔'})[t.type]+' '+(t.index+1)
    const name=[t.ref,t.net,t.layer,label].filter(Boolean).join(' · ')
    return '<label class="mentor-select">选择问题<select id="mentorIssue">'+findings.map((row,i)=>
      '<option value="'+i+'"'+(i===s.index?' selected':'')+'>'+(i+1)+' · '+esc(row.title)+'</option>').join('')+
      '</select></label><div class="mentor-card">'+
      '<div class="mentor-metrics"><div>实测<b>'+number(f.actual)+' <small>'+esc(f.unit)+'</small></b></div>'+
      '<div>复核目标<b>'+number(f.required)+' <small>'+esc(f.unit)+'</small></b></div></div>'+
      '<div class="mentor-row"><strong>'+esc(name)+'</strong>'+
      '<button id="mentorLocate">'+icon('K')+'定位</button></div>'+
      '<div class="mentor-lesson"><b>为什么要检查</b><p>'+esc(f.reason)+'</p>'+
      '<b>依据与适用条件</b><p>'+esc(f.rule)+'</p>'+
      '<b>建议做法</b><p>'+esc(f.advice)+'</p></div></div>'+
      (f.repairable&&!s.mismatch?'<button class="primary" id="mentorPreview">'+icon('diff')+'预览修复差异</button>':
        '<p class="mentor-note">'+esc(s.mismatch?'请重新打开原图再复核。':f.blockedReason||'需手工复核，已停用自动修改。')+'</p>')+
      '<details class="mentor-ask"><summary>向 AI 追问</summary><p>选择问题才会调用当前模型。仅发送问题类别和下方提问，不带工程数据。模型建议仅供参考。</p>'+
      '<div class="mentor-row"><button data-question>如何手工复核？</button><button data-question>修复后还要检查什么？</button>'+
      '<button id="mentorStop" hidden>停止回复</button></div><div id="mentorAnswer" role="status"></div></details>'
  }
  function preview(s){
    return '<div class="mentor-row"><h4>'+esc(s.finding.title)+'</h4><small>修复预览 · '+esc(s.preview.changes.length)+' 项改动</small></div>'+
      difference(s.preview.changes)+
      '<p class="mentor-note">仅保存以上改动到独立副本，画布仍显示原图。保存后需核对原生 DRC。</p>'+
      '<div class="mentor-row"><button id="mentorCancel">取消</button>'+
      '<button class="primary" id="mentorApply">确认并保存副本</button></div>'
  }
  function history(s){
    const r=s.revision
    if(!r)return '<p>确认修复后，独立副本和检查记录会保存在本机。</p>'
    const canVerify=['pending','failed'].includes(r.status)
    const canUndo=['pending','passed','failed'].includes(r.status)
    return '<label class="mentor-select">选择副本<select id="mentorRevision">'+s.data.revisions.map((v,i)=>
      '<option value="'+i+'"'+(v===r?' selected':'')+'>'+esc(new Date(v.createdAt).toLocaleString())+' · '+allowed(categories,v.kind)+'</option>').join('')+
      '</select></label><div class="mentor-card"><b id="mentorStatus" data-status="'+esc(r.status)+'">'+allowed(statuses,r.status)+'</b>'+
      '<p>'+esc(r.message)+'</p>'+
      (canUndo&&r.local?'<p class="mentor-local">本地 DFM '+(r.local.after.passed?'通过':'未通过')+' · 失败项 '+number(r.local.before.fail)+' → '+number(r.local.after.fail)+'</p>':'')+
      (r.native?.toolVersion?'<p>工具版本 '+esc(r.native.toolVersion)+' · 违规 '+number(r.native.drcCount)+' · 未连接 '+number(r.native.unconnected)+'</p>':'')+
      '<small>制造与实物验证需另行完成。画布仍显示原图。</small></div>'+
      '<h4>'+(r.status==='undone'?'已撤销的改动':'副本与原图差异')+'</h4>'+difference(r.changes)+
      (canVerify&&r.canRepour&&r.status!=='passed'?
        '<p class="mentor-note">改线或移动器件后，旧铺铜可能仍占用原位置。重铺只更新副本内的铜区填充，通过原生检查后才保存。</p>'+
        '<button class="primary" id="mentorRepour">重铺铜并补验原生 DRC</button>':'')+
      (canVerify?'<button id="mentorVerify" class="'+(r.canRepour?'':'primary')+'">在副本上补验原生 DRC</button>':'')+
      '<div class="mentor-row">'+(r.directory?'<button id="mentorFolder">'+icon('folder')+'打开副本目录</button>':'')+
      '<button id="mentorReport">'+icon('file')+'导出学习报告</button></div>'+
      (canUndo?'<details><summary>撤销修复</summary><p>将这份副本的板图恢复到修改前。原图和其他副本均不受影响。</p>'+
        '<button id="mentorUndo">确认恢复副本</button></details>':'')
  }
  function render(s){
    s.ask?.abort()
    const d=s.data
    body.innerHTML=(s.preview?preview(s):
      '<div class="mentor-tabs"><button id="mentorIssues" aria-pressed="'+!s.history+'">原图问题 · '+d.findings.length+'</button>'+
      '<button id="mentorHistory" aria-pressed="'+!!s.history+'">修复副本 · '+d.revisions.length+'</button></div>'+
      (s.history?history(s):issues(s)))+
      '<div class="mentor-end"><button id="mentorFeedback">预览脱敏反馈</button><small>仅本机生成</small></div>'+
      '<div id="mentorShare" hidden><p>仅复制以下摘要。由你决定是否分享。</p><pre></pre>'+
      '<div class="mentor-row"><button id="mentorCopy">复制摘要</button><button id="mentorDismiss">取消</button></div></div>'
    body.scrollTop=0
  }
  async function ask(s,question){
    const profile=getProfile()
    if(!profile)return message('请先在模型设置中启用供应商，仍可使用本地检查与修复。')
    const controller=s.ask=new AbortController(),answer=$('#mentorAnswer'),stop=$('#mentorStop')
    const buttons=body.querySelectorAll('[data-question]')
    stop.hidden=false
    buttons.forEach(b=>b.disabled=true)
    answer.textContent='正在思考…'
    let text=''
    try{
      await consultText({
        settings:{profileId:profile.id,mentor:{kind:s.finding.kind,question:question==='如何手工复核？'?'review':'after'}},
        signal:controller.signal,onText:chunk=>{text+=chunk;answer.textContent=text}
      })
    }catch(e){answer.textContent=controller.signal.aborted?'已停止回复':e.message}
    finally{stop.hidden=true;buttons.forEach(b=>b.disabled=false)}
  }
  entry.onclick=()=>drawer.hidden?open():close()
  refresh.onclick=()=>open()
  $('#mentorClose').onclick=close
  // Keep the user's usual rails intact, and restore them when leaving this tool.
  document.addEventListener('click',e=>{
    if(session&&e.target.closest('#rail [data-nav],#aiBtn,#reviewRailBtn,#focusCanvasBtn,#localEditBtn,#diffBtn,#pipelineStepper button,#viewTabs button,#canvasDock [data-tool],#rotateBtn,#rollbackBtn'))close()
  },true)
  document.addEventListener('keydown',e=>{
    if(!session||e.isComposing||e.target.closest('input,textarea,select,[contenteditable]')||document.querySelector('dialog[open]'))return
    if(e.key==='Escape'||e.key==='\\'||e.altKey&&e.key==='3'||!e.altKey&&!e.ctrlKey&&!e.metaKey&&/^[DBWGR]$/i.test(e.key))close()
  },true)
  body.onchange=e=>{
    const s=session
    if(!s||s.busy)return
    message('')
    if(e.target.id==='mentorIssue')select(s,+e.target.value)
    else if(e.target.id==='mentorRevision'){
      s.revision=s.data.revisions[+e.target.value]
      render(s)
    }
  }
  body.onclick=async e=>{
    const button=e.target.closest('button'),s=session
    if(!s||s.busy||!button)return
    const id=button.id,r=s.revision,d=s.data
    if(button.hasAttribute('data-question'))return ask(s,button.textContent)
    if(id==='mentorStop')return s.ask?.abort()
    if(id==='mentorFeedback'){
      const share=$('#mentorShare')
      share.querySelector('pre').textContent=mentorFeedback(d,s.history?r?.kind:s.finding?.kind,r?.status,s.failed,r)
      share.hidden=false
      share.scrollIntoView({block:'nearest'})
      return
    }
    if(id==='mentorDismiss'){ $('#mentorShare').hidden=true;return }
    if(id==='mentorCopy'){
      const summary=$('#mentorShare pre').textContent
      try{await navigator.clipboard.writeText(summary);toast('已复制摘要')}
      catch{toast('无法访问剪贴板，请手动复制摘要')}
      return
    }
    message('')
    if(id==='mentorAll')return select(s,0)
    if(id==='mentorLocate'){locate(s);return}
    if(id==='mentorFolder')return openFolder(r.directory).catch(e=>message(e.message,true))
    if(id==='mentorIssues'){s.history=false;select(s,s.index);return}
    if(id==='mentorHistory'){
      renderer.clearLocation()
      s.history=true
      s.revision=d.revisions[0]
    }else if(id==='mentorPreview'){
      const p=await run(s,'preview',{sourceHash:d.sourceHash,findingId:s.finding.id})
      if(!p||!current(s))return
      s.preview=p
    }else if(id==='mentorCancel'){
      await run(s,'cancel',{previewId:s.preview.previewId})
      if(!current(s))return
      s.preview=null
    }else if(id==='mentorReport'){
      const report=await run(s,'report',{revisionId:r.revisionId})
      if(!report||!current(s))return
      const a=document.createElement('a')
      a.href=URL.createObjectURL(new Blob([JSON.stringify(report,null,2)],{type:'application/json'}))
      a.download='CircuiLab-Mentor.json'
      a.click()
      setTimeout(()=>URL.revokeObjectURL(a.href),1000)
      return
    }else{
      const action={mentorApply:'apply',mentorUndo:'undo',mentorVerify:'verify',mentorRepour:'verify'}[id]
      if(!action)return
      const result=await run(s,action,s.preview?{previewId:s.preview.previewId}:{revisionId:r.revisionId,repour:id==='mentorRepour'})
      if(!current(s))return
      if(!result){
        if(action==='apply'){s.preview=null;render(s)}
        return
      }
      if(action==='apply')d.revisions.unshift(result)
      else d.revisions[d.revisions.indexOf(r)]=result
      s.preview=null
      s.history=true
      s.revision=result
      renderer.clearLocation()
    }
    render(s)
  }
  return {open,close}
}
