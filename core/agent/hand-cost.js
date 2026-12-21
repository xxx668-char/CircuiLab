import {digest} from '../eda/auto-board/native.js'

const int=(v,min=0,max=1000000)=>Number.isSafeInteger(v)&&v>=min&&v<=max
const blank=v=>v==null||v===''
const dateValid=s=>typeof s==='string'&&/^\d{4}-\d\d-\d\d$/.test(s)&&!isNaN(Date.parse(s))&&new Date(s).toISOString().slice(0,10)===s
export const fees=['modules','consumables','shipping','tax']
function motorInput(reviews,motors){
  if(!reviews.some(r=>r.plan.motor))return []
  return [0,1].map(i=>{
    const {voltage=null,rated=null,stall=null}=motors?.[i]||{}
    if([voltage,rated,stall].some(n=>n!==null&&(!Number.isFinite(n)||n<=0))||rated&&stall&&stall<rated)
      throw Error('请核实电机供电、额定和堵转电流')
    return {voltage,rated,stall}
  })
}
export function quoteKey(reviews,{batch=5,process='',date='',motors}={},budget=null){
  return digest(JSON.stringify([budget,batch,process,date,motorInput(reviews,motors),reviews.map(r=>r.binding)]))
}

// RMB amounts are accumulated in integer fen. Unit prices can be quoted
// to four decimal places. Round once per consolidated order line.
export function compareOrders(reviews,opts={},budget=null){
  opts={batch:budget?.batch??5,...opts}
  const {batch=5,process='',date='',parts={},fixed={},boards={},approval={}}=opts
  if(!reviews.length||!int(batch,1,10000)||typeof process!=='string'||process.length>120||
    !blank(date)&&!dateValid(date))throw Error('批量、工艺或报价日期无效')
  const motors=motorInput(reviews,opts.motors)
  const key=quoteKey(reviews,opts,budget)
  if(opts.key!==key&&[parts,fixed,boards,approval].some(o=>Object.keys(o).length))
    throw Error('修订、批量、工艺或日期变化，请重新核价')
  function money(v,digits=2){
    if(blank(v))return null
    if(typeof v!=='number'||!Number.isFinite(v)||v<0||v>1e7||+v.toFixed(digits)!==v)throw Error('请输入有效人民币金额')
    return Math.round(v*10**digits)
  }
  const rows=reviews.map(r=>{
    const missing=[]
    const lines=r.work.bom.map(p=>{
      const spec=Object.hasOwn(parts,p.part)?parts[p.part]:{}
      const {stock,spare=0,moq,pack,unit}=spec
      for(const [v,min] of [[stock,0],[spare,0],[moq,1],[pack,1]])if(!blank(v)&&!int(v,min))throw Error('库存、备料、起订与包装数量无效')
      const usage=p.qty*batch,need=blank(stock)?null:Math.max(0,usage+(spare||0)-stock)
      const buy=need===0?0:need!==null&&moq&&pack?Math.ceil(Math.max(need,moq)/pack)*pack:null
      const price=money(unit,4)
      const fen=buy===0?0:buy===null||price===null?null:Math.round(buy*price/100)
      if(fen===null)missing.push(p.part+' '+(need===null?'库存':buy===null?'起订或包装':'单价'))
      return {...p,usage,need,buy,fen,left:buy===null?null:stock+buy-usage-(spare||0)}
    })
    const costs={bare:money(boards[r.id])}
    for(const field of fees)costs[field]=money(fixed[field])
    for(const [field,value] of Object.entries(costs))if(value===null)missing.push(({bare:'裸板',modules:'模块与线束',consumables:'耗材与测试',shipping:'运费',tax:'税费'})[field])
    if(!process.trim())missing.push('工艺')
    if(!date)missing.push('报价日期')
    const knownFen=[...Object.values(costs),...lines.map(l=>l.fen)].reduce((a,b)=>a+(b??0),0)
    if(!Number.isSafeInteger(knownFen))throw Error('金额超过核算范围')
    const totalFen=missing.length?null:knownFen
    const pending=[...r.pending]
    const attest=approval[r.id]
    const reviewed=motors.every(m=>m.voltage&&m.rated&&m.stall)&&attest?.binding===r.binding&&typeof attest.evidence==='string'&&!!attest.evidence.trim()&&pending.every((_,i)=>attest.items?.[i]===true)
    const limit=budget?.limitFen
    const budgetStatus=budget?.error?'invalid':limit==null?'unset':batch!==budget.batch?'different-batch':
      knownFen>limit?'over':totalFen===null?'unknown':'within'
    const eligible=!budget?.error&&r.nativeOk&&r.work.missing.length===0&&totalFen!==null&&reviewed
    const {parts:count,through,smd,sides}=r.work
    return {id:r.id,binding:r.binding,budgetStatus,
      balanceFen:['within','over'].includes(budgetStatus)?limit-knownFen:null,lines,costs,missing,knownFen,totalFen,perBoardFen:totalFen===null?null:Math.round(totalFen/batch),
      pending,reviewed,eligible,count:count*batch,through:through*batch,smd:smd*batch,sides:sides.length,
      access:r.access.length?Math.min(...r.access.map(a=>a.gapMm)):null,risks:r.work.risks.length,
      tests:r.work.testPoints.length}
  })
  const same=reviews.every(r=>r.schHash===reviews[0].schHash&&r.plan.inputHash===reviews[0].plan.inputHash&&
    r.plan.layers===reviews[0].plan.layers&&JSON.stringify(r.work.bom)===JSON.stringify(reviews[0].work.bom))
  const ranking=same&&rows.length>1&&rows.every(r=>r.eligible)?[...rows].sort((a,b)=>a.totalFen-b.totalFen||
    a.sides-b.sides||a.risks-b.risks||(b.access??-1)-(a.access??-1)||b.tests-a.tests).map(r=>r.id):[]
  return {budget,batch,key,process,date,motors,motor:motors.length>0,rows,ranking,comparable:same}
}
