import {icon} from './art.js'

const $=s=>document.querySelector(s),all=s=>[...document.querySelectorAll(s)]
const groups={'cli-account':'账号直连',api:'官方 API',relay:'中转站 / 聚合',custom:'自定义'}
const category=p=>p.id==='custom'?'custom':p.group
const key='providerProfiles',routingKey='providerRoleRouting'
const glyph=p=>'<span class="vendor-icon '+p.group+'">'+icon(p.group==='cli-account'?'terminal':p.group==='api'?'ai':'link')+'</span>'
const defaults=p=>({id:crypto.randomUUID(),provider:p.id,label:p.name,group:p.group,model:p.model,
  baseUrl:p.baseUrl,apiKey:'',fetchedModels:[],lastLatencyMs:null,active:false})
const request=({id,provider,baseUrl,apiKey,model})=> ({profileId:id,provider,baseUrl,apiKey,model})
const sameConnection=(a,b)=>a.provider===b.provider&&a.baseUrl===b.baseUrl&&a.apiKey===b.apiKey

export function fillModelSelectors(providerSelect,modelSelect,profiles){
  const active=profiles.find(p=>p.active)
  function fill(select,items,value){
    const unchanged=select.options.length===items.length&&items.every(({id,text},i)=>
      select.options[i].value===id&&select.options[i].text===text)
    if(!unchanged)select.replaceChildren(...items.map(({id,text})=>new Option(text,id)))
    if(select.value!==value)select.value=value
    select.title=select.selectedOptions[0]?.text||''
  }
  fill(providerSelect,[{id:'',text:'本地几何检查'},...profiles.map(p=>({id:p.id,text:p.label}))],active?.id||'')
  modelSelect.hidden=!active
  const models=[...(active?.models||[])]
  if(active?.model&&!models.some(item=>item.id===active.model))models.push({id:active.model,text:active.model})
  if(active?.allowCustom)models.push({id:'',text:'自定义模型 ID…'})
  fill(modelSelect,models,active?.model||'')
}

