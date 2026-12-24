import {digest} from './native.js'

export function shortlist(layouts,inputHash){
  const queue=[],seen=new Set()
  for(const layout of layouts){
    const key=digest(JSON.stringify([inputHash,layout.width,layout.height,layout.pos]))
    if(seen.has(key))continue
    seen.add(key)
    const id='L'+(queue.length+1)
    queue.push({id,key,layout,attempt:0})
    if(queue.length===3)break
  }
  let retries=0
  return {
    next:()=>queue.shift(),
    retry(job,feedback){
      if(retries>=3||!job)return false
      retries++
      queue.push({...job,attempt:job.attempt+1,feedback})
      return true
    },
    get remaining(){return 3-retries},
    get pending(){return queue.length}
  }
}

export function engineeringMetrics(review,crossings){
  return {rails:review.routes.filter(r=>r.role!=='回流').map(({net,minMm})=>({net,minMm})),crossings}
}

export function rankPassed(results){
  const rows=results.filter(x=>x.passed&&x.readback&&x.erc===0&&x.drcCount===0&&x.ratlineCount===0&&x.opens===0&&Number.isFinite(x.cost))
  // Only compare corresponding routes from this verified netlist. This is
  // relative geometry, not an ampacity model or a substitute for DRC.
  const best=new Map()
  for(const row of rows)for(const {net,minMm} of row.engineering?.rails??[])
    if(minMm>0)best.set(net,Math.max(minMm,best.get(net)??0))
  const key=row=>{
    const widths=new Map(row.engineering?.rails.map(p=>[p.net,p.minMm]))
    const losses=[...best].map(([n,w])=>1-(widths.get(n)||0)/w)
    return [row.preflight?.missing??0,Math.max(0,...losses),losses.reduce((a,b)=>a+b,0),row.engineering?.crossings??0,row.cost]
  }
  const keys=new Map(rows.map(r=>[r,key(r)]))
  return rows.sort((a,b)=>{
    const x=keys.get(a),y=keys.get(b)
    for(let i=0;i<x.length;i++)if(Math.abs(x[i]-y[i])>1e-8)return x[i]-y[i]
    return a.id.localeCompare(b.id)
  })
}

export function explainChoice(winner,rows){
  const compared=rows.filter(r=>r!==winner).map(r=>{
    const diff=(a,b)=>((a-b)>0?'+':'')+Number((a-b).toFixed(3))
    const changes=winner.engineering.rails.flatMap(p=>{
      const prev=r.engineering.rails.find(q=>q.net===p.net)?.minMm
      return prev===p.minMm?[]:[p.net+' '+(prev??'未知')+'→'+(p.minMm??'未知')+' mm']
    })
    const area=winner.width*winner.height-r.width*r.height
    if(Number.isFinite(area)&&area)changes.push('板面积 '+diff(area,0)+' mm²')
    return '对比 '+r.id+' · '+[...changes,'线长 '+diff(winner.lengthMm,r.lengthMm)+' mm','过孔 '+diff(winner.viaCount,r.viaCount),'器件下穿线 '+diff(winner.engineering.crossings,r.engineering.crossings)].join('，')
  })
  return ['优先减少物料缺项、关键网络相对缩窄和器件下穿线，再比较布局、线长和过孔。载流与采购成本待核',...compared].join('。')
}


// A resumed candidate may finish the current pass. It cannot acquire a new
// layout queue or use the retries already committed by other candidates.
export function routingAttemptLimit(checkpoint,maximum){
  const state=checkpoint?.retryParams
  if(!state?.compareSeed)return maximum
  const remaining=state.sharedRetries??0
  if(!Number.isInteger(remaining)||remaining<0||remaining>3)throw Error('候选重试预算无效')
  return Math.min(maximum,state.attempt+1+remaining)
}
