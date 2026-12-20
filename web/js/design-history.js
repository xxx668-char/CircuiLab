import {paintGeometry} from './drawing.js'

const labels={queued:'等待',running:'执行',completed:'已完成',retry:'重试',failed:'未通过',preview:'画面',
  done:'完成',active:'执行',skipped:'跳过',cancelled:'取消',paused:'暂停',awaiting_approval:'待确认'}
export function createDesignHistory(api,esc){
  const cache=new Map(),pending=new Set()
  let detailed=localStorage.designHistory==='detail'
  function card(t){
    if(t.mode!=='design'||!t.activity)return ''
    const {last,retry}=t.activity
    const info=retry&&!['completed','cancelled'].includes(t.status)
      ?'<p class="attempt-note">'+esc(retry.summary)+' · 还可重试 '+retry.remaining+' 次'+(t.status==='failed'?' · 请核对冲突网络或从断点接手':'')+'</p>':''
    return '<section class="design-log" data-history="'+t.id+'"><div class="log-switch"><strong>画板过程</strong>'+
      ['简洁','详细'].map((title,i)=>'<button type="button" data-log-mode="'+i+'" aria-pressed="'+(detailed===!!i)+'">'+title+'</button>').join('')+
      '</div>'+info+(t.activityError?'<p>'+esc(t.activityError)+'</p>':'')+
      (detailed?'<ol class="log-lines" aria-label="实际执行记录"></ol>':
        '<p class="log-latest">'+esc([last?.label,last?.summary].filter(Boolean).join(' · '))+'</p>')+'</section>'
  }
  function update(t){
    if(!detailed||!t?.activity)return
    const id=t.id
    const el=document.querySelector('#stream [data-history="'+id+'"] .log-lines')
    if(!el)return
    let entry=cache.get(id)
    if(!entry){
      entry={seq:0,html:'',wanted:0,follow:true,top:0}
      cache.set(id,entry)
      if(cache.size>8)cache.delete(cache.keys().next().value)
    }
    entry.wanted=Math.max(entry.wanted,t.activity.seq)
    if(!el.childElementCount||el.dataset.seq!==String(entry.seq)){
      el.innerHTML=entry.html
      el.dataset.seq=entry.seq
      el.scrollTop=entry.follow?el.scrollHeight:entry.top
      el.onscroll=()=>{entry.top=el.scrollTop;entry.follow=el.scrollHeight-entry.top-el.clientHeight<30}
    }
    if(entry.seq>=entry.wanted||pending.has(id))return
    pending.add(id)
    api('tasks/'+id+'/activity?after='+entry.seq).then(rows=>{
      for(const r of rows){
        if(r.seq!==entry.seq+1||r.task!==id||r.rev!==t.revision)throw Error('记录不连续')
        entry.seq=r.seq
        const suffix=r.remaining==null?'':' · 还可重试 '+r.remaining+' 次'
        const stamp=new Date(r.time).toLocaleTimeString('zh-CN',{hour12:false})
        entry.html+='<li data-log-seq="'+r.seq+'" class="'+(r.status==='failed'||r.status==='retry'?'attention':'')+'">'+
          '<small>'+stamp+' · '+esc(labels[r.status]||r.status)+'</small> '+esc(r.label)+
          (r.picture?' <button type="button" data-log-frame="'+r.seq+'">回看</button>':'')+
          '<div>'+esc([r.target,r.code,r.summary,r.source].filter(Boolean).join(' · ')+suffix)+'</div></li>'
      }
      pending.delete(id)
      if(rows.length)update(t)
    }).catch(()=>{pending.delete(id);el.textContent='记录暂时无法读取，请重新切换视图。'})
  }
  async function preview(t,n){
    const frame=await api('tasks/'+t.id+'/frame?seq='+n)
    if(!frame.svg&&!frame.geometry)throw Error('此历史画面不可用')
    const dialog=document.createElement('dialog')
    dialog.className='history-picture'
    dialog.innerHTML='<button type="button">关闭</button><b>历史画面 · '+esc(frame.caption)+'</b>'
    dialog.querySelector('button').onclick=()=>dialog.close()
    dialog.onclose=()=>dialog.remove()
    const surface=document.createElement(frame.svg?'img':'canvas')
    dialog.append(surface)
    document.body.append(dialog)
    dialog.showModal()
    if(frame.svg)surface.src=frame.svg
    else{
      surface.width=surface.clientWidth*2;surface.height=surface.clientHeight*2
      paintGeometry(surface,surface,frame.geometry)
    }
  }
  return {card,update,preview,mode(value){detailed=value==='1';localStorage.designHistory=detailed?'detail':'brief'}}
}
