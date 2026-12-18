import {camera,wheelFactor} from './viewport.js'
const $=s=>document.querySelector(s)
const esc=s=>String(s??'').replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;')
function footprint(item){
  const pads=item.previewPads?.length?item.previewPads:item.pins.map((p,i)=>{
    const n=Math.ceil(item.pins.length/2)
    return {num:p.pinNumber,x:i<n?-2:2,y:(i<n?i:item.pins.length-i-1)*1.3,w:1.4,h:.75}
  })
  const extent=(axis,sign)=>Math.max(...pads.map(p=>sign*p[axis]+Math.hypot(p.w,p.h)/2))
  const x=extent('x',-1),y=extent('y',-1),w=x+extent('x',1),h=y+extent('y',1)
  return '<svg class="footprint" role="img" aria-label="焊盘预览" viewBox="'+[-x,-y,w,h].join(' ')+'">'+pads.map((p,i)=>{
    const radius=/ellipse|oval|circle/i.test(p.shape)?Math.min(p.w,p.h)/2:0
    return '<g transform="translate('+Number(p.x)+' '+Number(p.y)+') rotate('+Number(p.angle||0)+')"><title>'+esc(p.num)+'</title>'+
      '<rect x="'+(-p.w/2)+'" y="'+(-p.h/2)+'" width="'+Number(p.w)+'" height="'+Number(p.h)+'" rx="'+radius+'" fill="'+(i?'#df9955':'#54c8b2')+'"/>'+
      (p.drill?'<circle r="'+p.drill/2+'" fill="#101721"/>':'')+'</g>'
  }).join('')+'</svg>'
}
export function bom(items,search=false){
  if(!items?.length)return ''
  return (search?'':'<h4>BOM 与封装核对</h4>')+'<div class="bom">'+items.map((c,i)=>
    '<div class="part"><div class="pad-map">'+footprint(c)+'</div><div><b>'+esc([c.ref,c.role||c.name].filter(Boolean).join(' · '))+'</b>'+
    '<div><strong>'+esc(c.part)+'</strong> · '+c.pins.length+' 引脚</div><small>'+esc(c.footprint||c.manufacturerPart)+' · '+(c.previewPads?.length?'焊盘图':'引脚示意')+'</small></div>'+
    (search?'<div class="pin-names">'+esc(c.manufacturerPart)+'<br>'+c.pins.map(p=>esc(p.pinNumber)+' '+esc(p.pinName)).join('　')+'</div><button data-use="'+i+'">引用到指令</button>':'')+'</div>').join('')+'</div>'
}
export function setupCatalog({api,safe,back}){
  let items=[]
  $('#catalogBack').onclick=()=>back()
  $('#catalogForm').onsubmit=safe(async e=>{
    e.preventDefault()
    const query=$('#catalogQuery').value.trim()
    $('#catalogItems').replaceChildren()
    $('#catalogHint').textContent='正在核验云端器件…'
    const data=await api('catalog/search?q='+encodeURIComponent(query))
    if(query!==$('#catalogQuery').value.trim())return
    items=data.items
    $('#catalogHint').textContent=data.message||('已核验 '+items.length+' 个器件')
    $('#catalogItems').innerHTML=bom(items,true)
  })
  $('#catalogItems').onclick=e=>{
    const item=items[e.target.closest('button')?.dataset.use]
    if(item)back([item.part,item.name,item.footprint,item.pins.map(p=>p.pinNumber+'='+p.pinName).join(', ')].join(' · '))
  }
}
// Display external SVG only in an image. Copy numeric hit rectangles, never SVG markup.
export function setupSheet({probe,safe,assist}){
  const host=$('#schematic'),page=$('#sheetPage')
  const toolbar=$('#sheetTools'),readout=toolbar.querySelector('[data-sheet=reset]')
  const map=$('#sheetMap'),region=map.querySelector('span')
  let anchor,viewW=0,viewH=0
  const move=camera(page,(k,dx,dy)=>{
    const text=Math.round(k*100)+'%'
    if(readout.textContent!==text)readout.textContent=text
    if(!map.hidden){
      const w=width*k,h=height*k
      region.style.cssText='width:'+100*viewW/w+'%;height:'+100*viewH/h+
        '%;left:'+(50-100*(dx+viewW/2)/w)+'%;top:'+(50-100*(dy+viewH/2)/h)+'%'
    }
  })
  let zoom=1,x=0,y=0,drag,moved=false,request=0,width=0,height=0,mode='width'
  const paint=(behavior='ease')=>move(x,y,zoom,behavior)
  const limit=(d,max)=>Math.sign(d)*Math.min(Math.abs(d),Math.max(0,max+14))
  function frame(kind,behavior){
    if(!width||host.hidden||!host.clientWidth||!host.clientHeight)return
    mode=kind
    const w=viewW=host.clientWidth,h=viewH=host.clientHeight
    const ratio=Math.max(1,w-30)/width
    zoom=kind==='width'?Math.min(3,ratio):Math.min(ratio,Math.max(1,h-34)/height)
    x=0
    y=kind==='width'?Math.max(0,(height*zoom-h)/2+14):0
    if(kind==='read'&&anchor){
      zoom=Math.max(zoom,Math.min(2,w/(anchor.w+28),h/(anchor.h+44)))
      x=limit((width/2-anchor.x)*zoom,(width*zoom-w)/2)
      y=limit((height/2-anchor.y)*zoom,(height*zoom-h)/2)
    }
    paint(behavior)
  }
  new ResizeObserver(()=>{
    if(host.hidden||!width)return
    viewW=host.clientWidth;viewH=host.clientHeight
    if(mode==='free')paint('instant')
    else frame(mode,'instant')
  }).observe(host)
  function locate(e,behavior){
    const r=map.getBoundingClientRect()
    mode='free'
    const pan=(cursor,size)=>Math.max(-1,Math.min(1,1-2*cursor))*size/2
    x=limit(pan((e.clientX-r.left)/r.width,width*zoom),(width*zoom-viewW)/2)
    y=limit(pan((e.clientY-r.top)/r.height,height*zoom),(height*zoom-viewH)/2)
    paint(behavior)
  }
  map.onpointerdown=e=>{
    e.stopPropagation()
    map.setPointerCapture(e.pointerId)
    locate(e,'ease')
  }
  map.onpointermove=e=>{if(map.hasPointerCapture(e.pointerId))locate(e,'drag')}
  map.onclick=e=>{if(!e.detail)frame('fit')}
  function magnify(ratio,u=0,v=0){
    mode='free'
    const next=Math.min(16,Math.max(.04,zoom*ratio))
    x+=(u-x)*(1-next/zoom)
    y+=(v-y)*(1-next/zoom)
    zoom=next;paint()
  }
  toolbar.onpointerdown=e=>e.stopPropagation()
  toolbar.onclick=e=>{
    const op=e.target.closest('button')?.dataset.sheet
    if(op==='width'||op==='fit'||op==='read')frame(op)
    else if(op)magnify(op==='more'?1.3:op==='less'?1/1.3:1/zoom)
  }
  let saved
  const info=$('#pinInfo')
  let selected=''
  function select(word,explicit){
    selected=word
    const pins=[...page.querySelectorAll('[data-pin]')]
    const matches=pins.filter(b=>word&&(b.dataset.net===word||b.dataset.pin.split('.')[0]===word)||b===explicit)
    for(const b of page.querySelectorAll('button'))b.classList.toggle('lit',matches.includes(b)||!!word&&b.dataset.ref===word)
    info.hidden=!matches.length
    if(info.hidden)return
    info.replaceChildren()
    const title=document.createElement('strong')
    title.textContent=(word||'NC')+' · '+matches.length+' 个引脚'
    info.append(title)
    function add(label,fn){const b=document.createElement('button');b.textContent=label;b.onclick=fn;info.append(b)}
    if(word){
      add('定位 PCB',()=>probe(word))
      add('让 AI 审阅或修改',()=>assist(word,matches.map(p=>p.dataset.pin)))
      if(matches.length===1&&matches[0].dataset.net===word&&word!=='NC'){
        const note=document.createElement('small');note.textContent='ERC 提示 · 单端网络，请核对连接';info.append(note)
      }
    }
    for(const b of matches)add(b.title,()=>{if(b.dataset.net&&b.dataset.net!==word)select(b.dataset.net,b);mode='free';zoom=Math.max(zoom,1.6);x=(width/2-b.offsetLeft-b.offsetWidth/2)*zoom;y=(height/2-b.offsetTop-b.offsetHeight/2)*zoom;paint();b.focus({preventScroll:true})})
  }
  const show=safe(async (url,focus)=>{
    const current=++request
    if(!host.hidden&&width&&page.dataset.key){
      saved={key:page.dataset.key,mode,x,y,zoom,width,height}
    }
    delete page.dataset.key
    info.hidden=true;page.replaceChildren()
    host.hidden=!url
    if(!url)return
    const doc=new DOMParser().parseFromString(await (await fetch(url)).text(),'image/svg+xml')
    if(request!==current)return
    const view=doc.documentElement.viewBox?.baseVal
    if(!view?.width||!view.height)throw Error('无效的原理图预览')
    const img=document.createElement('img')
    img.src=url;img.draggable=false
    page.replaceChildren(img)
    width=view.width;height=view.height
    anchor=null
    const scale=1
    page.style.width=view.width*scale+'px';page.style.height=view.height*scale+'px'
    for(const node of doc.querySelectorAll('[data-ref],[data-pin]')){
      const button=document.createElement('button')
      const ref=node.getAttribute('data-ref')
      if(node.hasAttribute('data-pin')){
        button.dataset.pin=decodeURIComponent(node.getAttribute('data-pin'))
        button.dataset.net=decodeURIComponent(node.getAttribute('data-net')||'')
        button.title=[button.dataset.pin,decodeURIComponent(node.getAttribute('data-name')||''),button.dataset.net||'NC'].filter(Boolean).join(' · ')
      }else button.dataset.ref=button.title=ref
      button.setAttribute('aria-label',button.title)
      for(const [k,v] of Object.entries({left:'x',top:'y',width:'width',height:'height'})){
        const n=Number(node.getAttribute(v))-(k==='left'?view.x:k==='top'?view.y:0)
        button.style[k]=n*scale+'px'
      }
      button.onclick=()=>{if(!moved)ref?probe(ref):select(button.dataset.net,button)}
      page.append(button)
    }
    const parts=Array.from(page.querySelectorAll('[data-ref]'))
    const primary=parts.find(b=>b.dataset.ref===focus)||parts.find(b=>b.dataset.ref==='U1')||parts[0]
    if(primary){
      const w=parseFloat(primary.style.width),h=parseFloat(primary.style.height)
      anchor={x:parseFloat(primary.style.left)+w/2,y:parseFloat(primary.style.top)+h/2,w,h}
    }
    viewW=host.clientWidth;viewH=host.clientHeight
    map.hidden=parts.length<2
    if(!map.hidden){
      const factor=Math.min(132/width,156/height)
      map.style.width=width*factor+'px';map.style.height=height*factor+'px'
      map.querySelector('img').src=url
    }
    page.dataset.key=url
    const samePage=saved?.key===url&&saved.width===width&&saved.height===height
    if(samePage&&saved.mode==='free'){
      mode='free';x=saved.x;y=saved.y;zoom=saved.zoom;paint('instant')
    }else frame(samePage?saved.mode:parts.length>1?'read':'width','instant')
    select(focus||'')
  })
  host.onwheel=e=>{
    e.preventDefault()
    const r=host.getBoundingClientRect()
    if(e.shiftKey||(!e.deltaY&&e.deltaX)){
      mode='free';x-=e.deltaX||e.deltaY;paint()
    }else magnify(wheelFactor(e),e.clientX-r.left-r.width/2,e.clientY-r.top-r.height/2)
  }
  host.oncontextmenu=e=>e.preventDefault()
  host.onpointerdown=e=>{
    moved=false
    drag={id:e.pointerId,u:e.clientX-x,v:e.clientY-y,ox:e.clientX,oy:e.clientY}
    if(e.button!==0)e.preventDefault()
  }
  host.onpointermove=e=>{
    if(!drag||drag.id!==e.pointerId||!e.buttons)return
    if(!moved&&Math.hypot(e.clientX-drag.ox,e.clientY-drag.oy)<=2)return
    if(!moved){host.setPointerCapture(e.pointerId);host.classList.add('panning')}
    mode='free';moved=true;x=e.clientX-drag.u;y=e.clientY-drag.v;paint('drag')
  }
  host.onpointerup=host.onpointercancel=host.onlostpointercapture=()=>{drag=null;host.classList.remove('panning')}
  info.onpointerdown=e=>e.stopPropagation()
  info.onwheel=e=>e.stopPropagation()
  window.addEventListener('keydown',e=>{
    if(host.hidden||e.target.matches('input,textarea,select'))return
    if(e.key==='Escape')select('')
    if(e.key==='0'&&e.ctrlKey){e.preventDefault();frame('fit')}
    if(e.key.toLowerCase()==='f'&&selected)info.querySelector('button:last-child')?.click()
  })
  show.select=select
  return show
}

