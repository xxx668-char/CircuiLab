import {drivePlacement} from './drive-placement.js'
import {placeBoard,canAutoSize} from './placement.js'
import {layoutReview} from './layout-review.js'
import {checkLayout} from './measure.js'
import {LayoutConflict} from './router.js'
import {supplyPin} from './placement-hints.js'

const labels = {'drive-compact':'保留驱动分区并收紧板框',drive:'电机输出与控制总线分区','drive-inline':'缩短控制路径','drive-wide':'拉开电机与逻辑分区',balanced:'功能分区', local:'引脚就近', channels:'预留走线通道',zones:'接口分区',compact:'紧凑分区',adaptive:'按接口密度收紧板框',sparse:'按器件与接口收紧板框'}
const round = n => +n.toFixed(3)
const distance = (a,b) => Math.hypot(a.x-b.x, a.y-b.y)
const clock = /OSC|XTAL|HSE|LSE/i
const rail = /^(?:GND|[APD]?V(?:DD|CC)|VIN|VBUS|VOUT|\+?\d+(?:V\d*|\.\d+V))$/i

// A minimum spanning tree on the actual pads approximates unrouted demand.
// Do not count every possible pair on a multi-pin bus as an independent wire.
function tree(pads) {
  const edges = []
  if (pads.length < 2) return edges
  const pending = pads.slice(1).map(p => ({p, d:Infinity}))
  let a = pads[0]
  while (pending.length) {
    let next = 0
    for (const [i,entry] of pending.entries()) {
      const d = distance(a, entry.p)
      if (d < entry.d) { entry.d = d; entry.from = a }
      if (entry.d < pending[next].d) next = i
    }
    const [{p, d, from}] = pending.splice(next,1)
    if (d > 0) edges.push({a:from,b:p,d})
    a = p
  }
  return edges
}

const side = (a,b,p) => (b.x-a.x)*(p.y-a.y)-(b.y-a.y)*(p.x-a.x)
function crosses({a,b},{a:c,b:d}) {
  return side(a,b,c)*side(a,b,d) < -1e-8 && side(c,d,a)*side(c,d,b) < -1e-8
}

function routeDemand(layout) {
  const nets = new Map()
  for (const p of Object.values(layout.pads)) {
    if (!p.net || p.net==='GND') continue
    if (!nets.has(p.net)) nets.set(p.net,[])
    nets.get(p.net).push(p)
  }
  const edges = [], cells = new Map()
  let wireEstimateMm = 0, crossings = 0, clockMm = 0
  for (const [net,pads] of nets) {
    for (const e of tree(pads)) {
      wireEstimateMm += e.d
      if (clock.test(net)) clockMm += e.d
      if (rail.test(net)) continue
      for (const prior of edges) if (prior.a.net !== net && crosses(prior,e)) crossings++
      edges.push(e)
      // Count distinct signal nets sharing each 3 mm tile, independent of the
      // number of pads or samples on one net. These are estimates, not DRC.
      const steps = Math.ceil(e.d)
      for (let i=0; i<=steps; i++) {
        const x = e.a.x+(e.b.x-e.a.x)*i/steps, y = e.a.y+(e.b.y-e.a.y)*i/steps
        const id = Math.floor((x+layout.width/2)/3)+','+Math.floor((y+layout.height/2)/3)
        if (!cells.has(id)) cells.set(id,new Set())
        cells.get(id).add(net)
      }
    }
  }
  let crowding = 0
  for (const tile of cells.values()) crowding += Math.max(0,tile.size-3)**2
  return {wireEstimateMm:round(wireEstimateMm),clockMm:round(clockMm),crossings,crowding}
}

