const $=id=>document.getElementById(id)
let course=null,frames=[],idx=0,loop=null,live=false
const range=$('scrub'),canvas=$('graph')
const ctx=canvas.getContext('2d')
export function clearRace(){stop();live=false;course=null;frames=[];idx=0;render()}
export function startCourse(c){clearRace();course=c;live=true;render()}
export function more(data){if(!live||!course)return;frames.push(...data);idx=frames.length-1;render()}
export function finish(){live=false;render()}
export function restore(data){startCourse(data.course);more(data.frames);finish()}
function stop(){if(loop)cancelAnimationFrame(loop);loop=null;$('play').textContent='回放'}
range.oninput=()=>{stop();idx=Number(range.value);render()}
$('play').onclick=()=>{
 if(!frames.length||live)return
 if(loop){stop();return}
 if(idx===frames.length-1)idx=0
 const t0=performance.now()-1000*frames[idx].t
 function play(t){
  while(idx<frames.length-1&&1000*frames[idx+1].t<=t-t0)idx++
  render()
  if(idx===frames.length-1){stop();return}
  loop=requestAnimationFrame(play)
 }
 $('play').textContent='暂停';loop=requestAnimationFrame(play)
}
$('peak').onclick=()=>{stop();idx=frames.reduce((j,f,i)=>Math.abs(f.errorMm)>Math.abs(frames[j].errorMm)?i:j,0);render()}
new ResizeObserver(()=>render()).observe(canvas.parentElement)
export function render(){
 const w=canvas.clientWidth,h=canvas.clientHeight,r=Math.min(devicePixelRatio,2)
 if(!w||!h)return
 if(canvas.width!==Math.round(w*r)||canvas.height!==Math.round(h*r)){canvas.width=Math.round(w*r);canvas.height=Math.round(h*r)}
 ctx.setTransform(r,0,0,r,0,0);ctx.clearRect(0,0,w,h)
 const f=frames[idx]
 range.max=Math.max(0,frames.length-1);range.value=idx
 for(const target of [range,$('play'),$('peak')])target.disabled=!f||live
 $('empty').hidden=!!f
 if(!f){$('readings').textContent='';return}
 const pts=course.points
 const xx=pts.map(p=>p[0]),yy=pts.map(p=>p[1])
 const x0=Math.min(...xx),x1=Math.max(...xx),y0=Math.min(...yy),y1=Math.max(...yy)
 const s=Math.min((w-36)/(x1-x0+360),(h-96)/(y1-y0+360))
 const style=getComputedStyle(document.body)
 ctx.save();ctx.translate(w/2,(h-76)/2);ctx.scale(s,-s);ctx.translate(-(x0+x1)/2,-(y0+y1)/2)
 function stroke(path,color,width){
  ctx.beginPath();ctx.strokeStyle=color;ctx.lineWidth=width;ctx.lineJoin=ctx.lineCap='round'
  for(const [x,y] of path)ctx.lineTo(x,y)
  ctx.stroke()
 }
 stroke(pts,'#c0cfca',222);stroke(pts,'#fcfcf7',216);stroke(pts,'#253237',20)
 stroke(frames.slice(0,idx+1).map(p=>[p.probeX,p.probeY]),'#f29834',2.5/s)
 ctx.translate(f.x,f.y);ctx.rotate(f.yaw)
 if(course.parts?.length){
  for(const part of course.parts){
   const [x,y]=part.center,[w,h]=part.size
   ctx.fillStyle=part.id==='plate'?'#08756b':'#142631'
   ctx.fillRect(x-w/2,y-h/2,w,h)
  }
  course.sensors.forEach(([x,y],i)=>{
   ctx.fillStyle=f.bits&(1<<i)?'#ffbe46':'#06322b'
   ctx.fillRect(x-4,y-4,8,8)
  })
 }else{
  ctx.fillStyle='#08756b';ctx.fillRect(-26,-20,52,40)
 }
 ctx.fillStyle='#fff';ctx.beginPath();ctx.moveTo(18,0);ctx.lineTo(-22,-22);ctx.lineTo(-22,22);ctx.fill()
 ctx.restore()
 ctx.fillStyle=style.getPropertyValue('--sub');ctx.font='12px Microsoft YaHei'
 ctx.fillText((live?'计算中':loop?'结果回放':'仿真记录')+'   '+f.t.toFixed(2)+' s    ·    橙色为探头轨迹',14,18)
 const chartY=h-38,dx=(w-30)/Math.max(1,frames.length-1),scale=30/Math.max(5,...frames.map(p=>Math.abs(p.errorMm)))
 stroke([[15,chartY],[w-15,chartY]],style.getPropertyValue('--grid'),1)
 stroke(frames.map((p,i)=>[15+i*dx,chartY-p.errorMm*scale]),style.getPropertyValue('--accent'),1.6)
 stroke([[15+idx*dx,chartY-30],[15+idx*dx,chartY+30]],'#de802e',1.5)
 const readings=[['左 → 右',f.bits.toString(2).padStart(5,'0').split('').reverse().join('')],['偏差 mm',f.errorMm.toFixed(2)],['速度 mm/s',f.speedMmS.toFixed(0)],['左右轮 %',Math.round(100*f.left)+' / '+Math.round(100*f.right)]]
 $('readings').innerHTML=readings.map(([k,v])=>'<span>'+k+'<strong>'+v+'</strong></span>').join('')
}
