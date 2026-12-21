import fs from 'node:fs'
import path from 'node:path'
import {atomicWrite} from '../../runtime/project-store.js'
import {digest} from './native.js'
import {rankPassed} from './comparison.js'

// Deliberately conservative. No name, coordinate, CAD document or prompt is
// serialized. Even a single changed connection, slot or lock invalidates reuse.
const version='layout-review-v2'
const ttl=30*86400000
const codes=['ROUTING_FAILED','SEARCH_BUDGET_EXCEEDED','LAYOUT_CONFLICT']
function history(dir){
  try {
    const rows=JSON.parse(fs.readFileSync(path.join(dir,'routing-experience.json'),'utf8'))
    return Array.isArray(rows)?rows.filter(r=>r?.version===version&&/^[a-f0-9]{64}$/.test(r.key)&&
      /^[a-f0-9]{64}$/.test(r.proof)&&/^[a-z-]{1,32}$/.test(r.strategy)&&Number.isFinite(r.time)&&
      [r.measured,r.alternative].every(a=>Array.isArray(a)&&a.length===3&&a.every(Number.isFinite))):[]
  }catch{return []}
}
export function listLessons(dir){
  const now=Date.now()
  return history(dir).map(r=>({
    key:r.key,version,proof:r.proof,time:r.time,strategy:r.strategy,
    state:r.state==='revoked'?'revoked':r.state!=='verified'?'suspended':now<r.time||now-r.time>ttl?'expired':'verified',
    measured:r.measured,alternative:r.alternative,
    trials:r.trials?.filter?.(a=>typeof a==='string'&&[...codes,'PASSED','OTHER'].includes(a)).slice(0,6)??[]
  }))
}
export function revokeLesson(dir,{key,proof,time}){
  const rows=history(dir)
  const row=rows.find(r=>r.key===key&&r.proof===proof&&r.time===time)
  if(!row||row.state==='revoked')return false
  row.state='revoked'
  atomicWrite(path.join(dir,'routing-experience.json'),JSON.stringify(rows))
  return true
}
export function caseKey(design,raw){
  return digest(JSON.stringify([version,design,raw.pads]))
}

export function routingExperience(dir,key,enabled=true,now=Date.now()){
  const off={order:layouts=>layouts,record:()=>{},disable:()=>{}}
  if(!enabled||!dir||!/^[a-f0-9]{64}$/.test(key))return off
  const file=path.join(dir,'routing-experience.json')
  const read=()=>history(dir)
  const store=entry=>{
    if(read().some(r=>r.key===key&&r.state==='revoked'))return false
    try{
      atomicWrite(file,JSON.stringify([entry,...read().filter(r=>r.key!==key)].slice(0,100)))
      return true
    }catch{return false}
  }
  const row=read().find(r=>r.key===key)
  const active=row?.state==='verified'&&now>=row.time&&now-row.time<=ttl&&/^[a-f0-9]{64}$/.test(row.proof)
  let hit
  return {
    order(layouts){
      if(!active||read().find(r=>r.key===key)?.state!=='verified')return layouts
      const i=layouts.findIndex(l=>l.placementSummary.selected===row.strategy)
      if(i<0)return layouts
      hit=row.strategy
      return [layouts[i],...layouts.filter((_,j)=>j!==i)]
    },
    get hit(){return hit},
    get reference(){return hit?row.proof.slice(0,12):undefined},
    disable(strategy){
      if(!hit||hit!==strategy)return
      store({...row,state:'suspended'})
    },
    record(results){
      if(read().some(r=>r.key===key&&r.state==='revoked'))return '已停用该设计的经验复用'
      const ranked=rankPassed(results)
      const [winner,other]=ranked
      if(hit&&(!ranked.some(r=>r.strategy===hit)||results.some(r=>r.strategy===hit&&!r.passed)||winner?.strategy!==hit)){
        this.disable(hit)
        return '上次策略未通过或不再最优，暂停复用'
      }
      if(!other||!other.engineering||other.preflight?.missing!==0||!winner.inputHash||winner.preflight?.missing!==0||!winner.engineering||!/^[a-f0-9]{64}$/.test(winner.sha)||
         !/^[a-z-]{1,32}$/.test(winner.strategy)||winner.inputHash!==other.inputHash)return '对照证据不足，未新增经验'
      const measure=r=>[r.lengthMm,r.viaCount,r.engineering.crossings]
      if(![...measure(winner),...measure(other)].every(Number.isFinite))return '缺少完整实测数据，未新增经验'
      const trials=results.slice(0,6).map(r=>ranked.includes(r)?'PASSED':codes.includes(r.failureCode)?r.failureCode:'OTHER')
      const data={version,key,trials,state:'verified',time:now,strategy:winner.strategy,proof:winner.sha,
        measured:measure(winner),alternative:measure(other),attempt:winner.attempt,
        failures:results.filter(r=>!r.passed).map(r=>r.failureCode).filter(c=>['ROUTING_FAILED','SEARCH_BUDGET_EXCEEDED','LAYOUT_CONFLICT'].includes(c))}
      return store(data)?'本机已记录验证结果 · '+winner.sha.slice(0,12):'经验未写入，工程结果已保留'
    }
  }
}