function criticalDistances(layout,design) {
  const distances = new Map()
  const pads = Object.values(layout.pads)
  let returnMm = 0
  const caps = new Set(pads.filter(p=>/^C\d/.test(p.ref) && p.net==='GND').map(p=>p.ref))
  const targets = new Map()
  for(const c of design.parts) if (caps.has(c.ref) && c.near && c.nearPin!=null) {
    const id = c.near+'.'+c.nearPin
    if (!targets.has(id)) targets.set(id,new Set())
    targets.get(id).add(c.ref)
  }
  for (const p of pads) {
    if (!p.net || p.net==='GND' || !/^U\d/.test(p.ref) || !supplyPin(p.pinName)) continue
    // Include output reservoirs on VOUT and op-amp V+ supplies even when
    // they are not part of the standard bypass warning list.
    const matches = pads.filter(o=>o.net===p.net && caps.has(o.ref)
      && (!targets.has(p.id) || targets.get(p.id).has(o.ref)))
    if (!matches.length) continue
    const near = matches.reduce((a,b)=>distance(p,a)<=distance(p,b)?a:b)
    distances.set(p.id,round(distance(p,near)))
    if (targets.get(p.id)?.size>1)
      distances.set(p.id+'-bank',round(matches.reduce((sum,o)=>sum+distance(p,o),0)))
    // Estimate the return side of this same capacitor. This is pad proximity,
    // not a field solver or a prediction of current flow in a copper plane.
    const returns = pads.filter(o=>o.net==='GND' && o.ref===p.ref)
    const grounds = pads.filter(o=>o.net==='GND' && o.ref===near.ref)
    if (returns.length) returnMm += Math.min(...returns.flatMap(o=>grounds.map(g=>distance(o,g))))
  }
  for (const c of design.parts) {
    if (!Object.values(c.pins).includes('GND')) continue
    for (const p of pads) {
      if (p.ref!==c.ref || !p.net || p.net==='GND') continue
      if (/^C\d/.test(c.ref) && c.near && rail.test(p.net) && !/^U\d/.test(c.near)) {
        const matches = pads.filter(o=>o.net===p.net && o.ref===c.near)
        if (matches.length) distances.set(p.id,round(Math.min(...matches.map(o=>distance(p,o)))))
      }
      if (!/^R\d/.test(c.ref)) continue
      const cc = pads.find(o=>o.isEdgeConnector && o.net===p.net && /^CC[12]$/i.test(o.pinName))
      if (cc) distances.set(cc.id+'-'+p.id,round(distance(cc,p)))
    }
  }
  return {pins:distances,returnMm:round(returnMm)}
}

// Largest free rectangle on the exact rectangle boundaries. Round holes are
// bounded conservatively. Balance measures left/right and top/bottom area of
// the actual packages clipped to the board, not their common bounding box.
export function placementSpace(layout) {
  const {width,height}=layout
  const X=width/2,Y=height/2
  const xs=new Set([-X,X]), ys=new Set([-Y,Y]), rectangles=[]
  let area=0, dx=0, dy=0
  function add(x0,y0,x1,y1,body=false) {
    x0=Math.max(x0,-X);y0=Math.max(y0,-Y)
    x1=Math.min(x1,X);y1=Math.min(y1,Y)
    if(!(x0<x1&&y0<y1))return
    xs.add(x0);xs.add(x1);ys.add(y0);ys.add(y1)
    rectangles.push({x0,x1,y0,y1})
    if(!body)return
    area+=(x1-x0)*(y1-y0)
    dx+=(Math.abs(x1)-Math.abs(x0))*(y1-y0)
    dy+=(Math.abs(y1)-Math.abs(y0))*(x1-x0)
  }
  for(const {box:{x,y,w,h}} of Object.values(layout.footprints??{}))
    add(x-w/2,y-h/2,x+w/2,y+h/2,true)
  for(const [x,y] of layout.holes??[])add(x-3.8,y-3.8,x+3.8,y+3.8)
  for(const h of [...(layout.footprintHoles??[]),...(layout.keepouts??[]),...(layout.repairAvoid??[])]) {
    if (h.x0!=null) add(h.x0,h.y0,h.x1,h.y1)
    else if(h.x2!=null) add(h.x1,h.y1,h.x2,h.y2)
    else {
      const rx=h.r??(h.w?h.w/2:0.35),ry=h.r??(h.h?h.h/2:0.35)
      add(h.x-rx,h.y-ry,h.x+rx,h.y+ry)
    }
  }
  const sorted=set=>[...set].sort((a,b)=>a-b)
  const x=sorted(xs),y=sorted(ys), cols=x.length-1, bars=new Float64Array(cols+1)
  const index=new Map(x.map((v,i)=>[v,i]))
  const mask=new Uint8Array(cols)
  let largest=0
  for(let j=1;j<y.length;j++){
    mask.fill(0)
    for(const r of rectangles) if(r.y0<y[j] && r.y1>y[j-1])
      mask.fill(1,index.get(r.x0),index.get(r.x1))
    const stack=[]
    for(let i=0;i<=cols;i++){
      if(i<cols)bars[i]=mask[i]?0:bars[i]+y[j]-y[j-1]
      while(stack.length && bars[stack.at(-1)]>bars[i]) {
        const h=bars[stack.pop()]
        largest=Math.max(largest,h*(x[i]-x[(stack.at(-1)??-1)+1]))
      }
      stack.push(i)
    }
  }
  return {largestEmptyRatio:round(largest/(width*height)),balanceRatio:area?round(1-Math.hypot(dx,dy)/(area*Math.SQRT2)):0}
}

