import {camera,wheelFactor} from './viewport.js'
import {createRoutingEditor,projectBoard} from './routing-editor.js'
// Live drawing surface. Coordinates are reset only on a task or medium change.
export function createDrawing(panel,{api,start,onHandoff,onPaused}){
  const get=q=>panel.querySelector(q)
  const img=get('img'),canvas=get('canvas'),paper=get('.paper'),label=get('figcaption'),message=get('.waiting')
  const pictures=new Map()
  let key,task,scale=1,x=0,y=0,drag,requested,loaded
  const move=camera(paper,k=>{
    get('[data-fit]').textContent=Math.round(k*100)+'%'
    redraw()
  })
  const transform=(mode='ease')=>move(x,y,scale,mode)
  const follow=get('[data-follow]')
  const views=new Map()
  function saveView(id){
    if(!id||!loaded?.geometry)return
    views.delete(id)
    views.set(id,{x,y,scale})
    if(views.size>12)views.delete(views.keys().next().value)
  }
  const editor=createRoutingEditor(panel,canvas,{api,onPaused,surface:paper,
    onHandoff:job=>{saveView(job.id);return onHandoff?.(job)},
    refresh:()=>show(task,false)})
  function tracking(on){
    follow.setAttribute('aria-pressed',String(on))
    paper.classList.toggle('tracking',on)
  }
  function focus(){
    const a=loaded?.focus,w=panel.clientWidth,h=panel.clientHeight
    if(!a||!w||!h||follow.getAttribute('aria-pressed')!=='true')return
    const fit=Math.min(w/a.width,h/a.height)
    // Follow the populated area while labels fit, then follow the active symbol.
    // Keep the underlying sheet fixed for users who zoom or pan manually.
    const fitContent=a.bounds&&Math.min((w-38)/a.bounds.w,(h-92)/a.bounds.h)
    const read=Math.min(1.55,(w-52)/(a.w+60),(h-96)/(a.h+60))
    const overview=fitContent>=read*.88
    const k=overview?Math.min(2.2,fitContent):read
    scale=a.bounds?Math.max(1,Math.min(9,k/fit)):Math.max(1,Math.min(9,w/(fit*(a.w+100)),h/(fit*(a.h+96))))
    const offset=(point,size,view)=>{
      const max=Math.max(0,(size*fit*scale-view)/2)
      return Math.max(-max,Math.min(max,(size/2-point)*fit*scale))
    }
    x=offset(overview?a.bounds.w/2:a.x,a.width,w);y=offset(overview?a.bounds.h/2:a.y,a.height,h)
    transform()
  }
  follow.onclick=()=>{tracking(follow.getAttribute('aria-pressed')!=='true');focus()}
  new ResizeObserver(()=>{focus();redraw()}).observe(panel)
  function fit(mode){tracking(false);scale=1;x=y=0;transform(mode)}
  function zoom(n,cx=0,cy=0){
    tracking(false)
    const next=Math.min(16,Math.max(.5,scale*n))
    x=cx-(cx-x)*next/scale;y=cy-(cy-y)*next/scale;scale=next;transform()
  }
  get('[data-fit]').onclick=()=>fit()
  get('[data-plus]').onclick=()=>zoom(1.25)
  get('[data-minus]').onclick=()=>zoom(.8)
  get('[data-design]').onclick=start
  panel.onwheel=e=>{
    if(!loaded||e.target.closest('[data-route-editor]'))return
    e.preventDefault()
    const r=panel.getBoundingClientRect()
    zoom(wheelFactor(e),e.clientX-r.left-paper.offsetLeft-paper.clientWidth/2,
      e.clientY-r.top-paper.offsetTop-paper.clientHeight/2)
  }
  panel.onpointerdown=e=>{
    if(!loaded||e.target.closest('button,select,[data-route-editor],.sequence,.zoom-drawing'))return
    if(editor.down(e))return
    tracking(false)
    panel.setPointerCapture(e.pointerId)
    drag=[e.clientX-x,e.clientY-y]
  }
  panel.onpointermove=e=>{
    if(drag){x=e.clientX-drag[0];y=e.clientY-drag[1];transform('drag')}
    else editor.move(e)
  }
  panel.onpointerup=panel.onpointercancel=panel.onlostpointercapture=e=>{drag=null;editor.up(e)}
  panel.oncontextmenu=e=>{if(editor.active())e.preventDefault()}
  function redraw(){
    if(!loaded?.geometry||panel.hidden||canvas.hidden||!canvas.clientWidth||!canvas.clientHeight)return
    // Render in the viewport instead of magnifying a 1800 px screenshot.
    // The memory limit is independent of the zoom level.
    const ratio=Math.min(window.devicePixelRatio||1,2,Math.sqrt(8e6/(canvas.clientWidth*canvas.clientHeight)))
    const w=Math.round(canvas.clientWidth*ratio),h=Math.round(canvas.clientHeight*ratio)
    if(canvas.width!==w||canvas.height!==h){canvas.width=w;canvas.height=h}
    paintGeometry(canvas,paper,loaded.geometry)
    if(editor.active())editor.capture()
  }
  function show(t,hasBoard){
    task=t
    const id=t?.id,design=t?.mode==='design',state=t?.status
    const done=state==='completed',stopped=state==='failed'||state==='cancelled'
    const live=design?pictures.get(id):null
    panel.hidden=!!(design?done&&hasBoard||state==='awaiting_approval'&&t.plan?.catalogPreview?.length:hasBoard)
    panel.closest('[data-view=workbench]').classList.toggle('drawing',!panel.hidden)
    const editFrame=editor.sync(design&&!panel.hidden?t:null,!!live?.geometry)
    const frame=editFrame||live
    if(panel.hidden)return
    if(design&&id!==requested&&!frame){
      requested=id
      api('tasks/'+id+'/frame').then(f=>{if(f.type==='frame'&&!pictures.has(id)&&task?.id===id)receive(id,f)}).catch(()=>{})
    }
    const medium=frame?.geometry?'pcb':frame?.svg?'sch':'waiting'
    const next=(id||'empty')+medium
    if(key!==next){
      saveView(panel.dataset.job)
      key=next;loaded=null;drag=null;img.removeAttribute('src')
      const view=medium==='pcb'&&(views.get(id)||views.get(t?.resumedFrom))
      if(view){
        x=view.x;y=view.y;scale=view.scale;tracking(false);transform('instant')
      }else{fit('instant');tracking(medium==='sch')}
    }
    panel.dataset.medium=medium
    panel.dataset.candidate=frame?.candidateId||''
    panel.dataset.activeNet=frame?.geometry?.activeNet||''
    panel.dataset.job=id||''
    panel.dataset.state=design?state:'idle'
    const activeStep=t?.steps?.find(s=>['active','retry'].includes(s.status))||t?.steps?.findLast(s=>s.status==='done')||t?.steps?.at(-1)
    const step=activeStep?.label
    const pending=design?stopped?'绘制已停止':state==='paused'?'已暂停':step||'正在解析设计需求':'新建画布'
    get('.waiting strong').textContent=pending
    get('.waiting small').textContent=design?stopped?(t.error||'查看副驾的检查结果后调整需求'):(t.activity?.last?.summary||t.plan?.summary||'正在准备器件和连接关系'):'在 AI 副驾中描述你想设计的电路'
    get('[data-design]').hidden=!!design&&!stopped
    message.hidden=!!frame
    img.hidden=medium!=='sch';canvas.hidden=medium!=='pcb'
    get('.zoom-drawing').hidden=!frame
    label.hidden=!frame||!!editFrame
    follow.hidden=!frame?.focus
    const activity=step?.startsWith('连接 ')?'绘制中':step
    label.textContent=(stopped?'已停止 · 未验证草稿 · '+(t.error||'已取消')+' · 最后画面':state==='paused'?'已暂停':activity||'绘制中')+'　'+(frame?.caption||'')
    for(const [i,b] of [...panel.querySelectorAll('.sequence b')].entries()){
      const at=medium==='pcb'?1:0
      b.className=i===at?'current':i<at?'past':''
    }
    if(!frame||loaded===frame)return
    loaded=frame
    if(frame.svg){img.src=frame.svg;focus()}
    else redraw()
  }
  function receive(id,frame){
    const prev=pictures.get(id)
    if(Number.isFinite(prev?.sequence)&&(!Number.isFinite(frame.sequence)||frame.sequence<=prev.sequence))return
    pictures.delete(id);pictures.set(id,frame)
    if(pictures.size>12)pictures.delete(pictures.keys().next().value)
    if(task?.id===id)show(task,false)
  }
  return {show,receive,hasDraft:editor.hasDraft,clear:id=>{pictures.delete(id);if(task?.id===id)loaded=null}}
}

