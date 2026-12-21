export function chatView(root){
  let running=null
  const history=[]
  const reset=document.createElement('button')
  reset.textContent='新对话'
  const feed=document.createElement('div')
  feed.setAttribute('role','log')
  const bar=document.createElement('div'),title=document.createElement('strong')
  bar.className='conversation-bar'
  title.textContent='对话'
  bar.append(title,reset)
  root.append(bar,feed)
  let frame=0,follow=true
  feed.onscroll=()=>{follow=feed.scrollHeight-feed.scrollTop-feed.clientHeight<32}
  function scrollToLatest(){
    if(!frame&&follow)frame=requestAnimationFrame(()=>{
      frame=0
      if(follow)feed.scrollTop=feed.scrollHeight
    })
  }
  reset.onclick=()=>{if(!running){history.length=0;feed.replaceChildren();root.hidden=true}}
  function add(tag,text,cls){
    const el=document.createElement(tag)
    el.className=cls||''
    el.textContent=text
    feed.append(el)
    return el
  }
  async function send(prompt,settings){
    if(running)return
    running=new AbortController()
    const controller=running
    root.hidden=false;reset.disabled=true;follow=true
    add('p',prompt,'question')
    const status=add('small','等待回复…'),answer=add('p',''),meta=add('div','','reply-meta')
    const stop=document.createElement('button')
    stop.textContent='停止生成'
    bar.append(stop)
    scrollToLatest()
    stop.onclick=()=>controller.abort()
    let done=false
    try{
      const res=await fetch('/api/assistant/chat',{method:'POST',headers:{'Content-Type':'application/json'},signal:controller.signal,
        body:JSON.stringify({turnId:crypto.randomUUID(),history:history.slice(-8),prompt,...settings})})
      if(!res.ok)throw Error((await res.json()).error)
      let pending=''
      for await(const chunk of res.body.pipeThrough(new TextDecoderStream())){
        pending+=chunk
        const lines=pending.split('\n')
        pending=lines.pop()
        for(const line of lines.filter(Boolean)){
          const event=JSON.parse(line)
          if(event.error)throw Error(event.error)
          if(event.status)status.textContent=event.status
          if(event.route)meta.append(add('small',event.route.model+' · '+(event.route.effortLabel||'供应商默认')))
          if(event.text)answer.append(event.text)
          for(const src of event.sources||[]){
            if(!/^https:\/\//.test(src.url))continue
            const a=add('a',src.title);meta.append(a);a.href=src.url;a.target='_blank';a.rel='noopener noreferrer'
          }
          if(event.done)done=true
          scrollToLatest()
        }
      }
      if(!done)throw Error('回复中断，草稿已保留')
      status.textContent='咨询 · 未操作工程'
      history.push({role:'user',text:prompt.slice(0,1600)},{role:'assistant',text:answer.textContent.slice(0,1600)})
      if(history.length>8)history.splice(0,2)
      return true
    }catch(e){status.textContent=controller.signal.aborted?'已停止':e.message;return false}
    finally{running=null;reset.disabled=false;stop.remove();scrollToLatest()}
  }
  return {send,get active(){return !!history.length},get busy(){return !!running}}
}
