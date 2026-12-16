import {icon} from './art.js'

const $=s=>document.querySelector(s)
const latency=s=>s.lastLatencyMs??s.latencyMs

async function remove(url){
  const response=await fetch('/api/'+url,{method:'DELETE'})
  const result=await response.json()
  if(!response.ok)throw Error(result.error)
  return result
}

function parseServer({args,env,...fields}){
  try{
    args=args.startsWith('[')?JSON.parse(args):args?args.split(/\s+/):[]
    if(!Array.isArray(args)||args.some(v=>typeof v!=='string'))throw Error()
  }catch{throw Error('参数请用空格分隔或填写 JSON 字符串数组')}
  try{
    env=env.startsWith('{')?JSON.parse(env):Object.fromEntries(env.split(/\r?\n/).filter(s=>s.trim()).map(line=>{
      const pos=line.indexOf('=')
      if(pos<1)throw Error()
      return [line.slice(0,pos).trim(),line.slice(pos+1)]
    }))
    if(Object.entries(env).some(([k,v])=>!/^[a-zA-Z_]\w*$/.test(k)||typeof v!=='string'))throw Error()
  }catch{throw Error('环境变量请填写 JSON 字符串键值对或每行一个 KEY=VALUE')}
  return {...fields,args,env,allowWrite:fields.allowWrite==='on'}
}

let skills=[],servers=[],loadPanels
export function summary(){
  const enabled=servers.filter(s=>s.enabled)
  return {enabledSkills:skills.filter(s=>s.enabled).length,totalSkills:skills.length,
    enabledMcp:enabled.length,connectedMcp:enabled.filter(s=>Number.isFinite(latency(s))).length}
}

export async function refresh(){
  await loadPanels()
  return summary()
}