export function planningView(items){
  return '<div class="review-panel"><h2>封装预览</h2><p>选择位号查看焊盘与引脚</p>'+
    '<div class="review-tabs">'+items.map((item,i)=>'<button data-preview="'+i+'">'+esc(item.ref)+'</button>').join('')+
    '</div><div class="review-body"></div></div>'
}
export function showPart(host,items,index=0){
  const c=items[index]
  const title=c.previewPads?.length?'焊盘布局':'仅示意引脚位置'
  host.querySelectorAll('[data-preview]').forEach(b=>b.classList.toggle('active',Number(b.dataset.preview)===index))
  host.querySelector('.review-body').innerHTML='<div class="review-map">'+footprint(c)+'<small>'+title+'</small></div><div class="pin-list">'+
    '<h3>'+esc(c.ref)+' · '+esc(c.role||c.name)+'</h3><p>'+esc(c.part)+' · '+esc(c.footprint)+'</p>'+
    '<p>'+esc(c.manufacturerPart||c.name||'型号待确认')+' · '+(c.heightMm?esc(c.heightMm)+' mm':'高度待核对')+' · '+(c.has3DModel?'库中有关联模型':'模型待核对')+'</p>'+
    c.pins.map(p=>{
      const pad=c.previewPads?.find(a=>String(a.num)===String(p.pinNumber))
      return '<div><b>'+esc(p.pinNumber)+'</b>'+esc(p.pinName)+(pad?'<small>'+Number(pad.w).toFixed(2)+' × '+Number(pad.h).toFixed(2)+' mm</small>':'')+'</div>'
    }).join('')+'</div>'
}