// Lower is better. Give critical pin distances and clock loops greater weight
// than alignment. Opening all wires is expected before routing. Every other
// geometry error remains a blocker and final checks still run after routing.
export function assessPlacement(layout,design) {
  const geometry = checkLayout(layout)
  const errors = geometry.errors.filter(row=>row[0]!=='open')
  if (errors.length) throw new LayoutConflict('布局预检失败 '+JSON.stringify(errors.slice(0,3)),{errors:errors.slice(0,12)})
  const {aesthetics} = layoutReview(layout,design,geometry)
  const {alignedRatio,boardUtilization,centroidOffsetMm} = aesthetics
  const {pins,returnMm} = criticalDistances(layout,design)
  const criticalMm = round([...pins.values()].reduce((a,b)=>a+b,0))
  const demand = routeDemand(layout)
  const space=placementSpace(layout)
  const metrics = {...demand,...space,width:layout.width,height:layout.height,criticalMm,returnMm,alignedRatio,
    boardUtilization:Math.min(1,boardUtilization),centroidOffsetMm}
  const uneven=space.largestEmptyRatio+(1-space.balanceRatio)
  const score = round(demand.wireEstimateMm + demand.clockMm*3 + (criticalMm+returnMm)*4
    + demand.crossings*4 + demand.crowding*0.35 + centroidOffsetMm
    + (1-(alignedRatio??1))*4 + (100-aesthetics.score)*0.2 + uneven*Math.sqrt(layout.width*layout.height)*0.7)
  return {score,metrics,pins}
}

