import {button,el} from './conversation-panel.js'

export function prelayout(plan,submit,restore,selected){
  const preview=plan.summary?.preview
  if(!preview?.parts.length||plan.state!=='ready')return
  const {width,height,parts,scaled}=preview
  const root=el('details','','prelayout')
  root.open=matchMedia('(min-width:1260px)').matches||!!selected
  root.append(el('summary','V'+plan.version+' · '+(scaled?'封装预布局':'功能分区草图')))
  const stage=el('div','','pre-stage'),board=el('div','','pre-board')
  const info=el('div','','pre-info'),pick=el('select'),actions=el('div','','pre-actions')
  pick.setAttribute('aria-label','预布局器件')
  board.style.aspectRatio=width+'/'+height
  stage.append(board)
  const keys=new Map(),groups=[...new Set(parts.map(p=>p.group))]
  let current,drag,rot
  function place(node,p){
    node.style.left=(50+p.x*100/width)+'%'
    node.style.top=(50-p.y*100/height)+'%'
  }
  function choose(p){
    if(current)keys.get(current).removeAttribute('aria-pressed')
    current=p;rot=p.rotation
    keys.get(p).setAttribute('aria-pressed','true')
    pick.value=p.ref
    lock.textContent=p.mode==='lock'?'解除锁定':'锁定位置'
    rotate.disabled=lock.disabled=p.protected||p.source!=='library'
    describe()
  }
  function describe(){
    const p=current,mode=p.protected?'受保护':p.mode==='lock'?'锁定位置':p.connector?'沿边微调':'区域偏好'
    info.textContent=[p.ref,p.group,mode,({left:'左侧',right:'右侧',top:'上侧',bottom:'下侧'})[p.edge],
      p.source==='library'?p.w.toFixed(2)+' × '+p.h.toFixed(2)+' mm · '+rot+'°':p.source==='pads'?'仅有焊盘范围':'外形待核实',
      p.outside?'靠近板界，待核对':p.overlap?'占位重叠，待排布':''].filter(Boolean).join(' · ')
  }
  function send(x,y,mode){
    if(current.protected)return
    submit({ref:current.ref,x,y,mode:mode||(current.connector?'edge':'prefer'),rotation:rot})
  }
  const lock=button('锁定位置',()=>send(current.x,current.y,current.mode==='lock'?undefined:'lock'))
  const rotate=button('旋转 90°',()=>{rot=(rot+90)%360;send(current.x,current.y,'lock')})
  const undo=button('撤销调整',()=>restore(plan.history.at(-1)))
  undo.disabled=!plan.history?.length
  pick.onchange=()=>choose(parts.find(p=>p.ref===pick.value))
  for(const p of parts){
    const b=button(p.ref,()=>choose(p),'pre-item')
    b.title=p.ref+' · '+p.group
    b.style.setProperty('--h',String((groups.indexOf(p.group)*53+178)%360))
    b.dataset.ref=p.ref
    if(scaled){
      const [w,h]=p.rotation%180?[p.h,p.w]:[p.w,p.h]
      b.style.width=(w/width*100)+'%';b.style.height=(h/height*100)+'%'
      if(w/width<.09||h/height<.06)b.classList.add('small-part')
    }
    keys.set(p,b);place(b,p)
    const option=el('option',p.ref+' · '+p.group);option.value=p.ref;pick.append(option)
    b.onpointerdown=e=>{
      choose(p)
      if(e.button!==0||p.protected||p.mode==='lock'||drag)return
      b.setPointerCapture(e.pointerId)
      drag={p,id:e.pointerId,x:e.clientX,y:e.clientY,rect:board.getBoundingClientRect()}
    }
    b.onpointermove=e=>{
      if(p!==drag?.p||drag.id!==e.pointerId)return
      const {rect,x,y}=drag
      if(Math.hypot(e.clientX-x,e.clientY-y)<4)return
      const clamp=t=>Math.min(.49,Math.max(-.49,t))
      drag.next={x:clamp((e.clientX-rect.left)/rect.width-.5)*width,y:clamp(.5-(e.clientY-rect.top)/rect.height)*height}
      place(b,drag.next)
    }
    b.onpointerup=e=>{
      if(p!==drag?.p||drag.id!==e.pointerId)return
      const next=drag.next
      drag=null;place(b,p)
      if(next)send(next.x,next.y)
    }
    b.onpointercancel=()=>{drag=null;place(b,p)}
    b.onkeydown=e=>{
      const delta={ArrowLeft:[-1,0],ArrowRight:[1,0],ArrowUp:[0,1],ArrowDown:[0,-1]}[e.key]
      if(!delta||e.repeat||p.mode==='lock'||p.protected)return
      e.preventDefault();choose(p);send(p.x+delta[0]*.25,p.y+delta[1]*.25)
    }
    board.append(b)
  }
  choose(parts.find(p=>p.ref===selected)||parts[0])
  actions.append(lock,rotate,undo)
  root.append(el('div',width+' × '+height+' mm · '+(preview.fixed?'固定板框':'预计板框')+' · '+(scaled?'库封装外框':'非实际比例'),'pre-caption'),
    stage,pick,info,actions,el('div','拖动调整，方向键微调。接口沿板边避让，锁定后保持位置和角度。正式布局后再核对。','pre-caption'))
  return root
}