export function paintGeometry(canvas,paper,{width,height,pads,paths,vias,labels=[],holes=[],footprintHoles=[],activePads=[],activeVias=[],activePaths=[]}){
  const c=canvas.getContext('2d'),w=canvas.width,h=canvas.height
  c.resetTransform();c.clearRect(0,0,w,h)
  const s=projectBoard(c,paper,{width,height})
  c.lineWidth=1.4/s;c.strokeStyle='#6ddeb7';c.fillStyle='#142638'
  c.beginPath();c.rect(-width/2,-height/2,width,height);c.fill();c.stroke()
  c.lineCap='round'
  for(const layer of [2,1])for(const [x,y,u,v,l,b] of paths)if(layer===l){
    c.lineWidth=b;c.strokeStyle=l===1?'#f16c61':'#548cfa'
    c.beginPath();c.moveTo(x,y);c.lineTo(u,v);c.stroke()
  }
  const circle=(x,y,r,col)=>{c.fillStyle=col;c.beginPath();c.arc(x,y,r,0,2*Math.PI);c.fill()}
  for(const [x,y,u,v,hole] of pads){
    c.fillStyle='#e6b872';c.fillRect(x-u/2,y-v/2,u,v)
    if(hole)circle(x,y,Math.min(u,v)*.26,'#101827')
  }
  for(const [x,y,d] of vias){circle(x,y,d/2,'#b1c4cc');circle(x,y,d*.24,'#0d1829')}
  for(const [x,y] of holes){
    circle(x,y,3.5,'#f0b35f30');circle(x,y,1.65,'#b1c4cc');circle(x,y,1.6,'#0d1829')
  }
  for(const h of footprintHoles){
    if(h.kind==='disc')circle(h.x,h.y,h.r,'#0d1829')
    else{c.fillStyle='#0d1829';c.fillRect(h.x0,h.y0,h.x1-h.x0,h.y1-h.y0)}
  }
  // Mark the solver's current net on top of the actual copper. Neither the
  // highlighted pixels nor the dashes change the geometry sent to the editor.
  c.save()
  c.strokeStyle='#83fff1'
  c.lineWidth=2.4/s
  for(const i of activePads){
    const [x,y,u,v]=pads[i]
    c.strokeRect(x-u/2-2/s,y-v/2-2/s,u+4/s,v+4/s)
  }
  for(const i of activeVias){
    const [x,y,d]=vias[i]
    c.beginPath();c.arc(x,y,d/2+2/s,0,Math.PI*2);c.stroke()
  }
  c.setLineDash([6/s,6/s]);c.strokeStyle='#e1fffa'
  for(const i of activePaths){
    const [x,y,u,v]=paths[i]
    c.beginPath();c.moveTo(x,y);c.lineTo(u,v);c.stroke()
  }
  c.restore()
  c.scale(1,-1);c.font='600 '+(Math.min(14,Math.max(9,s*.65))/s)+'px monospace';c.textAlign='center'
  c.lineWidth=3/s;c.strokeStyle='#142638';c.fillStyle='#faf1c2'
  for(const [ref,x,y] of labels){c.strokeText(ref,x,-y);c.fillText(ref,x,-y)}
}
