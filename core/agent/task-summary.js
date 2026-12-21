import {MAX_VIOLATIONS} from './contracts.js'
import {redact} from '../runtime/project-store.js'

export const TASK_SUMMARY_BYTES=4096
export const PCB_PROMPT_BYTES=12288
export const DESIGN_ATTEMPTS=4

const size=text=>Buffer.byteLength(text,'utf8')
const limit=(value,length)=>String(value??'').slice(0,length)
const finite=value=>Number.isFinite(value)?value:null
const powerClock=/^(?:GND|V(?:BUS|BAT|SSA?|DDA?|CC|IN|OUT)|[+]?\d+(?:V\w*|\.\d+V)|HSE|LSE|OSC|XTAL|CLK|SWD)/i

export function taskConstraints({board,design,scope={}}={}){
  const nets=board?.nets??design?.parts?.flatMap(part=>Object.values(part.pins??{}))??[]
  const scopedNets=Array.isArray(scope.nets)?scope.nets:[]
  const priority=[...new Set([...scopedNets,...(design?.diffPairs??[])
    .flatMap(pair=>Array.isArray(pair)?pair:[pair.pos,pair.neg]),...nets.filter(n=>powerClock.test(n))])]
    .filter(n=>typeof n==='string'&&n.length)
  const keyNets=[]
  for(const n of priority){
    if(keyNets.length===8||size(JSON.stringify([...keyNets,n]))>420)break
    keyNets.push(n)
  }
  return {layers:finite(board?.layers?.length||design?.layers),width_mm:finite(board?.width??design?.width),
    height_mm:finite(board?.height??design?.height),key_nets:keyNets,key_nets_total:priority.length}
}

export function relatedTarget(target,targets){
  return targets.some(item=>item===target||target.startsWith(item+'.')||item.startsWith(target+'.'))
}

// The upstream total may include advice or undisclosed rows. Report it separately
// so a bounded list never invents a count of unique blocking targets.
export function makeTaskSummary({constraints,current=null,lastVerified=null,used=0,cap=0,
  reports=[],plans=[],targets=[]}){
  const blockers=new Map()
  for(const report of reports)for(const row of report.violations){
    if(row.severity!=='error')continue
    blockers.set(JSON.stringify([row.code,row.target]),row)
  }
  const ranked=[...blockers.values()].sort((a,b)=>Number(relatedTarget(b.target,targets))-Number(relatedTarget(a.target,targets)))
  const sourceTruncated=reports.some(report=>report.total>report.violations.length)
  return {constraints,current_snapshot_ref:current,last_verified_snapshot_ref:lastVerified,
    repair_budget:{used,limit:cap,remaining:cap-used},
    blockers:{total:ranked.length,reported_findings:Math.max(0,...reports.map(report=>report.total)),
      truncated:sourceTruncated||ranked.length>MAX_VIOLATIONS,
      items:ranked.slice(0,MAX_VIOLATIONS).map(({code,target,actual,required})=>({
        code:limit(code,64),target:limit(target,80),actual:finite(actual),required:finite(required)
      }))},
    tried_plans:plans}
}

export function taskSummaryPrefix(summary,clean=redact){
  const value=clean(summary)
  const render=()=> '后端任务摘要\n'+JSON.stringify(value)+'\n'
  while(size(render())>TASK_SUMMARY_BYTES&&value.blockers.items.length>1){
    value.blockers.items.pop()
    value.blockers.truncated=true
  }
  if(size(render())>TASK_SUMMARY_BYTES)throw Error('工程任务摘要超出大小上限')
  return render()
}

export function pcbPrompt({summary,instructions,required,optional,clean}){
  const prefix=taskSummaryPrefix(summary,clean)
  const request={...clean(required),...Object.fromEntries(Object.keys(optional).map(key=>[key,[]]))}
  const render=value=>instructions+'\n'+JSON.stringify(value)
  const fits=value=>size(prefix)+size(render(value))<=PCB_PROMPT_BYTES
  while(!fits(request)){
    const field=request.note?'note':'request'
    if(!request[field])throw Error('工程任务输入超出大小上限')
    request[field]=request[field].slice(0,Math.floor(request[field].length/2))
  }
  for(const [key,entries] of Object.entries(clean(optional))){
    const recent=key==='observations'
    for(const entry of recent?entries.toReversed():entries){
      const kept=request[key]??[]
      const list=recent?[entry,...kept]:[...kept,entry]
      if(!fits({...request,[key]:list}))continue
      request[key]=list
    }
  }
  return {prefix,prompt:render(request),included:request.checks??[]}
}

function designIssue(attempt){
  const message=String(attempt?.error??'')
  const failure=/^([\w+.\/-]+) (搜索空间过大|连接|无法从)/.exec(message)
  const samples=attempt?.sampleViolations??[]
  if(failure){
    const [,target,kind]=failure
    const code=kind==='搜索空间过大'?'ROUTING_SEARCH_LIMIT':kind==='无法从'?'ROUTING_PAD_ESCAPE':'ROUTING_NO_SAFE_PATH'
    return {code,target,severity:'error',pins:samples.find(row=>row.net===target)?.pins?.slice(0,2)??[]}
  }
  const placement=message.match(/(?:保证 |给 )([A-Z]+\d+) /)
  if(placement)return {code:'PLACEMENT_SPACE',target:placement[1],severity:'error'}
  return {code:/几何/.test(message)?'GEOMETRY_CHECK_FAILED':/DRC/.test(message)?'NATIVE_DRC':'DESIGN_ATTEMPT_FAILED',
    target:'PCB',severity:'error'}
}

export function designAttemptSummary(design,{attempts=[],repairHistory=[]}={}){
  const failures=attempts.slice(0,DESIGN_ATTEMPTS).map(designIssue)
  const plans=repairHistory.slice(0,DESIGN_ATTEMPTS).map((row,index)=>{
    const failure=failures[index]
    const action=index===0?'自动布局布线':row.repair?.widenBoard?'放宽板框后重试布局布线':'重试布局布线'
    const nets=(row.repair?.priorityNets??[]).slice(0,2).map(n=>limit(n,24))
    return action+(nets.length?' '+nets.join('、'):'')+' → '+(row.passed?'PASS':failure?failure.code+' '+limit(failure.target,40):'FAIL')
  })
  const last=failures.at(-1)
  // A routing failure proves that placement already succeeded on that attempt.
  const active=last?.code==='PLACEMENT_SPACE'?[last]:failures.filter(row=>row.code!=='PLACEMENT_SPACE')
  const summary=makeTaskSummary({constraints:taskConstraints({design}),used:plans.length,cap:DESIGN_ATTEMPTS,
    reports:[{total:active.length,violations:active}],plans,targets:last?[last.target]:[]})
  return {...summary,...(last?.pins?.length?{failed_pins:last.pins.map(pin=>limit(pin,40))}:{})}
}
