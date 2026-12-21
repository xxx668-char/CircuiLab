import {placementDraft} from './placement-draft.js'
// The live canvas is a viewport onto one immutable routing checkpoint. Browser
// gestures describe a branch. Only the server may check and accept copper.
const round=n=>Math.round(n*1e7)/1e7
const other=l=>l===1?2:1
const same=(a,b)=>Math.abs(a[0]-b[0])<1e-7&&Math.abs(a[1]-b[1])<1e-7
const layerName=l=>l===1?'顶层':'底层'
const zoneColors={must:'#ffd166',prefer:'#70efbd',avoid:'#ff8383'}
const routeColors={1:'#ff9983',2:'#79bcff'}

// Project through the current camera (including pan and any in-flight zoom).
// Drawing and input use CSS pixels; the backing bitmap stays viewport sized.
function projection(surface,board){
  const r=surface.getBoundingClientRect()
  const px=Math.min(r.width*(1660/1800)/board.width,r.height*(1010/1170)/board.height)
  return {x:r.left+r.width/2,y:r.top+r.height/2,px}
}
export function boardPoint(surface,board,cx,cy){
  const {x,y,px}=projection(surface,board)
  return {x:(cx-x)/px,y:(y-cy)/px,px}
}
export function projectBoard(ctx,surface,board){
  const r=ctx.canvas.getBoundingClientRect()
  const {x,y,px}=projection(surface,board)
  ctx.setTransform(ctx.canvas.width/r.width,0,0,ctx.canvas.height/r.height,0,0)
  ctx.translate(x-r.left,y-r.top)
  ctx.scale(px,-px)
  return px
}

// Pick the 45° bend that keeps the direction at the previous vertex when
// possible. Shift gives explicit control of the other legal bend.
export function traceTo(points,x,y,flip=false){
  const [a,b,layer]=points.at(-1)
  const end=[x,y,layer]
  if(same(end,[a,b]))return []
  const dx=x-a,dy=y-b,m=Math.min(Math.abs(dx),Math.abs(dy))
  if(m<1e-7||Math.abs(Math.abs(dx)-Math.abs(dy))<1e-7)return [end]
  const sx=Math.sign(dx)*m,sy=Math.sign(dy)*m
  const axis=[round(x-sx),round(y-sy),layer],diag=[round(a+sx),round(b+sy),layer]
  const previous=points.at(-2)
  let turn=false
  if(previous?.[2]===layer){
    const dot=([u,v])=>((u-a)*(a-previous[0])+(v-b)*(b-previous[1]))/Math.hypot(u-a,v-b)
    turn=dot(diag)>dot(axis)
  }
  return [turn!==flip?diag:axis,end]
}

export function branchPads(board){
  const remaining=new Set(board.remainingNets)
  const byNet=new Map()
  for(const p of board.pads){
    if(!p.net||!remaining.has(p.net)||p.unavailable)continue
    if(!byNet.has(p.net))byNet.set(p.net,[])
    byNet.get(p.net).push(p)
  }
  return board.remainingNets.flatMap(net=>byNet.get(net)?.length>=2?byNet.get(net):[])
}
const draftKey=({id,board})=>'circuilab.route.'+JSON.stringify([id,board.revision])
export function recoverGuide(raw,board,pads=branchPads(board)){
  if(!raw||raw.revision!==board.revision)return
  const {from,to,points,zone}=raw
  const start=pads.find(p=>p.id===from)
  if(!start||from===to||!pads.some(p=>p.id===to&&p.net===start.net))return
  const inside=(x,y)=>Number.isFinite(x)&&Number.isFinite(y)&&Math.abs(x)<=board.width/2&&Math.abs(y)<=board.height/2
  if(!Array.isArray(points)||!points.length||points.length>129||
    points.some(p=>!Array.isArray(p)||p.length!==3||!inside(p[0],p[1])||![1,2].includes(p[2]))||
    !same(points[0],[start.x,start.y])||(!start.through&&points[0][2]!== (start.layer||1)))return
  const guide={revision:board.revision,from,to,points}
  if(zone){
    const {x1,y1,x2,y2,mode,layer}=zone
    if(!inside(x1,y1)||!inside(x2,y2)||Math.min(x2-x1,y2-y1)<.2-1e-8||!Object.hasOwn(zoneColors,mode)||![0,1,2].includes(layer))return
    guide.zone={x1,y1,x2,y2,mode,layer}
  }
  return guide
}

