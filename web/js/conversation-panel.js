export function el(tag,text='',cls=''){
  const node=document.createElement(tag)
  if(cls)node.className=cls
  node.textContent=text
  return node
}
export function button(label,run,cls=''){
  const b=el('button',label,cls)
  b.type='button'
  b.onclick=run
  return b
}

export function conversationPanel({api,safe,toast,projects,change,selected,remove,pending}){
  const modal=el('dialog','','chat-panel')
  modal.setAttribute('aria-labelledby','conversationTitle')
  document.body.append(modal)
  let generation=0
  function start(title){
    generation++
    const head=el('header'),h=el('strong',title)
    h.id='conversationTitle'
    const close=button('×',()=>modal.close(),'subtle')
    close.setAttribute('aria-label','关闭')
    head.append(h,close)
    modal.replaceChildren(head)
    if(!modal.open)modal.showModal()
    return generation
  }
  modal.onclose=()=>{if(!modal.open)generation++}
  function command(label,fn,cls=''){
    return button(label,async e=>{
      const b=e.currentTarget
      b.disabled=true
      try{await fn()}catch(err){
        if(b.isConnected&&modal.open){
          modal.querySelector('.chat-error')?.remove()
          modal.append(el('p',err.message,'chat-error'))
        }else toast(err.message)
      }finally{b.disabled=false}
    },cls)
  }
  function form({title,hint,value,max=72,action,onSave,cancel}){
    start(title)
    const input=el('input')
    input.maxLength=max;input.value=value||''
    input.setAttribute('aria-label',title)
    const foot=el('footer')
    const ok=command(action,()=>onSave(input.value.trim()),value===undefined?'chat-danger':'primary')
    input.onkeydown=e=>{if(e.key==='Enter'&&!e.isComposing&&e.keyCode!==229&&!e.repeat)ok.click()}
    foot.append(button('取消',cancel||(()=>modal.close())),ok)
    modal.append(el('p',hint))
    if(value!==undefined)modal.append(input)
    modal.append(foot)
    if(value!==undefined){input.focus();input.select()}
  }
  async function open(row){
    await change(row)
    modal.close()
  }
  function list(){
    const round=start('会话记录')
    const search=el('input'),items=el('div','','chat-items')
    search.type='search';search.placeholder='搜索标题和对话内容'
    search.setAttribute('aria-label',search.placeholder)
    const actions=el('div','','chat-actions')
    actions.append(command('新对话',()=>open(null)),command('临时对话',()=>open({temporary:true})),button('关联工程',pick))
    modal.append(search,actions,items)
    search.focus()
    let ticket=0,timer
    async function refresh(seq){
      const rows=await api('assistant/sessions?q='+encodeURIComponent(search.value))
      if(round!==generation||seq!==ticket)return
      items.replaceChildren()
      for(const row of rows){
        const item=el('div','','chat-item')
        const choose=command('',async()=>{
          const choice=++ticket
          const next=await api('assistant/sessions/'+row.id)
          if(modal.open&&generation===round&&choice===ticket)await open(next)
        },'chat-item-title')
        choose.append(el('b',row.title),el('small',(pending(row.id)?pending(row.id)+' · ':row.projectId?'工程对话 · ':'')+new Date(row.updated).toLocaleString('zh-CN')))
        if(selected()?.id===row.id)choose.classList.add('chat-current')
        const rename=()=>form({title:'重命名对话',value:row.title,hint:'只修改会话名称。',action:'保存',cancel:list,
          onSave:async title=>{
            const updated=await api('assistant/sessions/'+row.id,{action:'rename',title},'PUT')
            if(selected()?.id===row.id)await change(updated)
            list()
          }})
        const del=()=>form({title:'删除这段对话？',hint:'将删除“'+row.title+'”的聊天和会话记忆。工程修订、检查报告、运行中的画板任务和恢复点全部保留。',action:'删除对话',cancel:list,
          onSave:async()=>{
            await api('assistant/sessions/'+row.id,{},'DELETE')
            remove(row.id)
            list()
          }})
        item.append(choose,button('改名',rename,'subtle'),button('删除',del,'subtle'))
        items.append(item)
      }
      if(!rows.length)items.append(el('p',search.value?'未找到相关对话':'还没有保存的对话'))
    }
    search.oninput=()=>{items.replaceChildren();clearTimeout(timer);const seq=++ticket;timer=setTimeout(safe(()=>refresh(seq)),160)}
    safe(()=>refresh(++ticket))()
  }
  function pick(){
    start('关联工程')
    const items=el('div','','chat-items')
    modal.append(el('p','选择工程后新建关联对话。现有聊天和工程保持原样。'),items)
    for(const {title,projectId,taskId,label} of projects()){
      const b=command('',async()=>open(await api('assistant/sessions',{title,projectId,taskId})),'chat-item-title')
      b.append(el('b',title),el('small',label+' · '+projectId.slice(0,8)))
      items.append(b)
    }
    if(!items.childElementCount)items.append(el('p','请先打开工程或创建设计任务。'))
  }
  function confirmDecision(row){
    const {memory,id}=row
    form({title:'记住设计决定',value:'',max:240,hint:'仅供同一工程的修订 '+memory.revision+' 参考。板图变化后需重新核对。请勿填写凭据。',action:'确认记住',
      onSave:async text=>open(await api('assistant/sessions/'+id,{action:'confirm',revision:memory.revision,hash:memory.hash,text},'PUT'))})
  }
  function choose(ask,canvas){
    start('要继续哪一项？')
    const box=el('div','','chat-actions')
    const run=fn=>()=>{modal.close();return fn()}
    box.append(button('接着讨论',run(ask)),button('回到工程画布',run(canvas),'primary'))
    modal.append(el('p','当前对话和工程任务都可以继续。'),box)
  }
  function permanent(fn){
    start('转为工程任务？')
    modal.append(el('p','只将当前输入和所选附件交给工程任务。任务请求、修订和检查结果会保存在本机。临时聊天记录不会一起保存。'),
      button('取消',()=>modal.close()),button('确认转入工程',()=>{modal.close();fn()},'primary'))
  }
  return {list,pick,confirmDecision,choose,permanent}
}