export function chooseLayout(original,design,attempt=0,repair={}, {onCandidate,signal,strategy:restore,policy='balanced',onRanked}={}) {
  signal?.throwIfAborted()
  const frozen = design.dip40 || design.moduleFit || design.parts.every(c=>c.locked || c.fixed)
  const strategies = frozen ? ['balanced'] : ['balanced','local','channels']
  if(!frozen&&design.parts.some(p=>/^C\d/.test(p.ref)&&p.nearPin!=null&&!p.fixed&&!p.locked))strategies.push('bypass')
  if(!frozen&&!attempt&&design.parts.some(p=>/^TB6612FNG/i.test(p.device)))strategies.unshift('drive')
  const ports = design.parts.filter(c=>c.autoCoord && c.edge).length
  if (!frozen && ports>=3) strategies.push('zones')
  const auto=!frozen&&canAutoSize(design,attempt,repair)
  if (auto) {
    if(ports>=3) strategies.push('compact','adaptive')
    // Port count alone cannot tell whether the model guessed an oversized outline.
    // sparseSpan rejects an already dense design before trying a tighter fit.
    strategies.push('sparse')
  }
  const fitBase=typeof restore==='string'&&/^(?:half|fit)-/.test(restore)?restore.replace(/^(?:half|fit)-/,''):null
  const motor=strategies.includes('drive')
  if(motor&&auto&&(policy==='compare'||policy==='compact'||restore==='drive-compact'))strategies.push(...(policy==='compare'?['drive-inline','drive-wide']:[]),'drive-compact')
  const extra=frozen?[]:[['inlet','aligned',...(motor?['drive-inline']:[])],['fanout',...(motor?['drive-wide']:[]),...(auto?strategies.filter(s=>!s.startsWith('drive')).map(s=>'fit-'+s):[])]]
  if (restore!==undefined && !strategies.includes(restore) && !extra.flat().includes(restore)&& !(auto&&strategies.includes(fitBase))) throw Error('无法恢复指定的布局方案')
  const candidates = [], seen = new Map()
  const eligible=[]
  let rounds=0
  let firstError, reference, best
  function* trials(){
    if(restore){yield restore;return}
    yield* strategies
    if(auto&&best&&best.strategy!=='sparse'&&!best.strategy.startsWith('drive')){
      const original=best.strategy
      // Preserve routing space between the original outline and the tightest
      // edge fit. Both trials still go through the same electrical checks.
      if(policy==='compare')yield 'half-'+original
      yield 'fit-'+original
    }
    if(policy!=='compare')return
    for(const group of extra){
      if(eligible.length>=3)break
      rounds++
      for(const name of group)if(!candidates.some(c=>c.strategy===name))yield name
    }
  }
  for (let strategy of trials()) {
    signal?.throwIfAborted()
    const row = {strategy,round:rounds,label:strategy.startsWith('half-')?'收紧板边并保留布线余量':({bypass:'去耦焊盘就近',inlet:'稳压输入就近',aligned:'阻容对齐',fanout:'保留扇出空间'})[strategy]||labels[strategy]||'按封装逐边收紧'}
    candidates.push(row)
    let layout, evaluation
    try {
      layout = strategy.startsWith('drive')?drivePlacement(original,design,signal,strategy):placeBoard(original,design,attempt,repair,{strategy,signal})
      if(!layout){row.rejected='未识别到可自动分区的电机接口和控制总线';continue}
      const key = JSON.stringify([layout.width,layout.height,layout.pos])
      if (seen.has(key)) {
        row.duplicateOf = seen.get(key)
        continue
      }
      seen.set(key,strategy)
      evaluation = assessPlacement({...layout,keepouts:design.keepouts,repairAvoid:repair.repairAvoid},design)
    } catch (error) {
      if (!(error instanceof LayoutConflict)) throw error
      firstError ??= error
      row.rejected = error.message.slice(0,120)
      continue
    }
    const {metrics,pins} = evaluation
    const score=round(evaluation.score+(policy==='compact'?layout.width*layout.height*0.24:
      policy==='quality'?metrics.clockMm*6+metrics.criticalMm*8+metrics.crossings*4+metrics.crowding:0))
    Object.assign(row,{score,metrics,...(layout.cuts?{cuts:layout.cuts}:{})})
    onCandidate?.(layout,'布局候选 · '+row.label+' · '+layout.width+' × '+layout.height+' mm')
    signal?.throwIfAborted()
    reference ??= evaluation
    row.pinChanges=[...pins].filter(([id,mm])=>reference.pins.has(id)&&reference.pins.get(id)!==mm)
      .map(([id,mm])=>({target:id,before:reference.pins.get(id),after:mm,unit:'mm'}))
    // A shorter estimated route must not be bought with a worse supply pin
    // distance, a longer oscillator loop or a larger outline.
    const worse = [...reference.pins].find(([id,mm])=>!pins.has(id) || pins.get(id)>mm)
    if (worse) row.rejected = worse[0]+' 关键引脚距离增加'
    else if (metrics.clockMm>reference.metrics.clockMm) row.rejected = '时钟连线估长增加'
    else if (best && (layout.width>best.layout.width || layout.height>best.layout.height)) row.rejected = '需要更大板框'
    else if (layout.cuts&&best&&[...best.pins].some(([id,d])=>!pins.has(id)||pins.get(id)>d))row.rejected='收紧后关键引脚距离增加'
    else if (layout.cuts&&best&&metrics.clockMm>best.metrics.clockMm)row.rejected='收紧后时钟回路增加'
    else {
      const candidate={layout,strategy,score,pins,metrics}
      eligible.push(candidate)
      if (!best || score<best.score)best=candidate
    }
    if (layout.dualRow) break
  }
  if (!best) throw firstError ?? new LayoutConflict('无可行布局')
  const basis=design.fixedSize?'按指定板框保留尺寸':design.mountingHoles||design.holes?.length?'保留安装孔位置':
    design.keepouts?.length?'保留禁布区':design.dip40||design.moduleFit?'保留模块排距和插接尺寸':
    !auto?'保留位置约束或重试空间':'预留接口插拔位置、封装边距和走线通道'
  for(const {layout,strategy,score} of eligible){
    layout.placementSummary = {selected:strategy,score,policy,rounds,
      basis,suggested:[design.width,design.height],areaMm2:round(layout.width*layout.height),
      reason:restore?'沿用已校验的布线断点布局':'通过布局预检，按关键引脚距离、连线估长、交叉、拥堵、空白和分布均衡度择优',candidates}
  }
  const order=eligible.sort((a,b)=>a.score-b.score)
  const pool=new Set([best])
  if(policy==='compare'){
    const area=c=>c.layout.width*c.layout.height
    const smallest=order.toSorted((a,b)=>area(a)-area(b))[0]
    if(area(smallest)<area(best))pool.add(smallest)
    // Pad access proxy: smallest package-to-package gap at a multi-pin IC.
    const gap=({layout})=>{
      const boxes=Object.entries(layout.footprints).map(([ref,f])=>({...f.box,ref}))
      let min=Infinity
      for(const a of boxes.filter(b=>/^U\d/.test(b.ref)))for(const b of boxes)if(a!==b){
        min=Math.min(min,Math.hypot(Math.max(0,Math.abs(a.x-b.x)-(a.w+b.w)/2),
          Math.max(0,Math.abs(a.y-b.y)-(a.h+b.h)/2)))
      }
      return min
    }
    const accessible=order.toSorted((a,b)=>gap(b)-gap(a))[0]
    pool.add(accessible)
    // Try different envelope sizes before a second layout of the same size.
    const intermediate=order.find(c=>c.strategy.startsWith('half-')&&c.layout.cuts?.length)
    if(intermediate&&pool.size<3){
      const base=order.find(c=>c.strategy===intermediate.strategy.slice(5))
      if(base&&area(smallest)<area(intermediate)&&area(intermediate)<area(base)){
        if(pool.size<3)pool.add(base)
        if(pool.size<3)pool.add(intermediate)
      }
    }
    for(const row of order)if(pool.size<3)pool.add(row)
  }
  onRanked?.([...pool].map(c=>c.layout))
  return best.layout
}
