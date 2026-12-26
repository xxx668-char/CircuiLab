import {deliverySummary,reviewOptions} from './review-status.js'
const $=selector=>document.querySelector(selector)
const tiers={basic:'基础库',extended:'扩展库',unassigned:'未分配'}
const statuses={pass:'通过',warn:'警告',fail:'失败'}
const mentorKinds={traceWidth:'width',clearance:'clearance',edgeClearance:'edge',viaDrill:'via',annularRing:'via',collision:'collision'}

export function setupDelivery({api,esc,safe,toast,getProjectId,onOpenFolder,onVerificationUpdate,onDfmUpdate,onMentor}){
  const modal=$('#deliveryModal'),report=$('#dfmReport'),history=$('#packHistory')
  const detail=$('#packDetail'),status=$('#packStatus'),run=$('#runDfm'),generate=$('#exportPack')
  const native=$('#includeNativeGerber'),step=$('#includeStep3D')
  let session=0,packs=[],route,projectId,review
  const notice=$('#deliveryReview')
  function showOptions(){
    generate.textContent=native.checked?'生成本地交付包':step.checked?'导出装配资料':'导出诊断清单'
  }
  native.onchange=step.onchange=showOptions
  function updateReview(value){
    review=value
    notice.innerHTML=deliverySummary(review,esc)
    native.disabled=!!review?.managed&&review.status!=='matched'
    step.disabled=!!review?.managed&&!review.canStep
    if(native.disabled)native.checked=false
    if(step.disabled)step.checked=false
    showOptions()
  }
  const badge=(state,text)=>'<span class="dfm-badge '+esc(state)+'">'+esc(text)+'</span>'
  function renderDfm({score,summary,passed,checks,bomAnalysis:b}){
    const state=!passed?'fail':summary.warn?'warn':'pass'
    report.innerHTML='<div class="dfm-summary">'+badge(state,score+' / 100')+
      '<strong>'+(!passed?'未通过':summary.warn?'通过，需复核':'检查通过')+'</strong>'+
      '<span>通过 '+summary.pass+' · 警告 '+summary.warn+' · 失败 '+summary.fail+'</span></div>'+
      '<ul class="dfm-checks">'+checks.map(c=>'<li>'+badge(c.status,statuses[c.status])+
        '<b>'+esc(c.label)+'</b><span>'+esc(c.detail)+'</span>'+
        (mentorKinds[c.id]&&c.status!=='pass'?'<button data-mentor-kind="'+mentorKinds[c.id]+'">导师解读</button>':'')+'</li>').join('')+'</ul>'+
      '<h4>BOM 基础库分类</h4><p>基础库 '+b.basicCount+' · 扩展库 '+b.extendedCount+' · 未分配 '+b.unassignedCount+'</p>'+
      '<div class="dfm-bom"><table><thead><tr><th>位号</th><th>料号</th><th>值</th><th>封装</th><th>分类</th><th>替换建议</th></tr></thead><tbody>'+
      b.items.map(i=>'<tr><td>'+esc(i.designators.join(', '))+'</td><td>'+esc(i.part||'—')+'</td><td>'+esc(i.value||'—')+
        '</td><td>'+esc(i.footprint||'—')+'</td><td>'+esc(tiers[i.tier])+'</td><td>'+esc(i.suggestion||'—')+'</td></tr>').join('')+
      '</tbody></table></div><p>按本地规则与静态料号表估算，投产前请复核原生 DRC、封装与库存。</p>'
  }
  report.onclick=e=>{
    const kind=e.target.closest('[data-mentor-kind]')?.dataset.mentorKind
    if(!kind)return
    if(getProjectId()!==projectId)return toast('工程已切换，请重新打开交付面板')
    modal.close()
    onMentor(kind)
  }
  function showPack(index){
    const pack=packs[index]
    if(!pack)return
    const files=[...pack.files,{name:'manifest.json',sha256:pack.manifestSha256}]
    detail.innerHTML=deliverySummary(pack.review,esc)+'<h4 class="mono">'+esc(pack.packId)+'</h4>'+
      '<div class="pack-files"><div>文件<span>SHA-256</span></div>'+files.map(file=>
        '<div>'+esc(file.name)+'<code title="'+esc(file.sha256)+'">'+esc(file.sha256?.slice(0,12)||'—')+'</code></div>').join('')+'</div>'+
      (pack.nativeGerber?'<details><summary>Gerber / 钻孔 · '+pack.gerberFiles.length+' 个文件</summary>'+
        pack.gerberFiles.map(name=>'<div>'+esc(name)+'</div>').join('')+'</details>':'')+
      (pack.nativeNote?'<p>'+esc(pack.nativeNote)+'</p>':'')+
      '<button id="openPack">打开交付目录</button>'
    $('#openPack').onclick=safe(async()=>{
      const token=session
      try{
        const result=await onOpenFolder(pack.exportDir)
        if(token===session&&!result?.opened)status.textContent=pack.exportDir
      }catch(e){if(token===session)status.textContent=e.message}
    })
    for(const button of history.querySelectorAll('button'))button.setAttribute('aria-pressed',+button.dataset.pack===index)
  }
  function showHistory(list){
    packs=list
    history.innerHTML=list.map((p,i)=>'<button data-pack="'+i+'"><code>'+esc(p.packId)+'</code><span>DFM '+
      esc(p.dfmSummary?.score??p.dfm?.score)+' · '+(p.nativeGerber?'含 Gerber':'本地清单')+(p.step3D?' · Board_3D.step':'')+'</span></button>').join('')||'暂无交付包'
    showPack(0)
  }
  history.onclick=e=>{
    const index=e.target.closest('[data-pack]')?.dataset.pack
    if(index!=null){status.textContent='';showPack(+index)}
  }
  async function check(){
    const token=session
    const id=projectId
    generate.disabled=run.disabled=true
    report.textContent='正在检查最新板图…'
    try{
      const data=await api(route+'dfm',{})
      if(token!==session||getProjectId()!==id)return
      updateReview(data.review)
      generate.disabled=false
      onVerificationUpdate?.(data.verification,id,data.revision)
      onDfmUpdate?.(data)
      if(token===session)renderDfm(data)
    }catch(e){if(token===session)report.textContent=e.message}
    finally{if(token===session)run.disabled=false}
  }
  run.onclick=safe(check)
  generate.onclick=safe(async()=>{
    const token=session
    const id=projectId
    if(getProjectId()!==id)return toast('工程已切换，请重新打开交付面板')
    generate.disabled=run.disabled=native.disabled=step.disabled=true
    status.textContent='正在生成交付包…'
    try{
      const pack=await api(route+'export',{includeNativeGerber:native.checked,includeStep3D:step.checked,...reviewOptions(review)})
      if(token!==session||getProjectId()!==id)return
      onVerificationUpdate?.(pack.verification,id,pack.revision)
      onDfmUpdate?.(pack.dfm)
      if(token!==session)return
      showHistory([pack,...packs])
      renderDfm(pack.dfm)
      status.textContent='已保存至当前工程 exports/ 目录'
    }catch(e){if(token===session)status.textContent=e.message}
    finally{if(token===session){generate.disabled=run.disabled=false;updateReview(review)}}
  })
  $('#closeDelivery').onclick=()=>modal.close()
  modal.onclose=()=>session++
  $('#deliveryBtn').onclick=safe(async()=>{
    const id=getProjectId()
    if(!id||id==='large-150')return toast('请先打开真实本地工程再进行 DFM 体检与交付导出')
    const token=++session
    projectId=id
    route='projects/'+id+'/'
    const latest=$('#revSelect option:last-child')?.value
    $('#deliveryBoard').textContent=[$('#boardTitle').textContent,latest].filter(Boolean).join(' · ')
    packs=[]
    status.textContent=detail.textContent=''
    history.textContent='正在读取交付记录…'
    generate.disabled=true
    review=null
    notice.textContent=''
    native.disabled=step.disabled=true
    modal.showModal()
    check()
    try{
      const list=await api(route+'exports')
      if(token===session&&!packs.length)showHistory(list)
    }catch(e){if(token===session)history.textContent=e.message}

  })
}
