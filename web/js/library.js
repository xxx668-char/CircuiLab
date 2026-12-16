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
export function setupSheet({probe,safe}){
  const host=$('#schematic'),page=$('#sheetPage')
  let zoom=1,x=0,y=0,drag,moved=false,url
  const paint=()=>page.style.transform='translate('+x+'px,'+y+'px) scale('+zoom+')'
  const hide=()=>{
    host.hidden=true
    $('#pcbTab').classList.add('active')
    $('#schTab').classList.remove('active')
  }
  $('#pcbTab').onclick=hide
  $('#schTab').onclick=safe(async()=>{
    const current=url,doc=new DOMParser().parseFromString(await (await fetch(url)).text(),'image/svg+xml')
    if(url!==current)return
    const view=doc.documentElement.viewBox?.baseVal
    if(!view?.width||!view.height)throw Error('无效的原理图预览')
    host.hidden=false
    $('#pcbTab').classList.remove('active')
    $('#schTab').classList.add('active')
    const img=document.createElement('img')
    img.src=current;img.draggable=false
    page.replaceChildren(img)
    const scale=Math.min(host.clientWidth/view.width,host.clientHeight/view.height)*.95
    page.style.width=view.width*scale+'px';page.style.height=view.height*scale+'px'
    for(const node of doc.querySelectorAll('[data-ref]')){
      const button=document.createElement('button')
      const ref=node.getAttribute('data-ref')
      button.dataset.ref=button.title=ref
      button.setAttribute('aria-label',ref)
      for(const [k,v] of Object.entries({left:'x',top:'y',width:'width',height:'height'})){
        const n=Number(node.getAttribute(v))-(k==='left'?view.x:k==='top'?view.y:0)
        button.style[k]=n*scale+'px'
      }
      button.onclick=()=>{if(!moved){hide();probe(ref)}}
      page.append(button)
    }
    zoom=1;x=y=0;paint()
  })
  host.onwheel=e=>{
    e.preventDefault()
    const next=Math.min(12,Math.max(.35,zoom*Math.exp(-e.deltaY*.0015)))
    const r=host.getBoundingClientRect()
    x+=(e.clientX-r.left-r.width/2-x)*(1-next/zoom)
    y+=(e.clientY-r.top-r.height/2-y)*(1-next/zoom)
    zoom=next;paint()
  }
  host.onpointerdown=e=>{moved=false;drag=[e.clientX-x,e.clientY-y]}
  host.onpointermove=e=>{
    if(!drag||!e.buttons)return
    const [u,v]=drag
    if(Math.hypot(e.clientX-u-x,e.clientY-v-y)>2||moved){
      moved=true;host.setPointerCapture(e.pointerId);x=e.clientX-u;y=e.clientY-v;paint()
    }
  }
  host.onpointerup=host.onpointercancel=()=>{drag=null}
  return value=>{url=value;hide();$('#viewTabs').hidden=!url}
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
    c.pins.map(p=>{
      const pad=c.previewPads?.find(a=>String(a.num)===String(p.pinNumber))
      return '<div><b>'+esc(p.pinNumber)+'</b>'+esc(p.pinName)+(pad?'<small>'+Number(pad.w).toFixed(2)+' × '+Number(pad.h).toFixed(2)+' mm</small>':'')+'</div>'
    }).join('')+'</div>'
}
