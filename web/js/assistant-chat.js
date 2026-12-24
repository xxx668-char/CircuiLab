import {prelayout} from './prelayout.js'
import {planCard} from './plan-card.js'
import {button,el,conversationPanel} from './conversation-panel.js'
import {continuation,linkedTask,memoryLines} from './conversation-flow.js'
import {designStatus} from './design-status.js'

function format(node,text){
  if(!/^#{2,4} +/m.test(text))return
  const parts=text.split(/^(#{2,4} +.+)\n?/gm)
  node.replaceChildren(...parts.map((line,i)=>i%2
    ?el('strong',line.replace(/^#+ +/,''),'answer-heading'):line.replace(/^\n+|\n+$/g,'')))
}
export function chatView(root,{api,safe,toast,jobs,projects,go,status,started,loadOptions}){
  const bar=el('div','','conversation-bar'),title=el('strong','对话'),feed=el('div')
  const project=el('div','','conversation-project'),actions=el('div','','chat-actions')
  const tools=el('div','','chat-launch')
  const history=[],drafts=new Map(),streams=new Map()
  const draftKey=r=>r?.id||r||''
  let files
  function saveDraft(){
    if(!row?.temporary)drafts.set(draftKey(row),{value:input().value,files:[...files.files]})
  }
  function loadDraft(next){
    const draft=drafts.get(draftKey(next))
    input().value=draft?.value||''
    files.replace(draft?.files||[])
  }
  let row=null,running=null,frame=0,follow=true,last='',stamp='',request=0
  const input=()=>document.querySelector('#launchInput')
  const panel=conversationPanel({api,safe,toast,projects,change,selected:()=>row,remove,pending:id=>streams.get(id)?.label.textContent})
  const newChat=button('新对话',safe(async()=>{
    if(!row?.projectId||row.memory?.stale)return change(null)
    const t=linkedTask(row,jobs)
    const next=await api('assistant/sessions',{projectId:row.projectId,taskId:t?.id,title:t?.title||'工程对话'})
    change(next)
  }))
  const historyBtn=button('会话记录',panel.list)
  const linkBtn=button('关联工程',panel.pick)
  const temporary=button('临时对话',()=>change({temporary:true}))
  tools.append(historyBtn,linkBtn,temporary)
  document.querySelector('.home-center .brand').append(tools)
  const planJump=button('查看计划',()=>{
    const card=feed.querySelector('.board-plan')
    if(!card)return
    follow=false
    feed.scrollTop+=card.getBoundingClientRect().top-feed.getBoundingClientRect().top-10
    card.focus({preventScroll:true})
  },'plan-jump')
  planJump.hidden=true
  actions.append(newChat,planJump)
  bar.append(title,actions)
  feed.setAttribute('role','log')
  project.hidden=true
  root.append(bar,project,feed)
  let lastTop=0
  // A deferred scroll event may arrive after the next chunk increased scrollHeight.
  // Only actual upward movement should turn off following the answer.
  feed.onscroll=()=>{
    const top=feed.scrollTop
    if(feed.scrollHeight-top-feed.clientHeight<36)follow=true
    else if(top<lastTop-1)follow=false
    lastTop=top
  }
  function scrollToLatest(){
    if(!frame&&follow)frame=requestAnimationFrame(()=>{
      frame=0
      if(follow){feed.scrollTop=feed.scrollHeight;lastTop=feed.scrollTop}
    })
  }
  function setBusy(value){
    root.parentElement.querySelectorAll('.prelayout').forEach(node=>node.inert=value)
    const launch=document.querySelector('#launchComposer')
    launch.dataset.sending=String(value)
    launch.querySelector('.run').disabled=value
    actions.querySelector('.chat-stop')?.remove()
    if(value&&running?.stop)actions.append(running.stop)
    feed.querySelectorAll('.execute-plan,.edit-plan,.restore-plan,.history-restore').forEach(btn=>{btn.disabled=value})
  }
  function remove(id,local=true){
    if(local)changes?.postMessage({removed:id})
    drafts.delete(id)
    const stream=streams.get(id)
    if(stream){streams.delete(id);stream.controller.abort()}
    if(row?.id===id){
      running=null;setBusy(false)
      files.clear()
      row=null
      history.length=0;last='';stamp=''
      feed.querySelector('.board-plan')?.release?.()
      feed.replaceChildren();side.replaceChildren();side.hidden=true;root.hidden=true;project.hidden=true;planJump.hidden=true
      input().value=''
    }else if(row?.projectId)refresh()
  }
  const changes=typeof BroadcastChannel==='function'?new BroadcastChannel('circuilab-sessions'):null
  if(changes)changes.onmessage=e=>{if(e.data?.removed)remove(e.data.removed,false)}
  function remember(prompt,text){
    history.push({role:'user',text:prompt.slice(0,1600)},{role:'assistant',text:text.slice(0,1600)})
    if(history.length>8)history.splice(0,2)
  }
  const side=el('aside','','plan-side')
  side.hidden=true;root.parentElement.append(side)
  function renderPlan(selected){
    side.replaceChildren();side.hidden=true
    feed.querySelector('.board-plan')?.release?.()
    feed.querySelector('.board-plan')?.remove()
    const p=row?.boardPlan
    planJump.hidden=!p||p.state==='clarify'
    if(!p)return
    planJump.textContent='查看计划 V'+(p.previous?.version||p.version)
    const commands={
      restore:safe(async entry=>{
        if(running||p!==row?.boardPlan)return
        const sessionId=row.id
        running=new AbortController()
        setBusy(true)
        try{
          const restored=await api('assistant/restore-plan',{sessionId,version:p.version,digest:entry?.digest||p.previous.digest,sourceVersion:entry?.version})
          if(row?.id!==sessionId)return
          row.boardPlan=restored
          loadOptions(restored)
          renderPlan()
          planJump.click()
          toast('已恢复为 V'+restored.version+'，尚未执行')
        }finally{
          running=null;setBusy(false)
        }
      }),
      edit(){
        const mode=document.querySelector('#launchComposer .mode')
        mode.value='design';mode.onchange()
        input().focus()
        toast('输入需要调整的部分，发送后重新核对')
      },
      execute:safe(async()=>{
        if(running||p!==row.boardPlan)return
        if(input().value.trim()||files.files.length)throw Error('请先发送或清空草稿和附件，再执行当前计划')
        const sessionId=row.id
        request++
        running=new AbortController()
        setBusy(true)
        try{
          const job=await api('assistant/execute',{sessionId,version:p.version,digest:p.digest})
          if(row?.id!==sessionId)return
          row.projectId=job.projectId;row.taskId=job.id;row.revision=job.revision
          p.state='started';p.taskId=job.id
          jobs.set(job.id,job)
          last='canvas';renderPlan();sync();started(job)
        }finally{
          running=null;setBusy(false)
          await refresh()
        }
      })
    }
    const card=planCard(p,commands)
    const diagram=prelayout(p,safe(async move=>{
      if(running||p!==row?.boardPlan)return
      const sessionId=row.id
      request++
      const owner=new AbortController()
      running=owner;setBusy(true)
      try{
        const next=await api('assistant/position',{sessionId,version:p.version,digest:p.digest,move})
        if(row?.id!==sessionId||running!==owner)return
        row.boardPlan=next
        renderPlan(move.ref)
        root.parentElement.querySelector('.pre-item[aria-pressed=true]')?.focus({preventScroll:true})
      }finally{
        if(running===owner){running=null;setBusy(false)}
      }
    }),commands.restore,selected)
    if(diagram){
      function mount(){
        const wide=matchMedia('(min-width:1260px)').matches
        side.hidden=!wide
        if(wide){side.append(diagram);diagram.open=true}
        else card.querySelector('footer')?.before(diagram)
      }
      mount()
      const media=matchMedia('(min-width:1260px)')
      media.onchange=()=>{if(card.isConnected)mount();else media.onchange=null}
      card.release=()=>{media.onchange=null}
    }
    card.tabIndex=-1
    feed.append(card)
  }
  function change(next){
    if(running&&!running.controller)throw Error('正在关联画布，请稍后再切换')
    if(row?.temporary)running?.controller.abort()
    request++
    const same=row?.id&&row.id===next?.id
    if(!same){
      saveDraft()
      loadDraft(next)
    }
    row=next
    running=streams.get(row?.id)||null
    if(!row?.projectId&&row?.boardPlan&&!running)loadOptions(row.boardPlan)
    if(!same){
      const mode=document.querySelector('#launchComposer .mode')
      mode.value='auto';mode.onchange()
    }
    feed.querySelector('.board-plan')?.release?.()
    history.length=0;feed.replaceChildren()
    title.textContent=row?.temporary?'临时对话 · 不进历史':row?.title||'对话'
    root.hidden=!row
    if(row?.temporary)feed.append(el('small','仅本次咨询可见。模型服务和公开资料检索可能留有记录。'))
    for(const t of row?.turns||[]){
      if(t.id===running?.turnId)continue
      const complete=t.state==='done'
      const body=el('p',t.answer,'chat-answer')
      format(body,t.answer)
      feed.append(el('p',t.prompt,'question'),body,el('small',complete?'咨询 · 未操作工程':'回复未完成，未自动重发'))
      if(complete)remember(t.prompt,t.answer)
    }
    renderPlan()
    if(running)feed.append(...running.nodes)
    setBusy(!!running)
    last=same?last:history.length?(row?.taskId?'':'chat'):''
    follow=true;lastTop=0;stamp='';sync();scrollToLatest()
  }
  async function refresh(){
    if(!row?.id||running)return
    const id=row.id,ticket=++request
    try{
      const latest=await api('assistant/sessions/'+id)
      if(request!==ticket||row?.id!==id||running)return
      if(latest.turns.length!==row.turns?.length||latest.updated!==row.updated)change(latest)
      else{row.memory=latest.memory;stamp='';sync()}
    }catch(e){if(e.status===404)remove(id,false);else toast(e.message)}
  }
  async function jump(target){
    if(!row?.projectId)return
    const source=row
    const latest=await api('assistant/sessions/'+row.id)
    if(source!==row)return
    row.memory=latest.memory;stamp='';sync()
    if(row.memory?.stale)return panel.pick()
    const wanted=row.memory?.taskId
    const task=wanted?await api('tasks/'+wanted):null
    if(row!==source)return
    if(task&&(task.projectId!==row.projectId||task.checkpointConsumedBy))throw Error('任务已更新，请重新选择')
    if(task)jobs.set(task.id,task)
    last='canvas'
    await go({projectId:row.projectId,task,memory:row.memory,target})
  }
  function sync(){
    if(!row?.projectId){project.hidden=true;return}
    const t=linkedTask(row,jobs),memory=row.memory
    const step=t?.steps?.findLast(s=>s.status==='active'||s.status==='retry'||s.status==='failed')
    const heading=step?.label||t?.error||''
    const mark=[row.id,t?.id,t?.status,t?.progress,heading].join('|')
    if(stamp&&mark!==stamp&&last==='chat'&&t&&['paused','awaiting_approval','failed'].includes(t.status))last=''
    if(mark===stamp)return
    stamp=mark
    const wasOpen=project.querySelector('details')?.open
    const area=el('div','','chat-task'),info=el('div')
    const state=t?status(t.status)||t.status:'工程'
    const label=memory?.notice||[state,heading||((t&&designStatus(t)?.message)||'')].filter(Boolean).join(' · ')
    const distinct=t?.title&&t.title!==row.title
    if(distinct)info.append(el('b',t.title))
    const metrics=memory?.facts?.find(s=>s.includes('个器件'))
    const revision=memory?.revision==null?'':'修订 '+memory.revision
    info.append(el(distinct?'small':'b',label))
    if(metrics&&!memory.stale)info.append(el('small',[revision,metrics].filter(Boolean).join(' · ')))
    if(t?.error&&t.error!==heading)info.append(el('small',t.error.slice(0,180),'chat-error'))
    if(t?.status==='running'&&Number.isFinite(t.progress)){
      const p=el('progress');p.max=100;p.value=t.progress;info.append(p)
    }
    const resume=t&&(t.status==='paused'||t.status==='failed'&&(t.routingSeal||t.layoutSeal||t.planningSeal))
    const action=memory?.stale?'重新关联':memory?.mismatch?'查看当前修订':resume?'查看恢复卡':'查看画布'
    area.append(info,button(action,safe(()=>jump()),'chat-go'))
    const issue=String(t?.error||'').match(/(?:网络|\bnet\b)\s*[:：]?\s*([A-Za-z0-9_+./-]+)/i)?.[1]||
      (t?.error||'').match(/\b(?:[A-Z]{1,4}\d{1,4})\b/)?.[0]
    if(issue&&memory?.hash&&!memory.stale&&!memory.mismatch)area.append(button('定位 '+issue,safe(()=>jump(issue))))
    const details=el('details')
    details.open=!!wasOpen
    details.append(el('summary','查看工程记忆与依据'))
    const lines=memoryLines(memory)
    for(const d of lines){
      const item=el('div','','chat-fact')
      item.append(el('b',d.label),el('span',d.text))
      if(d.id)item.append(button('撤销记忆',safe(async()=>{
        await api('assistant/sessions/'+d.sessionId,{action:'forget',id:d.id},'PUT')
        await refresh()
      }),'subtle'))
      details.append(item)
    }
    if(!lines.length)details.append(el('small','尚无可核实的板图数据'))
    if(memory?.hash&&!memory.stale&&!memory.mismatch)details.append(button('记住设计决定',()=>panel.confirmDecision(row)))
    project.hidden=false;project.replaceChildren(area,details)
  }

  function onContinue(text,ask){
    const t=linkedTask(row,jobs)
    const action=continuation(text,{task:t,hasChat:history.length>0||!!row?.boardPlan,projectId:row?.projectId,last,blocked:row?.memory?.stale||row?.memory?.mismatch})
    if(action==='chat')return false
    if(action==='pick')panel.pick()
    else if(action==='choose')panel.choose(ask,safe(()=>jump()))
    else safe(()=>jump())()
    return true
  }
  async function attach(task){
    if(!task.projectId||running)return
    if(row?.projectId===task.projectId&&linkedTask(row,jobs)?.id===task.id){last='canvas';return}
    const ticket=++request
    const next=await api('assistant/sessions',{taskId:task.id,projectId:task.projectId,title:task.title})
    if(ticket===request&&!running)change(next)
  }
  function watchCancellation(id,version,attempt=0){
    setTimeout(async()=>{
      if(row?.id!==id||row.boardPlan?.version!==version||running)return
      row.updated=0
      await refresh()
      if(row?.id===id&&row.boardPlan?.version===version&&row.boardPlan.state==='checking'&&attempt<5){
        watchCancellation(id,version,attempt+1)
      }
    },Math.min(250*2**attempt,3000))
  }
  async function send(prompt,settings,planning=false,prepare){
    if(running)return
    request++
    const draft=input().value,uploads=planning?[...files.files]:[]
    input().value=''
    if(planning)files.clear()
    const fromProject=planning&&row?.projectId
    if(fromProject){
      change(null)
      input().value='';files.clear()
    }
    if(!row){
      if(!fromProject)drafts.delete('')
      row={title:prompt.split('\n')[0],turns:[]}
      title.textContent=row.title
    }
    const source=row,historyAtSend=history.slice(-8)
    const controller=new AbortController(),turnId=crypto.randomUUID()
    const question=el('p',prompt,'question'),label=el('small',planning?'正在整理需求…':'正在思考…','thinking')
    const answer=el('p','','chat-answer'),meta=el('div','','reply-meta')
    const text=document.createTextNode('')
    answer.append(text)
    const stop=button('停止生成',()=>{
      stop.disabled=true
      stop.textContent='正在停止…'
      controller.abort()
    },'chat-stop')
    const stream={controller,turnId,stop,planning,label,nodes:[question,label,answer,meta]}
    const current=()=>running===stream
    running=stream
    if(source.id)streams.set(source.id,stream)
    // Keep the verified card readable until its replacement is ready.
    root.hidden=false;follow=true;lastTop=feed.scrollTop
    feed.append(...stream.nodes)
    setBusy(true);scrollToLatest()
    input().focus({preventScroll:true})
    let done=false,pending='',buffer='',tick=0,first=true,model
    const references=[]
    function flush(){
      tick=0
      if(buffer){text.appendData(buffer);buffer='';if(current())scrollToLatest()}
    }
    try{
      if(!source.id&&!source.temporary){
        const fresh=await api('assistant/sessions',{title:source.title},'POST',controller.signal)
        if(drafts.has(source)){
          drafts.set(fresh.id,drafts.get(source));drafts.delete(source)
        }
        Object.assign(source,fresh)
        streams.set(source.id,stream)
        if(current())title.textContent=source.title
      }
      controller.signal.throwIfAborted()
      if(prepare){
        const cancelled=()=>rejectCancel(controller.signal.reason)
        let rejectCancel
        const cancellation=new Promise((_,reject)=>{rejectCancel=reject})
        controller.signal.addEventListener('abort',cancelled,{once:true})
        try{await Promise.race([prepare(uploads),cancellation])}
        finally{controller.signal.removeEventListener('abort',cancelled)}
      }
      controller.signal.throwIfAborted()
      const body=planning?{...settings,sessionId:source.id,version:source.boardPlan?.version||0,prompt}:
        {turnId,sessionId:source.id,temporary:!!source.temporary,history:historyAtSend,prompt,...settings}
      const res=await fetch(planning?'/api/assistant/plans':'/api/assistant/chat',{method:'POST',
        headers:{'Content-Type':'application/json'},signal:controller.signal,body:JSON.stringify(body)})
      if(!res.ok)throw Error((await res.json()).error)
      for await(const chunk of res.body.pipeThrough(new TextDecoderStream())){
        pending+=chunk
        const lines=pending.split('\n')
        pending=lines.pop()
        for(const line of lines.filter(Boolean)){
          const event=JSON.parse(line)
          if(event.error)throw Error(event.error)
          if(planning&&event.plan){
            done=true
            if(current()){
              row.boardPlan=event.plan
              if(event.plan.state==='ready')loadOptions(event.plan)
              for(const node of stream.nodes)node.remove()
              renderPlan()
            }
          }
          if(event.memory&&current()){row.memory=event.memory;stamp='';sync()}
          if(event.status&&event.status!=='等待模型首字')label.textContent=event.status
          if(event.route)model=event.route
          if(event.text){
            buffer+=event.text
            if(first){
              first=false;label.className='';label.textContent='正在回复…';flush()
            }else if(!tick)tick=requestAnimationFrame(flush)
          }
          if(event.sources)references.push(...event.sources)
          if(event.done)done=true
        }
      }
      controller.signal.throwIfAborted()
      if(!done)throw Error('回复中断，草稿已保留')
      flush()
      if(current())last='chat'
      if(planning)return true
      format(answer,text.data)
      label.textContent='咨询 · 未操作工程'
      if(model?.model)meta.append(el('small',model.model))
      if(references.length){
        const links=el('details')
        links.append(el('summary','参考资料'))
        for(const src of references){
          if(!/^https:\/\//.test(src.url))continue
          const a=el('a',src.title);a.href=src.url;a.target='_blank';a.rel='noopener noreferrer';links.append(a)
        }
        if(links.childElementCount>1)meta.append(links)
      }
      if(current())remember(prompt,text.data)
      return true
    }catch(e){
      label.textContent=controller.signal.aborted?'已停止':e.message
      if(current()){
        if(!input().value)input().value=draft
        if(!files.files.length&&uploads.length)files.replace(uploads)
      }else if(streams.get(source.id)===stream){
        const saved=drafts.get(source.id)
        if(!saved?.value&&!saved?.files.length)drafts.set(source.id,{value:draft,files:uploads})
      }
      return false
    }finally{
      label.className='';cancelAnimationFrame(tick);flush()
      if(streams.get(source.id)===stream)streams.delete(source.id)
      if(current()){
        running=null;setBusy(false);scrollToLatest()
        if(planning&&!done){
          const issue=label.textContent
          if(row?.id){
            row.updated=0
            await refresh()
            if(row?.id===source.id&&row.boardPlan?.state==='checking'&&!running){
              watchCancellation(source.id,row.boardPlan.version)
            }
          }
          if(issue)toast(issue)
        }
      }else if(source.id&&done){
        toast(planning?'后台计划已更新，可从会话记录查看':'后台回复已完成，可从会话记录查看')
      }
    }
  }
  return {send,refresh,sync,onContinue,attach,jump,
    bindAttachments(store){files=store},
    transfer:fn=>panel.permanent(()=>{
      const selected=[...files.files]
      const mode=document.querySelector('#launchComposer .mode'),choice=mode.value
      change(null);files.replace(selected)
      mode.value=choice;mode.onchange();fn()
    }),
    viewed(id){if(row?.taskId&&linkedTask(row,jobs)?.id===id)last='canvas'},
    consultSession(task){return row?.taskId===task.id&&row?.projectId===task.projectId?{sessionId:row.id}:{temporary:true}},
    get temporary(){return !!row?.temporary},get projectId(){return row?.projectId},
    get pending(){return !row?.projectId&&row?.boardPlan},
    get active(){return !!row?.boardPlan||!!history.length||!!row?.projectId},get busy(){return !!running}}
}