export function setupProviders({presets,initialStore,api,esc,safe,toast,refresh,onModelChange}){
  const preset=id=>presets.find(p=>p.id===id)
  const failedTests=new Set()
  const modal=$('#addProviderModal'),form=$('#providerForm'),feedback=$('#providerFeedback')
  const label=$('#profileLabel'),url=$('#profileUrl'),secret=$('#profileKey')
  const model=$('#profileModel'),custom=$('#customModel'),fetchButton=$('#fetchModels')
  const list=$('#providers'),services=all('select.service')
  const roles=[
    ['plannerProfileId',$('#rolePlanner'),'跟随当前启用供应商'],
    ['fastProfileId',$('#roleFast'),'跟随主力模型'],
    ['fallbackProfileId',$('#roleFallback'),'不启用自动切换']
  ]
  const tabs=all('.settings-tabs button')
  function show(tab){
    for(const button of tabs){
      button.setAttribute('aria-selected',String(button===tab))
      $('#'+button.getAttribute('aria-controls')).hidden=button!==tab
    }
    if(tab===tabs[2])refresh()
  }
  tabs.forEach((tab,i)=>{
    tab.onclick=()=>show(tab)
    tab.onkeydown=e=>{
      if(!['ArrowLeft','ArrowRight'].includes(e.key))return
      const next=tabs[(i+(e.key==='ArrowRight'?1:-1)+tabs.length)%tabs.length]
      next.focus()
      show(next)
    }
  })
  $('#refreshEda').onclick=refresh

  function readLocal(name){
    try{return JSON.parse(localStorage.getItem(name))}
    catch{toast('供应商配置读取失败，请重新配置')}
  }
  function localProfiles(saved){
    if(Array.isArray(saved))return saved.filter(row=>row?.id&&preset(row.provider)&&
      typeof row.label==='string'&&typeof row.model==='string'&&Array.isArray(row.fetchedModels??[]))
      .map(row=>({...row,fetchedModels:row.fetchedModels??[]}))
    if(saved!==null)return []
    const rows=presets.filter(p=>p.group==='cli-account'&&p.available)
      .map(p=>({...defaults(p),label:p.name.split('（')[0]}))
    if(rows.length)rows[0].active=true
    return rows
  }
  const stored=initialStore?.updatedAt!=null
  const previous=stored?null:readLocal(key)
  let profiles=stored?initialStore.profiles:localProfiles(previous)
  const find=id=>profiles.find(p=>p.id===id)
  function prune(routing){
    return Object.fromEntries(roles.map(([name])=>[name,find(routing?.[name])?.id||'']))
  }
  let roleRouting=prune(stored?initialStore.roleRouting:readLocal(routingKey))
  let pending=Promise.resolve(!!initialStore)
  function persist(sync=true){
    try{
      localStorage.setItem(key,JSON.stringify(profiles.map(p=>({...p,hasKey:!!(p.apiKey||p.hasKey),apiKey:''}))))
      localStorage.setItem(routingKey,JSON.stringify(roleRouting))
    }catch{toast('浏览器未能缓存供应商配置')}
    if(!sync)return
    if(!initialStore){
      toast('本机配置读取失败，密钥仅在当前页面有效')
      return pending
    }
    // Serialize immutable snapshots so a slow earlier PUT cannot undo a later edit.
    const payload={profiles,roleRouting}
    pending=pending.then(async()=>{
      await api('providers/store',payload,'PUT')
      return true
    }).catch(error=>{
      toast('供应商配置未同步至本机数据目录：'+error.message)
      return false
    })
    return pending
  }
  if(initialStore)persist(!stored&&(profiles.length>0||Array.isArray(previous)))
  function commit(next){
    const countChanged=next.length!==profiles.length||next.some((p,i)=>p.group!==profiles[i].group)
    profiles=next
    roleRouting=prune(roleRouting)
    const saved=persist()
    render()
    if(countChanged)refresh()
    return saved
  }
  function update(id,changes){
    return commit(profiles.map(p=>p.id===id?{...p,...changes}:p))
  }
  function activate(id){
    return commit(profiles.map(p=>({...p,active:p.id===id})))
  }
  for(const select of services)select.onchange=safe(()=>activate(select.value))
  for(const [name,select] of roles)select.onchange=safe(()=>{
    roleRouting={...roleRouting,[name]:select.value}
    select.title=select.selectedOptions[0].text
    return persist()
  })
  window.addEventListener('storage',e=>{
    if(e.key===key||e.key===routingKey){
      profiles=localProfiles(readLocal(key))
      roleRouting=prune(readLocal(routingKey))
      render()
      refresh()
    }
  })

  function modelList(p){
    const vendor=preset(p.provider),labels=vendor.modelLabels||{}
    const ids=new Set([...vendor.models,...p.fetchedModels])
    return {allowCustom:true,items:[...ids].map(id=>{
      const text=labels[id]?labels[id]+' ('+id+')':id
      return {id,text}
    })}
  }
  function options(p,selected,includeCurrent=false){
    const {allowCustom,items}=modelList(p)
    if(includeCurrent&&selected&&!items.some(item=>item.id===selected))items.push({id:selected,text:selected})
    return items.map(({id,text})=>{
      return '<option value="'+esc(id)+'" '+(id===selected?'selected':'')+'>'+esc(text)+'</option>'
    }).join('')+(allowCustom?
      '<option value="" '+(!items.some(item=>item.id===selected)?'selected':'')+'>自定义模型 ID…</option>':'')
  }
  function listProfiles(){
    return profiles.map(p=>{
      const {id,label,provider,model,group,active}=p
      const {items,allowCustom}=modelList(p)
      return {id,label,provider,model,group,active,models:items,allowCustom}
    })
  }
  function setProfileModel(id,modelId){
    if(modelId)return update(id,{model:modelId,lastLatencyMs:null})
    const row=find(id)
    if(row){render();openEditor(row,true)}
  }
  function card(p){
    const vendor=preset(p.provider),cli=p.group==='cli-account'
    const tested=Number.isFinite(p.lastLatencyMs)
    const failed=!tested&&failedTests.has(p.id+'|'+p.model)
    const speed=tested?' measured':failed?' slow':''
    const latencyText=tested?'良好 · '+p.lastLatencyMs+' ms':failed?'连接失败':'未测'
    const speedTitle=tested?(cli?'连接良好（CLI 含本地进程拉起与思考推理耗时）':'连接良好'):
      failed?'上次连接测试失败，请检查账号、网络或密钥':''
    const masked=cli?'CLI 账号免 Key':(p.apiKey||p.hasKey)?'sk-••••':'无需密钥'
    const action=(name,text,disabled=false)=>'<button data-action="'+name+'" '+(disabled?'disabled':'')+'>'+text+'</button>'
    return '<article class="provider-card'+(p.active?' is-active':'')+'" data-profile="'+esc(p.id)+'" data-provider="'+vendor.id+'">'+
      '<div class="profile-heading">'+glyph(vendor)+'<strong>'+esc(p.label)+'</strong>'+
      '<span class="group-tag">'+groups[category(vendor)]+' · '+vendor.id+'</span>'+
      '<span class="profile-status"><b class="dot"></b>'+(p.active?'使用中':'备用')+'</span>'+
      '<span class="masked">'+masked+'</span></div>'+
      '<div class="profile-controls"><select class="model" aria-label="'+esc(p.label)+' 模型">'+options(p,p.model,true)+'</select>'+
      '<span class="latency'+speed+'"'+(speedTitle?' title="'+esc(speedTitle)+'"':'')+'>'+icon('pulse')+latencyText+'</span>'+
      '<div class="profile-actions">'+action('activate','启用',p.active)+action('test','测试')+
      action('fetch','拉取模型',!vendor.supportsFetchModels)+action('edit','编辑')+action('copy','复制')+action('delete','删除')+
      '</div></div></article>'
  }
  const detected=$('#detectedCli')
  if(detected)detected.onclick=safe(e=>{
    const id=e.target.closest('button[data-quick-add]')?.dataset.quickAdd
    const p=id&&preset(id)
    if(!p||profiles.some(row=>row.provider===p.id))return
    const row={...defaults(p),label:p.name.split('（')[0],active:!profiles.length}
    commit([row,...profiles])
    toast('已添加 '+row.label)
  })
  function render(){
    $('#profileCount').textContent=profiles.length
    if(detected){
      const missing=presets.filter(p=>p.group==='cli-account'&&p.available&&!profiles.some(row=>row.provider===p.id))
      detected.hidden=!missing.length
      detected.innerHTML=missing.map(p=>'<div class="cli-detected panel"><span>检测到本机可用 <strong>'+esc(p.name)+'</strong></span>'+
        '<button class="primary" data-quick-add="'+esc(p.id)+'">'+icon('plus')+'一键添加到供应商</button></div>').join('')
    }
    list.innerHTML=profiles.length?profiles.map(card).join(''):
      '<div class="empty panel">'+icon('layers')+'<strong>尚未配置供应商</strong>点击「+ 添加供应商」连接账号或 API，也可以继续使用本地几何检查。</div>'
    function fill(select,placeholder,value){
      select.replaceChildren(new Option(placeholder,''),...profiles.map(p=>new Option(p.label+' · '+p.model,p.id)))
      select.value=value
      select.title=select.selectedOptions[0].text
    }
    const active=profiles.find(p=>p.active)?.id||''
    for(const select of services)fill(select,'本地几何检查',active)
    for(const [name,select,placeholder] of roles)fill(select,placeholder,roleRouting[name])
    onModelChange?.()
  }
  list.onchange=safe(e=>{
    const select=e.target.closest('.model')
    if(!select)return
    const p=find(select.closest('article').dataset.profile)
    return setProfileModel(p.id,select.value)
  })
  list.onclick=safe(async e=>{
    const button=e.target.closest('button[data-action]')
    if(!button)return
    const p=find(button.closest('article').dataset.profile)
    const action=button.dataset.action
    if(action==='activate')return activate(p.id)
    if(action==='edit')return openEditor(p)
    if(action==='copy')return commit([...profiles,{...p,apiKey:'',hasKey:false,id:crypto.randomUUID(),label:p.label.slice(0,75)+' · 副本',active:false,lastLatencyMs:null}])
    if(action==='delete'){
      if(!confirm('删除「'+p.label+'」及其本地配置？'))return
      return commit(profiles.filter(row=>row.id!==p.id))
    }
    const test=action==='test',original=button.textContent,testKey=p.id+'|'+p.model
    button.disabled=true
    button.textContent=test?'测试中…':'拉取中…'
    const current=()=>find(p.id)&&sameConnection(find(p.id),p)&&find(p.id).model===p.model
    try{
      const result=await api(test?'llm/test':'llm/models',request(p))
      if(!current())return
      if(test){
        failedTests.delete(testKey)
        update(p.id,{lastLatencyMs:result.latencyMs})
      }else{
        update(p.id,{fetchedModels:result})
        toast('已载入 '+result.length+' 个模型')
      }
    }catch(error){
      if(test&&current()){
        failedTests.add(testKey)
        update(p.id,{lastLatencyMs:null})
      }
      throw error
    }finally{
      button.disabled=false
      button.textContent=original
    }
  })

  let draft,editing,filter,revision=0
  const search=$('#presetSearch'),filters=$('#presetFilters'),picker=$('#presetList')
  function filterPresets(){
    for(const el of filters.children)el.setAttribute('aria-pressed',String(el.dataset.filter===filter))
    const term=search.value.trim().toLowerCase()
    picker.innerHTML=presets.filter(p=>(!filter||category(p)===filter)&&
      [p.name,p.id,p.baseUrl].some(v=>v.toLowerCase().includes(term))).map(p=>
        '<button data-preset="'+p.id+'" aria-pressed="'+(draft.provider===p.id)+'">'+glyph(p)+'<span>'+esc(p.name)+
        '<small>'+esc(p.baseUrl||(p.group==='cli-account'?(p.available?'已检测到 CLI':'未检测到 CLI'):'OpenAI compatible'))+'</small></span></button>'
      ).join('')||'<p class="empty">未找到匹配的供应商</p>'
  }
  filters.innerHTML=Object.entries({'':'全部',...groups}).map(([id,name])=>'<button data-filter="'+id+'">'+name+'</button>').join('')
  filters.onclick=e=>{
    const target=e.target.closest('button')
    if(target){filter=target.dataset.filter;filterPresets()}
  }
  search.oninput=filterPresets
  picker.onclick=e=>{
    const id=e.target.closest('button')?.dataset.preset
    if(id&&id!==draft.provider)populate(defaults(preset(id)))
  }
  function showCustom(){
    custom.parentElement.hidden=!!model.value
    custom.required=!model.value
  }
  model.onchange=()=>{showCustom();if(!model.value)custom.focus()}
  function fillModels(value){
    model.innerHTML=options(draft,value)
    custom.value=model.value?'':value
    showCustom()
  }
  function populate(row){
    draft={...row}
    const p=preset(row.provider),cli=p.group==='cli-account'
    label.value=row.label
    url.value=row.baseUrl
    secret.value=row.apiKey
    url.parentElement.hidden=secret.parentElement.hidden=cli
    url.required=!cli
    secret.required=p.requiresKey&&!row.hasKey
    secret.placeholder=row.hasKey?'已保存 · 留空保留':p.requiresKey?'输入 API 密钥':'可选'
    fetchButton.hidden=!p.supportsFetchModels
    fetchButton.disabled=false
    feedback.textContent=''
    revision++
    filterPresets()
    fillModels(row.model||p.models[0]||'')
  }
  function openEditor(row,manual=false){
    editing=row
    $('#providerTitle').textContent=row?'编辑供应商':'添加供应商'
    filter=search.value=''
    populate(row||defaults(preset('openai')))
    modal.showModal()
    if(manual){
      model.value=''
      showCustom()
      custom.focus()
    }else (row?label:search).focus()
  }
  $('#addProvider').onclick=()=>openEditor()
  $('#closeProvider').onclick=$('#cancelProvider').onclick=()=>modal.close()
  modal.onclose=()=>{revision++;secret.value='';draft=editing=null}
  function connection(){
    const p=preset(draft.provider)
    const baseUrl=url.value.trim(),apiKey=secret.value.trim()
    if(p.group!=='cli-account'){
      if(!URL.canParse(baseUrl))throw Error('请填写有效的接口地址')
      const u=new URL(baseUrl)
      if(u.protocol!=='https:'&&!(u.protocol==='http:'&&['localhost','127.0.0.1','[::1]'].includes(u.hostname)))
        throw Error('请使用 HTTPS 或本机回环地址')
      if(u.search||u.hash||u.username||u.password)throw Error('接口地址不能包含凭据或查询参数')
      if(p.requiresKey&&!apiKey&&(!draft.hasKey||baseUrl!==draft.baseUrl))throw Error('请填写 API 密钥')
    }
    return {...draft,baseUrl,apiKey,model:model.value||custom.value.trim()}
  }
  function resetFetch(){
    revision++
    fetchButton.disabled=false
    feedback.textContent=''
    if(draft.fetchedModels.length){
      draft.fetchedModels=[]
      fillModels(model.value||custom.value)
    }
  }
  url.oninput=resetFetch
  secret.oninput=resetFetch
  url.onchange=()=>{
    // A copied credential belongs to the saved origin until explicitly re-entered.
    if((draft.apiKey||draft.hasKey)&&secret.value===draft.apiKey&&URL.canParse(draft.baseUrl)&&
      (!URL.canParse(url.value)||new URL(url.value).origin!==new URL(draft.baseUrl).origin)){
      secret.value=''
      feedback.textContent='接口域名或端口已更改，请重新填写密钥。'
    }
  }
  fetchButton.onclick=async()=>{
    const token=++revision
    fetchButton.disabled=true
    feedback.textContent='正在获取模型列表…'
    try{
      const ids=await api('llm/models',request(connection()))
      if(revision!==token)return
      draft.fetchedModels=ids
      const selected=model.value||custom.value.trim()
      fillModels(ids.includes(selected)?selected:ids[0])
      feedback.textContent='已载入 '+ids.length+' 个模型'
    }catch(e){if(revision===token)feedback.textContent=e.message}
    finally{if(revision===token)fetchButton.disabled=false}
  }
  form.onsubmit=e=>{
    e.preventDefault()
    try{
      const row=connection()
      row.label=label.value.trim()
      if(!row.label||!row.model)throw Error('请填写配置名称和模型 ID')
      if(row.apiKey&&(row.label.includes(row.apiKey)||row.model.includes(row.apiKey)))throw Error('配置名称和模型 ID 请勿包含密钥')
      if(editing){
        if(!sameConnection(row,editing)){
          for(const key of failedTests)if(key.startsWith(editing.id+'|'))failedTests.delete(key)
          row.lastLatencyMs=null
        }else if(row.model!==editing.model)row.lastLatencyMs=null
        update(editing.id,{...row,id:editing.id,active:find(editing.id).active})
      }else{
        row.active=!profiles.length
        commit([...profiles,row])
      }
      modal.close()
    }catch(error){feedback.textContent=error.message}
  }
  render()
  return {
    settings:id=>id?request(find(id)):{},
    listProfiles,
    activeProfile:()=>listProfiles().find(p=>p.active)||null,
    activateProfile:activate,
    setProfileModel,
    // An empty fast role follows the planner for this task, without pinning the saved choice.
    roleRouting:()=>({...roleRouting,fastProfileId:roleRouting.fastProfileId||roleRouting.plannerProfileId}),
    flush:()=>pending,
    showProviders:()=>show(tabs[0]),
    apiCount:()=>profiles.filter(p=>p.group!=='cli-account').length
  }
}