export function setupEcosystem({api,esc,safe,toast,onUpdate}){
  const toggle=(item,label)=>'<button role="switch" data-action="toggle" aria-checked="'+!!item.enabled+
    '" aria-label="启用 '+esc(label)+'" title="'+(item.enabled?'停用':'启用')+'"></button>'
  const del='<button class="subtle" data-action="delete">删除</button>'
  const tag=value=>'<span class="group-tag">'+esc(value)+'</span>'
  function skillCard(s){
    const tags=s.tags?.length?s.tags:s.triggers||[]
    return '<article data-skill="'+esc(s.id)+'"><div class="extension-heading"><strong>'+esc(s.title)+'</strong>'+
      tag(s.builtin?'内置':'自定义')+toggle(s,s.title)+'</div>'+
      '<p class="extension-description" title="'+esc(s.description)+'">'+esc(s.description||s.id)+'</p>'+
      '<div class="extension-meta">'+tags.slice(0,3).map(tag).join('')+(s.builtin?'':del)+'</div>'+
      '<details><summary>查看正文</summary><p><code>'+esc(s.id)+'</code></p>'+
      (s.triggers?.length?'<p>触发词 · '+esc(s.triggers.join('、'))+'</p>':'')+
      '<pre>正在读取…</pre></details></article>'
  }
  function serverCard(s){
    const ms=latency(s),tested=Number.isFinite(ms),tools=(s.tools||[]).map(t=>t.name)
    const command=[s.command,...s.args].join(' ')
    return '<article data-server="'+esc(s.id)+'"><div class="extension-heading"><strong>'+esc(s.name)+'</strong>'+
      tag(s.allowWrite?'允许写入':'只读')+toggle(s,s.name)+'</div>'+
      '<code class="extension-description" title="'+esc(command)+'">'+esc(command)+'</code>'+
      '<div class="extension-meta">'+tag(tools.length+' 个工具')+
      '<span class="latency'+(tested?' measured':'')+'" title="上次测试耗时">'+icon('pulse')+(tested?ms+' ms':'未测')+'</span>'+
      '<code class="tool-preview" title="'+esc(tools.join('、'))+'">'+esc(tools.slice(0,4).join(' · '))+'</code>'+
      '<button data-action="test">测试连接</button>'+del+'</div></article>'
  }
  function render(panel,items,card,empty){
    panel.querySelector('h3 small').textContent=items.length
    panel.querySelector('.extension-list').innerHTML=items.map(card).join('')||'<p class="empty">'+empty+'</p>'
  }
  let revision=0
  loadPanels=async()=>{
    const current=++revision
    const [docs,hosts]=await Promise.allSettled([api('skills'),api('mcp/servers')])
    if(current!==revision)return
    if(docs.status==='fulfilled'){
      skills=docs.value
      render($('#skillsPanel'),skills,skillCard,'暂无工程知识库')
    }else toast('技能读取失败 · '+docs.reason.message)
    if(hosts.status==='fulfilled'){
      servers=hosts.value
      render($('#mcpPanel'),servers,serverCard,'添加本地 stdio 服务后，测试连接以发现可用工具。')
    }else toast('MCP 服务读取失败 · '+hosts.reason.message)
    await onUpdate()
  }

  // The list carries metadata only. Render Markdown as text, including local files.
  $('#skillsPanel').addEventListener('toggle',safe(async e=>{
    const details=e.target
    if(!details.open||details.dataset.loaded)return
    const id=details.closest('article').dataset.skill
    const pre=details.querySelector('pre')
    try{
      const doc=await api('skills/'+encodeURIComponent(id))
      pre.textContent=doc.content
      details.dataset.loaded='true'
    }catch(error){pre.textContent='读取失败，请重新展开';throw error}
  }),true)

  $('#edaSettings').addEventListener('click',safe(async e=>{
    const button=e.target.closest('button[data-action]')
    if(!button)return
    const article=button.closest('article'),{skill,server}=article.dataset
    const item=skill?skills.find(s=>s.id===skill):servers.find(s=>s.id===server)
    const action=button.dataset.action
    const base=skill?'skills':'mcp/servers',path=base+'/'+encodeURIComponent(item.id)
    if(action==='delete'&&(item.builtin||!confirm('删除「'+(item.title||item.name)+'」？')))return
    const original=button.textContent
    button.disabled=true
    try{
      if(action==='delete')await remove(path)
      if(action==='toggle')await api(skill?'skills/toggle':base,{id:item.id,enabled:!item.enabled})
      if(action==='test'){
        button.textContent='测试中…'
        await api(path+'/test',{})
        toast('连接成功，已更新工具列表')
      }
      await refresh()
      if(action==='toggle'){
        const key=skill?'skill':'server'
        $('[data-'+key+'="'+CSS.escape(item.id)+'"] [role=switch]')?.focus({preventScroll:true})
      }
    }finally{button.disabled=false;button.textContent=original}
  }))

  function editor(opener,selector,save){
    const modal=$(selector),form=modal.querySelector('form'),feedback=form.querySelector('[role=alert]')
    $(opener).addEventListener('click',()=>modal.showModal())
    modal.querySelectorAll('[data-dismiss]').forEach(b=>b.addEventListener('click',()=>modal.close()))
    modal.addEventListener('close',()=>{form.reset();feedback.textContent=''})
    form.addEventListener('submit',safe(async e=>{
      e.preventDefault()
      const fields=Object.fromEntries([...new FormData(form)].map(([k,v])=>[k,v.trim()]))
      const button=form.querySelector('[type=submit]')
      button.disabled=true
      try{await save(fields)}
      catch(error){feedback.textContent=error.message;return}
      finally{button.disabled=false}
      modal.close()
      await refresh()
    }))
  }
  editor('#addSkill','#skillModal',fields=>api('skills',{...fields,
    triggers:fields.triggers.split(/[,，]/).map(s=>s.trim()).filter(Boolean)}))
  editor('#addMcp','#mcpModal',fields=>{
    if(servers.some(s=>s.id===fields.id))throw Error('服务 ID 已存在，请更换编号')
    return api('mcp/servers',parseServer(fields))
  })
  return {refresh,summary}
}