function checkpointFrame(board){
  const {width,height,pads,paths,vias}=board
  const groups=new Map()
  for(const p of pads)if(p.ref){
    if(!groups.has(p.ref))groups.set(p.ref,{x:0,y:0,n:0})
    const c=groups.get(p.ref)
    c.x+=p.x;c.y+=p.y;c.n++
  }
  return {geometry:{width,height,holes:board.holes,footprintHoles:board.footprintHoles,pads:pads.map(p=>[p.x,p.y,p.w,p.h,p.through]),
    paths:paths.map(p=>[...p.a,...p.b,p.layer,p.width]),vias:vias.map(v=>[v.x,v.y,v.diam]),
    labels:[...groups].map(([ref,c])=>[ref,c.x/c.n,c.y/c.n])}}
}

function markup(panel){
  panel.querySelectorAll('[data-route-ui]').forEach(el=>el.remove())
  panel.insertAdjacentHTML('beforeend','<div data-route-ui class="route-take" hidden><button class="primary" data-takeover>我来接手</button><small role="status"></small></div>'+
    '<div data-route-ui data-route-editor hidden>'+
      '<div class="route-pins">'+
        '<select data-route-from aria-label="起点焊盘"></select><span>→</span>'+
        '<select data-route-to aria-label="目标焊盘"></select>'+
        '<button data-route-start-layer title="通孔焊盘可切换起始层">顶层</button>'+
      '</div>'+
      '<div class="route-dock">'+
        '<div class="route-tools">'+
          '<button data-draw-after hidden>锁定后手绘</button><button data-arrange hidden>调整布局</button><button data-rotate hidden>旋转 R</button><button data-lock hidden>锁定</button><button data-reset-part hidden>还原此件</button><button data-route-wire title="选择焊盘或定折点，按住 Shift 切换拐角">走线 W</button>'+
          '<button data-route-via title="在末端打过孔并换层，按 V 可在光标处打孔">过孔 V</button>'+
          '<button data-route-undo title="撤销上一步 Backspace">撤销</button>'+
          '<button data-route-cancel title="清除这条草稿 Esc">取消</button>'+
          '<button data-route-zone title="拖出一块布线区域 B">框选通道 B</button>'+
          '<button data-route-check>预检</button>'+
          '<button data-route-handoff class="primary">交还 AI</button>'+
        '</div>'+
        '<div class="route-region" hidden>'+
          '<select data-route-mode aria-label="通道规则"><option value="must">必须经过</option><option value="prefer">优先经过</option><option value="avoid">禁止进入</option></select>'+
          '<select data-route-layer aria-label="通道图层"><option value="0">双层</option><option value="1">顶层</option><option value="2">底层</option></select>'+
          '<button data-route-delete>移除通道</button>'+
        '</div>'+
        '<div data-route-status role="status"></div>'+
      '</div>'+
    '</div>')
}

