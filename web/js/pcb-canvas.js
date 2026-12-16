import {box,pointDistance,selectBox,clearance,inBox} from './geometry.js'
export const colors={TOP:'#C05241',BOTTOM:'#3F76B3',INNER_1:'#389282',INNER_2:'#9A8542',pad:'#C8A25A',silk:'#8C9BAE',outline:'#94A3B8',alert:'#E05252'}
const clamp=(v,min,max)=>Math.min(max,Math.max(min,v))
export function createCanvas(canvas,mini,{onScope,onHud,onInspect,onMode}){
  const ctx=canvas.getContext('2d'),mc=mini.getContext('2d')
  let board,W,H,s=1,ox=0,oy=0,dirty=false,mode='V',focus='',target,drag,ruler,region,space=false
  let single=false,active='TOP',hidden=new Set(),cursor=[0,0],miniMap
  const lod=()=>s<6?'overview':s<=18?'mid':'detail'
  canvas.getLodLevel=lod
  let rendered=0
  canvas.getFrameCount=()=>rendered
  function invalidate(){
    if(!dirty){dirty=true;requestAnimationFrame(()=>{dirty=false;if(board&&W&&H)draw()})}
  }
  function fit(){
    if(!board||!W||!H)return
    s=Math.min((W-96)/board.width,(H-84)/board.height)
    ox=(W-board.width*s)/2;oy=(H-board.height*s)/2
    invalidate()
  }
  function resize(){
    const w=canvas.clientWidth,h=canvas.clientHeight
    if(!w||!h)return
    const ratio=devicePixelRatio
    for(const c of [canvas,mini]){
      c.width=Math.round(c.clientWidth*ratio);c.height=Math.round(c.clientHeight*ratio)
      c.getContext('2d').setTransform(ratio,0,0,ratio,0,0)
    }
    if(W){ox+=(w-W)/2;oy+=(h-H)/2}
    W=w;H=h
    invalidate()
  }
  new ResizeObserver(resize).observe(canvas)
  function visible(o){return !o.layer||o.layer==='ALL'||!hidden.has(o.layer)&&(!single||active===o.layer)}
  function matches(o){return !focus||o.net===focus||o.ref===focus}
  function show(o){ctx.globalAlpha=matches(o)?1:0.12}
  const world=(x,y)=>[(x-ox)/s,(y-oy)/s]
  function trace(c,line){
    c.moveTo(...line[0])
    for(let i=1;i<line.length;i++)c.lineTo(...line[i])
  }
  function draw(){
    const light=document.documentElement.dataset.theme==='light'
    const ink=light?'#192E41':'#E6EDF3',mask=light?'#d6e2e5':'#102427'
    ctx.clearRect(0,0,W,H)
    ctx.fillStyle=light?'#c4cedb':'#283345'
    const grid=10**Math.ceil(Math.log10(13/s))*s
    for(let x=ox%grid;x<W;x+=grid)for(let y=oy%grid;y<H;y+=grid)ctx.fillRect(x,y,1.3,1.3)
    ctx.save();ctx.translate(ox,oy);ctx.scale(s,s)
    const level=lod(),detail=level==='detail',overview=level==='overview'
    const view={x1:-ox/s,y1:-oy/s,x2:(W-ox)/s,y2:(H-oy)/s}
    ctx.strokeStyle=colors.outline;ctx.lineWidth=1.45/s;ctx.fillStyle=mask
    ctx.beginPath()
    for(const line of board.outline)trace(ctx,line)
    ctx.fill('evenodd');ctx.stroke()
    ctx.lineCap='round';ctx.lineJoin='round'
    const groups=new Map()
    for(const t of board.tracks){
      if(!visible(t)||overview&&t.width<.24&&!/USB|CAN|ETH|SWD/.test(t.net)&&!(focus&&matches(t)))continue
      if(Math.max(t.x1,t.x2)<view.x1-1||Math.min(t.x1,t.x2)>view.x2+1||Math.max(t.y1,t.y2)<view.y1-1||Math.min(t.y1,t.y2)>view.y2+1)continue
      const key=[matches(t),t.layer,t.width].join()
      if(!groups.has(key))groups.set(key,{t,path:new Path2D()})
      const path=groups.get(key).path
      path.moveTo(t.x1,t.y1);path.lineTo(t.x2,t.y2)
    }
    for(const {path,t} of [...groups.values()].sort((a,b)=>Number(matches(a.t))-Number(matches(b.t)))){
      show(t);ctx.strokeStyle=colors[t.layer]||colors.INNER_1
      ctx.lineWidth=focus&&matches(t)?Math.max(t.width,2.5/s):t.width
      ctx.stroke(path)
    }
    ctx.textAlign='center';ctx.textBaseline='middle'
    for(const c of board.components){
      if(!visible(c)||!inBox(c,view))continue
      show(c);ctx.save();ctx.translate(c.x,c.y);ctx.rotate((c.angle||0)*Math.PI/180)
      ctx.fillStyle=light?'#b9c7d1':'#16212D'
      ctx.strokeStyle=matches(c)&&focus?'#3B82F6':colors.silk
      ctx.lineWidth=(focus&&matches(c)?2:1)/s
      ctx.fillRect(-c.w/2,-c.h/2,c.w,c.h)
      ctx.strokeRect(-c.w/2,-c.h/2,c.w,c.h)
      if(c.w>=4&&c.h>=4){
        ctx.fillStyle=colors.silk
        ctx.beginPath();ctx.arc(-c.w/2+.86,-c.h/2+.86,.22,0,Math.PI*2);ctx.fill()
      }
      ctx.restore()
    }
    for(const list of [board.pads,board.vias,board.holes])for(const p of list){
      if(!visible(p)||!inBox(p,view)||overview&&!p.drill&&!(focus&&matches(p)))continue
      show(p);ctx.save();ctx.translate(p.x,p.y);ctx.rotate((p.angle||0)*Math.PI/180)
      ctx.fillStyle=focus&&matches(p)?'#F7CE7C':colors.pad
      if(p.round){ctx.beginPath();ctx.ellipse(0,0,p.w/2,p.h/2,0,0,Math.PI*2);ctx.fill()}
      else ctx.fillRect(-p.w/2,-p.h/2,p.w,p.h)
      if(p.drill){
        ctx.fillStyle=light?'#eff2f6':'#0d1117'
        ctx.beginPath();ctx.arc(0,0,p.drill/2,0,Math.PI*2);ctx.fill()
      }
      if(detail&&p.num){
        if(p.h>p.w)ctx.rotate(Math.PI/2)
        ctx.font=Math.min(10/s,Math.min(p.w,p.h)*.78)+'px Consolas'
        ctx.fillStyle='#161e28'
        ctx.fillText([p.num,p.net].join(' '),0,p.drill?-p.h*.36:0,Math.max(p.w,p.h)*.97)
      }
      ctx.restore()
    }
    function label(text,x,y,size){
      ctx.font='600 '+size/s+'px Consolas,monospace'
      const w=ctx.measureText(text).width
      ctx.fillStyle=light?'#edf3f6':'#111b26'
      ctx.fillRect(x-w/2-2/s,y-size*.61/s,w+4/s,size*1.22/s)
      ctx.fillStyle=ink;ctx.fillText(text,x,y)
    }
    for(const c of board.components)if(visible(c)&&inBox(c,view)&&(detail||c.w>=4||focus&&matches(c))){
      show(c);label(c.ref,c.x,c.y+(detail&&c.h<3?-c.h:0),detail?12:overview?9:11)
    }
    if(!overview&&!detail){
      const seen=new Set()
      for(const t of board.tracks)if(visible(t)&&matches(t)&&!seen.has(t.net)&&/^(3V3|VIN|CAN_H|USB_DP|ETH_TX\+)$/.test(t.net)&&Math.abs(t.x1-t.x2)>7){
        seen.add(t.net);show(t);label(t.net,(t.x1+t.x2)/2,t.y1,10)
      }
    }
    ctx.globalAlpha=1
    if(region){
      const {x1,y1,x2,y2}=region
      ctx.lineWidth=1.5/s;ctx.strokeStyle='#3B82F6';ctx.fillStyle='#3B82F622'
      ctx.fillRect(x1,y1,x2-x1,y2-y1);ctx.strokeRect(x1,y1,x2-x1,y2-y1)
    }
    let telemetry=''
    if(ruler){
      const [a,b=ruler[0]]=ruler,dx=b[0]-a[0],dy=b[1]-a[1]
      ctx.strokeStyle='#3B82F6';ctx.lineWidth=2/s
      ctx.beginPath();trace(ctx,[a,b]);ctx.stroke()
      for(const [x,y] of [a,b])ctx.strokeRect(x-3/s,y-3/s,6/s,6/s)
      telemetry='ΔX '+dx.toFixed(3)+'   ΔY '+dy.toFixed(3)+'   d '+Math.hypot(dx,dy).toFixed(3)+' mm'
    }else if(detail&&target?.gap!=null)telemetry='线宽 '+target.width.toFixed(3)+' mm · 最小间距 '+target.gap.toFixed(4)+' mm'
    ctx.restore()
    const z=Math.min(150/board.width,98/board.height),x=(168-board.width*z)/2,y=(116-board.height*z)/2
    miniMap={z,x,y}
    mc.clearRect(0,0,168,116);mc.save();mc.translate(x,y);mc.scale(z,z)
    mc.beginPath();for(const line of board.outline)trace(mc,line)
    mc.fillStyle=mask;mc.fill();mc.strokeStyle=colors.outline;mc.lineWidth=1/z;mc.stroke()
    mc.fillStyle=colors.silk
    for(const c of board.components)mc.fillRect(c.x-c.w/2,c.y-c.h/2,c.w,c.h)
    mc.strokeStyle='#3B82F6';mc.fillStyle='#3B82F62A'
    const r=[view.x1,view.y1,W/s,H/s]
    mc.fillRect(...r);mc.strokeRect(...r);mc.restore()
    onHud({level,s,cursor,telemetry,active,single})
    rendered++
  }
  function spotlight(query,item){
    const key=query.trim().toUpperCase()
    const ref=board.components.find(o=>o.ref.toUpperCase()===key)
    const net=board.nets.find(n=>n.toUpperCase()===key)
    focus=ref?.ref||net||''
    region=null;target=item||ref||null
    if(target?.width&&'x1' in target){
      let gap=Infinity
      for(const o of [...board.tracks,...board.pads])if(o.net!==target.net&&(o.layer===target.layer||o.layer==='ALL'))gap=Math.min(gap,clearance(target,o))
      if(Number.isFinite(gap))target={...target,gap}
    }
    canvas.dataset.spotlight=focus
    onScope(ref?{refs:[ref.ref]}:net?{nets:[net]}:null)
    onInspect(target||net&&{net,trackCount:board.tracks.filter(t=>t.net===net).length})
    invalidate()
  }
  function tool(k){mode=k;ruler=null;onMode(k);canvas.style.cursor=k==='V'?'default':'crosshair';invalidate()}
  canvas.oncontextmenu=e=>e.preventDefault()
  canvas.onwheel=e=>{
    e.preventDefault()
    if(!board)return
    const [x,y]=world(e.offsetX,e.offsetY)
    s=clamp(s*Math.exp(-e.deltaY*.0017),.05,220)
    ox=e.offsetX-x*s;oy=e.offsetY-y*s;invalidate()
  }
  canvas.onpointerdown=e=>{
    if(!board)return
    canvas.setPointerCapture(e.pointerId)
    const point=world(e.offsetX,e.offsetY)
    if(e.button||space){drag={pan:true,x:e.offsetX-ox,y:e.offsetY-oy};return}
    if(mode==='B'){spotlight('');drag={point};return}
    if(mode==='M'){ruler=ruler?.length===1?[ruler[0],point]:[point];invalidate();return}
    const [x,y]=point,hit={x1:x,y1:y,x2:x,y2:y}
    const o=[...board.vias,...board.pads,...board.components].find(p=>visible(p)&&inBox(p,hit))||
      board.tracks.find(t=>visible(t)&&pointDistance(x,y,t)<t.width/2+3/s)
    spotlight(o?.net||o?.ref||'',o)
  }
  canvas.onpointermove=e=>{
    cursor=world(e.offsetX,e.offsetY)
    if(drag?.pan){ox=e.offsetX-drag.x;oy=e.offsetY-drag.y}
    if(drag?.point){
      const [a,b]=drag.point,[x,y]=cursor
      region={x1:Math.min(a,x),y1:Math.min(b,y),x2:Math.max(a,x),y2:Math.max(b,y)}
    }
    if(drag)invalidate()
    else onHud({cursor})
  }
  canvas.onpointerup=()=>{
    if(drag?.point&&region){onScope(selectBox(board,region));tool('V')}
    drag=null
  }
  function jump(e){
    if(!miniMap)return
    const {x,y,z}=miniMap
    ox=W/2-(e.offsetX-x)*s/z;oy=H/2-(e.offsetY-y)*s/z;invalidate()
  }
  mini.onpointerdown=e=>{mini.setPointerCapture(e.pointerId);jump(e)}
  mini.onpointermove=e=>{if(e.buttons)jump(e)}
  window.addEventListener('keydown',e=>{
    if(!canvas.clientWidth||!board||/INPUT|TEXTAREA|SELECT/.test(e.target.tagName)||e.ctrlKey||e.altKey)return
    const k=e.key.toUpperCase()
    if(k===' '){space=true;e.preventDefault()}
    if(['V','M','B'].includes(k))tool(k)
    if(k==='K')fit()
    if(k==='S'&&e.shiftKey)api.toggle()
    if(k==='ESCAPE'){spotlight('');tool('V')}
  })
  window.addEventListener('keyup',e=>{if(e.key===' ')space=false})
  const api={fit,tool,spotlight,invalidate,getLodLevel:lod,
    load(b){board=b;hidden.clear();single=false;active=b.layers[0];resize();tool('V');spotlight('');fit()},
    toggle(){single=!single;invalidate()},
    layer(l,show){if(show===undefined){active=l;hidden.delete(l)}else if(show)hidden.delete(l);else hidden.add(l);invalidate()}
  }
  return api
}