export function createRoutingEditor(panel,canvas,{api,onPaused,onHandoff,refresh,surface}){
  markup(panel)
  const get=q=>panel.querySelector(q)
  const pause=get('[data-takeover]'),take=get('.route-take'),notice=get('.route-take small')
  const dock=get('[data-route-editor]'),from=get('[data-route-from]'),to=get('[data-route-to]')
  const status=get('[data-route-status]'),mode=get('[data-route-mode]'),layer=get('[data-route-layer]')
  const wire=get('[data-route-wire]'),via=get('[data-route-via]'),startLayer=get('[data-route-start-layer]')
  const undo=get('[data-route-undo]'),cancel=get('[data-route-cancel]'),zoneBtn=get('[data-route-zone]')
  const check=get('[data-route-check]'),handoff=get('[data-route-handoff]'),remove=get('[data-route-delete]')
  const base=document.createElement('canvas')
  let session,task,pending,render=0
  const active=()=>!!session?.frame
  const selected=()=>session?.pads.find(p=>p.id===session.guide?.from)
  const target=()=>session?.pads.find(p=>p.id===session.guide?.to)
  const layerAt=()=>session?.guide?.points.at(-1)[2]
  const complete=()=>{
    const p=target(),a=session?.guide?.points.at(-1)
    return p&&a&&same(a,[p.x,p.y])&&(p.through||(p.layer||1)===a[2])
  }
  const drawAfter=get('[data-draw-after]')
  drawAfter.onclick=()=>submit(true,true)
  const arrange=get('[data-arrange]'),rotate=get('[data-rotate]'),lock=get('[data-lock]'),reset=get('[data-reset-part]')
  function refreshParts(){
    const s=session,d=s.placement
    s.guide=d.moves.length?{revision:s.board.revision,moves:d.moves}:null
    s.preview=s.issue=s.checked=null
    s.frame=checkpointFrame(d.image)
    update();refresh()
  }
  arrange.onclick=()=>{
    if(session.placement){
      if(session.placement.moves.length&&!confirm('放弃未交还的布局调整？'))return
      session.placement=null;session.frame=checkpointFrame(session.board)
      change();refresh()
    }else{
      session.placement=placementDraft(session.board)
      session.tool='arrange'
      refreshParts()
    }
  }
  rotate.onclick=()=>{session.placement.lock(true);refreshParts()}
  lock.onclick=()=>{session.placement.lock();refreshParts()}
  reset.onclick=()=>{session.placement.undo();refreshParts()}
  const point=e=>boardPoint(surface,session.board,e.clientX,e.clientY)
  function showNotice(message,retry=false){
    take.hidden=false;notice.textContent=message
    pause.hidden=!retry
    if(retry){pause.disabled=false;pause.textContent='重试读取'}
  }
  function sync(t,pcb){
    const id=t?.id
    const editable=t?.routingSeal&&!t.checkpointConsumedBy&&['paused','failed'].includes(t.status)
    if(task?.id!==id||task?.status!==t?.status){pending=undefined;notice.textContent=''}
    task=t
    if(session&&(!editable||id!==session.id||t.routingSeal!==session.seal)){
      session=undefined
      cancelAnimationFrame(render);render=0
      dock.hidden=true;delete panel.dataset.route
    }
    if(editable){
      if(!session){
        session={id,seal:t.routingSeal,history:[],tool:'wire'}
        read(session)
      }
      return session.frame
    }
    take.hidden=!(t?.status==='running'&&t.canPause&&pcb)
    pause.hidden=false
    pause.disabled=!!pending||!!t?.pauseRequested
    pause.textContent=pause.disabled?'等当前网络完成…':'我来接手'
  }
  pause.onclick=async()=>{
    if(session){read(session);return}
    if(pending||pause.disabled||!task?.id)return
    const req=pending={id:task.id}
    pause.disabled=true;pause.textContent='等当前网络完成…';notice.textContent=''
    try{
      await api('tasks/'+req.id+'/pause',{})
      if(pending===req)await onPaused?.(req.id)
    }catch(error){
      if(pending!==req)return
      pending=undefined;pause.disabled=false;pause.textContent='我来接手'
      notice.textContent=error.message
    }
  }
  async function read(s){
    showNotice('正在读取布线断点…')
    try{
      const board=await api('tasks/'+s.id+'/routing-editor')
      if(session!==s)return
      const pads=branchPads(board)
      if(!pads.length){showNotice('没有可接手的支路，可从任务栏恢复检查');return}
      s.board=board;s.pads=pads;s.issue=board.issue
      s.frame=checkpointFrame(board)
      try{s.guide=recoverGuide(JSON.parse(sessionStorage.getItem(draftKey(s))),board,pads)}catch{}
      from.replaceChildren(new Option('选起点 · '+new Set(pads.map(p=>p.net)).size+' 个网络',''),
        ...pads.map(p=>new Option(p.net+' · '+p.id,p.id)))
      mode.value=s.guide?.zone?.mode||'must';layer.value=String(s.guide?.zone?.layer||0)
      take.hidden=true;dock.hidden=false
      update(true)
      refresh()
    }catch(error){
      if(session===s)showNotice(error.message,true)
    }
  }
  function capture(){
    if(base.width!==canvas.width||base.height!==canvas.height){
      base.width=canvas.width;base.height=canvas.height
    }
    const ctx=base.getContext('2d')
    ctx.globalCompositeOperation='copy'
    ctx.drawImage(canvas,0,0)
    draw()
  }
  function invalidate(){if(!render)render=requestAnimationFrame(draw)}
  function persist(){
    const key=draftKey(session)
    try{
      if(session.guide)sessionStorage.setItem(key,JSON.stringify(session.guide))
      else sessionStorage.removeItem(key)
    }catch{}
  }
  function update(rebuild=false){
    const s=session,g=s.guide,p=selected(),boxed=s.tool==='zone'
    const d=s.placement
    arrange.hidden=!s.board.parts?.some(p=>!p.locked)
    arrange.disabled=!!s.busy||!!s.box||!!g&&!d
    arrange.textContent=d?'回到走线':'调整布局'
    for(const el of [rotate,lock,reset,drawAfter])el.hidden=!d
    for(const el of [wire,via,zoneBtn,undo,cancel,get('.route-pins')])el.hidden=!!d
    panel.dataset.route=s.tool
    if(d){
      const part=d.selected
      lock.disabled=reset.disabled=!!s.busy||!part||part.locked
      rotate.disabled=lock.disabled||part.keepRotation
      drawAfter.disabled=check.disabled=handoff.disabled=!!s.busy||!d.moves.length||d.moving
      status.dataset.level=s.issue?'error':s.checked?'ok':'draft'
      status.textContent=s.busy||s.issue?.message||s.checked||(!part?'拖动器件 · R 旋转 · Alt 精调 · 交还后锁定整份布局':
        part.ref+(part.locked?' · 固定位置':' · 已调整 '+d.moves.length+' 件')+' · 关联 '+d.nets.join('、'))
      invalidate()
      return
    }
    if(rebuild){
      from.value=p?.id||''
      to.replaceChildren(...s.pads.filter(q=>p&&p.net===q.net&&p.id!==q.id).map(q=>new Option(q.id,q.id)))
      to.value=g?.to||''
    }
    const hasLines=g?.points.length>1,hasWork=!!(hasLines||g?.zone)
    // A branch cannot be switched accidentally while it carries work.
    from.disabled=!!s.busy||hasWork
    to.disabled=!!s.busy||!p||!!complete()
    startLayer.textContent=layerName(layerAt()||1)
    startLayer.disabled=!!s.busy||!p?.through||hasLines
    wire.disabled=!!s.busy;wire.setAttribute('aria-pressed',String(!boxed))
    via.disabled=!!s.busy||!p||!!complete()||boxed
    undo.disabled=!!s.busy||!(s.history.length||p)
    cancel.disabled=!!s.busy||!p
    zoneBtn.disabled=!!s.busy||!p;zoneBtn.setAttribute('aria-pressed',String(boxed||!!g?.zone))
    get('.route-region').hidden=!boxed&&!g?.zone
    remove.disabled=!!s.busy||!g?.zone
    layer.disabled=mode.disabled=!!s.busy
    check.disabled=handoff.disabled=!!s.busy||!hasWork||!!s.box
    const bypass=s.preview?.bypass||s.preview?.met===false||s.checked?.startsWith('已绕行')
    status.dataset.level=s.issue?'error':bypass?'warning':s.checked?'ok':'draft'
    status.textContent=s.busy||s.issue?.message||s.checked||(boxed?'拖框指定通道 · Esc 退出框选':
      !p?'手工接手 · 点击亮色焊盘开始，右键拖动画布，滚轮缩放':
      (complete()?'草稿已接到目标':hasLines?'手绘草稿 · 交还后从末端续接':'点击折点或同网焊盘，也可只框选通道')+
      ' · '+p.net+' · '+layerName(layerAt())+' · Shift 切角')
    invalidate()
  }
  function change(g,remember=true){
    const s=session
    if(remember){
      s.history.push(s.guide)
      if(s.history.length>80)s.history.shift()
    }
    const prev=s.guide
    s.guide=g;s.hover=s.issue=s.checked=s.preview=s.box=null
    s.tool='wire'
    if(g?.zone){mode.value=g.zone.mode;layer.value=String(g.zone.layer)}
    else if(!g){mode.value='must';layer.value='0'}
    persist()
    update(prev?.from!==g?.from||prev?.to!==g?.to)
  }
  function selectStart(id){
    const p=session.pads.find(p=>p.id===id)
    if(!p){change();return}
    const end=session.pads.filter(q=>p.net===q.net&&p!==q)
      .sort((a,b)=>Math.hypot(a.x-p.x,a.y-p.y)-Math.hypot(b.x-p.x,b.y-p.y))[0]
    change({revision:session.board.revision,from:p.id,to:end.id,points:[[p.x,p.y,p.through?1:p.layer||1]]})
  }
  from.onchange=()=>{selectStart(from.value);from.blur()}
  to.onchange=()=>{change({...session.guide,to:to.value});to.blur()}
  startLayer.onclick=()=>{
    const [x,y,l]=session.guide.points[0]
    change({...session.guide,points:[[x,y,other(l)]]})
  }
  undo.onclick=()=>{
    const s=session
    if(s.history.length){change(s.history.pop(),false);return}
    // Reloaded tab has the draft, not its transient undo history.
    const g=s.guide
    if(g?.zone)dropZone()
    else change(g?.points.length>1?{...g,points:g.points.slice(0,-1)}:undefined,false)
  }
  function dropZone(){
    const {zone,...g}=session.guide
    change(g)
  }
  remove.onclick=dropZone
  function switchTool(tool){
    session.tool=tool;session.box=session.hover=null
    session.issue=session.checked=session.preview=null;update()
  }
  wire.onclick=()=>switchTool('wire')
  zoneBtn.onclick=()=>switchTool(session.tool==='zone'?'wire':'zone')
  cancel.onclick=()=>{session.history=[];change(undefined,false)}
  mode.onchange=layer.onchange=e=>{
    const g=session.guide
    if(g?.zone){
      const tool=session.tool
      change({...g,zone:{...g.zone,mode:mode.value,layer:+layer.value}})
      if(tool==='zone')switchTool(tool)
    }
    e.target.blur()
  }

  function cursor(e){
    const {x,y,px}=boardPoint(surface,session.board,e.clientX,e.clientY)
    const grid=n=>Math.round(n*20)/20
    const {width,height}=session.board
    const inside=Math.abs(x)<=width/2&&Math.abs(y)<=height/2
    let pad,dist=Infinity
    if(session.tool==='wire'&&inside){
      // Hit real pad envelopes first. The cursor halo is bounded in mm so a
      // far zoom cannot select a neighbour several millimetres away.
      for(const p of session.board.pads){
        const d=Math.hypot(x-p.x,y-p.y)
        if(d>=dist)continue
        const halo=Math.min(.24,5/px)
        if(Math.abs(x-p.x)<=p.w/2+halo&&Math.abs(y-p.y)<=p.h/2+halo){pad=p;dist=d}
      }
    }
    let u=grid(x),v=grid(y)
    if(!pad&&session.tool==='wire'&&session.guide){
      // Library pads need not be centred on the 0.05 mm pointer grid. Avoid a
      // microscopic second segment when continuing along a pad axis or diagonal.
      const [a,b]=session.guide.points.at(-1),dx=u-a,dy=v-b
      if(Math.abs(dx)<.025)u=a
      if(Math.abs(dy)<.025)v=b
      if(u!==a&&v!==b&&Math.abs(Math.abs(dx)-Math.abs(dy))<.025)v=round(b+Math.sign(dy)*Math.abs(dx))
    }
    return {x:pad?.x??u,y:pad?.y??v,pad,inside,flip:e.shiftKey}
  }
  function reject(message,p){
    session.checked=session.preview=null;session.issue={message,x:p?.x,y:p?.y};update()
  }
  function place(h,addVia=false){
    const s=session,g=s.guide
    if(!h?.inside){reject('请选择板框内的位置');return}
    const p=h.pad
    if(!g){
      if(!p||!s.pads.includes(p))reject('请选择还没有布完的网络焊盘',h)
      else selectStart(p.id)
      return
    }
    if(complete()){reject('这条支路已接到目标，可预检或撤销');return}
    if(p){
      if(addVia){reject('请移出焊盘再打过孔',h);return}
      if(p.net!==selected().net||p.id===g.from||!s.pads.includes(p)){
        reject('只能接到同网的可用目标焊盘',h);return
      }
      if(!p.through&&(p.layer||1)!==layerAt()){
        reject('目标在'+layerName(p.layer||1)+'，请在空白处打过孔换层',h);return
      }
    }
    const points=g.points.concat(traceTo(g.points,h.x,h.y,h.flip))
    if(addVia){
      if(points.length===1||points.at(-2)[2]!==layerAt()){
        reject('先画一段导线再打过孔',h);return
      }
      points.push([h.x,h.y,other(layerAt())])
    }
    if(points.length>129){reject('折点达到上限，请交还 AI 或撤销');return}
    if(points.length!==g.points.length)change({...g,points,to:p?.id??g.to})
  }
  function putVia(atCursor){
    const h=atCursor&&session.hover
    const [x,y]=session.guide.points.at(-1)
    place(h||{x,y,inside:true},true)
  }
  via.onclick=()=>putVia(false)
  function down(e){
    if(!active()||e.button!==0)return false
    if(session.busy||session.box)return true
    e.preventDefault()
    if(document.activeElement?.matches('textarea,select,input'))document.activeElement.blur()
    if(session.placement){
      if(session.placement.down(point(e)))panel.setPointerCapture(e.pointerId)
      update();return true
    }
    const h=cursor(e)
    if(session.tool==='zone'){
      if(!h.inside){reject('请从板框内开始拖动');return true}
      session.box={id:e.pointerId,x:h.x,y:h.y}
      panel.setPointerCapture(e.pointerId)
      session.hover=h;update()
    }else place(h)
    return true
  }
  function move(e){
    if(!active()||session.busy)return
    if(session.placement?.moving){session.placement.move(point(e),e.altKey);refreshParts();return}
    session.hover=!session.box&&e.target.closest('[data-route-editor],.zoom-drawing')?null:cursor(e)
    invalidate()
  }
  function region(h){
    const {x,y}=session.box
    return {mode:mode.value,layer:+layer.value,x1:Math.min(x,h.x),x2:Math.max(x,h.x),y1:Math.min(y,h.y),y2:Math.max(y,h.y)}
  }
  function up(e){
    if(session?.placement?.moving){session.placement.end(e.type!=='pointerup');refreshParts();return}
    if(!active()||session.box?.id!==e.pointerId)return
    const h=cursor(e),zone=region(h)
    session.box=null
    if(e.type!=='pointerup'){update();return}
    if(!h.inside){reject('通道必须在板框内');return}
    if(Math.min(zone.x2-zone.x1,zone.y2-zone.y1)<.2-1e-8){reject('请拖出宽、高至少 0.2 mm 的通道');return}
    change({...session.guide,zone})
  }
  panel.addEventListener('pointerleave',()=>{
    if(active()&&!session.box){session.hover=null;invalidate()}
  })
  window.addEventListener('keydown',e=>{
    if(!active()||!panel.isConnected||!panel.getClientRects().length||e.isComposing||e.ctrlKey||e.metaKey||e.altKey||
      e.target.isContentEditable||e.target.closest?.('input,textarea,select')||document.querySelector('dialog[open]'))return
    const k=e.key.toUpperCase()
    if(session.placement){if(k==='R'&&!e.repeat){e.preventDefault();rotate.click()}return}
    if(!['W','V','B','BACKSPACE','ESCAPE'].includes(k))return
    e.preventDefault();e.stopImmediatePropagation()
    if(e.repeat||session.busy)return
    if(k==='W')wire.click()
    if(k==='V'&&!via.disabled)putVia(true)
    if(k==='B')zoneBtn.click()
    if(k==='BACKSPACE')undo.click()
    if(k==='ESCAPE'){
      if(session.tool==='zone')switchTool('wire')
      else cancel.click()
    }
  },true)

  async function submit(resume,pauseBeforeCopper=false){
    const s=session
    if(s.busy)return
    const root='tasks/'+s.id
    const reviewed=resume&&s.preview
    s.issue=s.checked=s.hover=null
    s.busy=reviewed?'正在交还 AI…':'正在预检…';update()
    try{
      // Any edit clears preview. Resume always checks the seal and recomputes
      // this same branch server-side, never accepting browser geometry.
      const res=reviewed||await api(root+'/routing-editor',s.guide)
      if(s!==session)return
      if(!res.ok){reject(res.message||'预检未通过，请调整草稿',res);return}
      s.preview=res
      if(res.board){s.frame=checkpointFrame(res.board);refresh()}
      const auto=res.paths?.some(p=>!p.manual)
      s.checked=(res.message||'预检通过 · 仍需整板检查')+(auto?' · 虚线为 AI 试走':'')
      if(!resume||res.change&&!reviewed){if(res.change)s.checked+=' · 再点交还确认';return}
      s.busy='正在交还 AI…';update()
      const job=await api(root+'/resume-routing',{guide:s.guide,live:true,...(pauseBeforeCopper?{pauseBeforeCopper}: {})})
      try{sessionStorage.removeItem(draftKey(s))}catch{}
      if(s!==session&&!(task?.id===s.id&&!session))return
      s.sent=true
      s.busy='已交还 AI · 等待下一条网络'
      await onHandoff?.(job)
    }catch(error){
      if(s===session){
        if(s.sent)s.busy='已交还 AI，请在任务舱查看新任务'
        else reject(error.message,error.data)
      }
    }finally{
      if(s===session){if(!s.sent)s.busy=null;update()}
    }
  }
  check.onclick=()=>submit(false)
  handoff.onclick=()=>submit(true)

  function draw(){
    render=0
    if(!active()||!base.width||!canvas.clientWidth||!canvas.clientHeight)return
    const {board,guide:g,issue,box,hover,tool,pads,preview}=session
    const ctx=canvas.getContext('2d')
    ctx.save()
    ctx.resetTransform();ctx.clearRect(0,0,canvas.width,canvas.height);ctx.drawImage(base,0,0)
    const scale=projectBoard(ctx,surface,board)
    ctx.lineJoin=ctx.lineCap='round'
    function line(a,b,color,width){
      ctx.strokeStyle=color;ctx.lineWidth=Math.max(2/scale,width)
      ctx.beginPath();ctx.moveTo(...a);ctx.lineTo(...b);ctx.stroke()
    }
    function ring(x,y,r,color){
      ctx.strokeStyle=color;ctx.lineWidth=3/scale
      ctx.beginPath();ctx.arc(x,y,r,0,2*Math.PI);ctx.stroke()
    }
    if(session.placement){
      const d=session.placement,marked=new Set(d.moves.map(p=>p.ref))
      for(const p of (preview?.board||d.image).pads){
        if(marked.has(p.ref)||d.selected?.ref===p.ref)ring(p.x,p.y,Math.max(p.w,p.h)/2+3/scale,d.selected?.ref===p.ref?'#fdda64':'#66ffb9')
      }
      ctx.restore();return
    }
    function boxAt(z){
      const color=zoneColors[z.mode]||zoneColors.must
      ctx.fillStyle=color+'24';ctx.strokeStyle=color;ctx.lineWidth=3/scale
      ctx.setLineDash([9/scale,6/scale])
      ctx.fillRect(z.x1,z.y1,z.x2-z.x1,z.y2-z.y1);ctx.strokeRect(z.x1,z.y1,z.x2-z.x1,z.y2-z.y1)
      ctx.setLineDash([])
    }
    if(board.zones?.length){
      ctx.globalAlpha=.55
      for(const z of board.zones)boxAt(z)
      ctx.globalAlpha=1
    }
    if(box&&hover)boxAt(region(hover))
    else if(g?.zone)boxAt(g.zone)
    const p=selected(),end=target()
    for(const pad of pads){
      if(pad.net!==p?.net&&p)continue
      const {x,y,w,h}=pad
      ctx.lineWidth=2/scale;ctx.strokeStyle=pad===p?'#fff':'#75efda'
      ctx.strokeRect(x-w/2,y-h/2,w,h)
      if(pad===p||pad===end)ring(x,y,Math.max(w,h)/2+5/scale,ctx.strokeStyle)
    }
    if(g){
      const width=preview?.paths?.find(path=>path.manual)?.width||p.traceWidth||.2
      const last=g.points.at(-1)
      ctx.setLineDash([8/scale,6/scale])
      if(!complete()&&!preview)line(last,[end.x,end.y],'#88d9d7',1.5/scale)
      ctx.setLineDash([])
      if(preview){
        const color=status.dataset.level==='warning'?'#ffbf56':'#79f5c5'
        for(const path of preview.paths||[]){
          if(path.manual)continue
          line(path.a,path.b,routeColors[path.layer],path.width+2/scale)
          ctx.setLineDash([8/scale,5/scale])
          line(path.a,path.b,color,Math.max(path.width*.6,2/scale))
          ctx.setLineDash([])
        }
        for(const v of preview.vias||[]){
          if(v.manual)continue
          ring(v.x,v.y,v.diam/2,color);ring(v.x,v.y,v.hole/2,'#132438')
        }
      }
      for(let i=1;i<g.points.length;i++){
        const a=g.points[i-1],b=g.points[i]
        if(a[2]!==b[2]){
          ring(b[0],b[1],.325,'#ffed8c');ring(b[0],b[1],.15,'#132438')
        }else{
          line(a,b,'#faf6cd',width+3/scale)
          line(a,b,routeColors[b[2]],width)
        }
      }
      if(!complete()&&!preview&&tool==='wire'&&hover?.inside){
        const bad=hover.pad&&(hover.pad.net!==p.net||hover.pad.unavailable)
        ctx.setLineDash([9/scale,5/scale])
        let a=last
        for(const b of traceTo(g.points,hover.x,hover.y,hover.flip)){
          line(a,b,bad?'#ff5454':'#ffefb0',width);a=b
        }
        ctx.setLineDash([])
      }
    }
    if(hover?.inside&&tool==='wire'){
      const {x,y,pad}=hover
      ring(x,y,Math.max(pad?.w||0,pad?.h||0)/2+6/scale,'#fff')
      if(pad){
        const text=pad.id+' · '+(pad.net||'未接网')
        ctx.save()
        ctx.scale(1,-1);ctx.font='600 '+14/scale+'px monospace'
        ctx.lineWidth=6/scale;ctx.strokeStyle='#142638';ctx.fillStyle='#e0f7ff'
        const yLabel=-y-((pad.h||0)/2+14/scale)
        ctx.strokeText(text,x,yLabel);ctx.fillText(text,x,yLabel)
        ctx.restore()
      }
    }
    if(Number.isFinite(issue?.x)&&Number.isFinite(issue?.y)){
      const {x,y}=issue,r=13/scale
      ring(x,y,r*1.5,'#ff604d')
      line([x-r,y-r],[x+r,y+r],'#ff604d',4/scale)
      line([x-r,y+r],[x+r,y-r],'#ff604d',4/scale)
    }
    ctx.restore()
  }
  function hasDraft({id,routingSeal}={}){
    if(!routingSeal)return false
    if(session?.id===id&&session.seal===routingSeal&&session.guide&&!session.sent)return true
    try{return !!sessionStorage.getItem(draftKey({id,board:{revision:routingSeal}}))}catch{return false}
  }
  return {sync,capture,active,down,move,up,hasDraft}
}
