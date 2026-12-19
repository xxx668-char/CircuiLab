import fs from 'node:fs'
import path from 'node:path'
import {scoped} from '../eda/erc-drc.js'
import {sha256} from '../eda/modular-edit.js'
import {executeRepairs,MAX_REPAIR_ROUNDS,parseRepairs,RejectedPlan} from './pcb-repairs.js'
import {refreshDerivedCopper} from './native-repour.js'
import {diffBoards} from '../eda/revision-diff.js'
import {atomicWrite,workspaceFile} from '../runtime/project-store.js'
import {assertContract,digestPlan,errorResult,reference,rollbackResult,taskResult,violation} from './contracts.js'
import {makeTaskSummary,taskConstraints} from './task-summary.js'
import {bypassMeasurements,checkPcbArtifact,projectGate,readDesignEvidence} from './pcb-gate.js'

export const PCB_TOOLS=['pcb_inspect','pcb_apply_plan','pcb_verify','pcb_rollback']
const readOnly=['pcb_inspect','pcb_verify']
const MAX_TARGETS=24
const APPLY_LIMIT=1+MAX_REPAIR_ROUNDS
const repairOps=new Set(['move','set_width','add_via','reroute_net'])
const noDiff=()=>({changed:0,decoupling:[]})

function summarizeDiff(before,after,design,changed){
  const previous=new Map(bypassMeasurements(before,design).map(m=>[m.pin,m.mm]))
  const decoupling=bypassMeasurements(after,design).filter(m=>previous.has(m.pin)&&m.mm!==previous.get(m.pin))
    .map(m=>({pin:m.pin,before_mm:previous.get(m.pin),after_mm:m.mm}))
  const d=diffBoards(before,after)
  return {changed,decoupling:decoupling.slice(0,10),...d.summary}
}

export function createPcbTools({source,workspace,revisionDir,scope={},mode='read',signal,withEdaLock=fn=>fn(),
  verifyNative,design=readDesignEvidence(workspace,source)}){
  const transactionId=reference(),initialRef=reference()
  const states=new Map([[initialRef,{source,changed:0}]])
  const evidence=new Map(),plans=[]
  let head=initialRef,lastVerified=null,attempts=0,targets=[]
  const tokens=new Map(),issued=new Map()
  function ref(kind,value,label=value){
    const key=JSON.stringify([kind,value])
    if(!issued.has(key)){
      const id=reference()
      issued.set(key,id)
      tokens.set(id,{kind,value,label})
    }
    return {ref:issued.get(key),kind,label:String(label).slice(0,120)}
  }
  const tools=mode==='edit'?PCB_TOOLS.slice():readOnly.slice()
  const current=()=>states.get(head)
  const input=()=>current().source
  const stale=()=>errorResult('STALE_SNAPSHOT','conflict','请使用本任务最近返回的快照引用',head)
  function inspect({kind,offset=0}={}){
    const {board}=input()
    if(!board)return errorResult('BOARD_REQUIRED','input','请打开板图',head)
    const accept=scoped(board,scope)
    const pads=board.pads.filter(accept)
    const nets=[...new Set(pads.map(p=>p.net).filter(Boolean))]
    const refs=[...new Set(pads.map(p=>p.ref).filter(Boolean))]
    if(!Number.isSafeInteger(offset)||offset<0||kind!==undefined&&!['component','net','pad'].includes(kind))
      return errorResult('INVALID_SCOPE','input','请提供有效的目标种类和页偏移',head)
    const candidates=kind==='pad'?pads.filter(p=>p.ref&&p.num).map(p=>['pad',[p.ref,String(p.num)],p.ref+'.'+p.num]):
      [...(kind==='net'?[]:refs.map(r=>['component',r])),...(kind==='component'?[]:nets.map(n=>['net',n]))]
    return assertContract({...taskResult('inspect',transactionId,head,refs.length+' 个器件 · '+nets.length+' 个网络'),
      counts:{parts:refs.length,nets:nets.length,pads:pads.length,layers:board.layers.length},
      targets:candidates.slice(offset,offset+MAX_TARGETS).map(fields=>ref(...fields)),
      ...(offset+MAX_TARGETS<candidates.length?{next_offset:offset+MAX_TARGETS}:{})})
  }
  const verify=state=>checkPcbArtifact({source:state.source,workspace,revisionDir,scope,design,signal,withEdaLock,verifyNative})
  function remember(report,kind,hash){
    const row=evidence.get(head)??{rejected:[]}
    const {violations,total}=report
    if(kind==='verify')row.verification={violations,total}
    else row.rejected.push({violations,total})
    evidence.set(head,row)
    return projectGate(report,head,hash)
  }
  function blocked(code,target,hint,hash,record=false){
    const report={checks:[{id:'format',status:'passed'},{id:'geometry',status:'failed'},
      {id:'native',status:'unavailable'}],violations:[violation(code,'error',target,null,null,hint)],total:1}
    const gate=record?remember(report,'apply',hash):projectGate(report,head,hash)
    return {gate,diff:noDiff()}
  }
  async function apply(args){
    if(exhausted())return blocked('REPAIR_BUDGET_EXHAUSTED','PCB','已用完三轮局部修复，保留当前通过门禁的快照')
    attempts++
    const reject=(code,target,hint,hash)=>blocked(code,target,hint,hash,true)
    if(args.snapshot_ref!==head)return reject('STALE_SNAPSHOT','PCB','请使用本任务最近返回的快照引用')
    if(!workspace||!revisionDir||!input().text)return reject('BOARD_REQUIRED','PCB','需要独立工程和可编辑板图')
    const before=input()
    let hash,text,changed
    try{
      const plan=parseRepairs(args.plan,tokens)
      hash=digestPlan(args.plan)
      const revised=await executeRepairs(before,plan,scope,signal)
      text=revised.text
      changed=revised.changed
    }catch(error){
      if(!(error instanceof RejectedPlan))throw error
      return reject(error.code,error.target,error.message,hash)
    }
    try{
      text=await refreshDerivedCopper(text,{source:before,scope,workspace,revisionDir,withEdaLock,signal})
    }catch{
      signal?.throwIfAborted()
      return reject('COPPER_REBUILD_REJECTED','PCB','嘉立创铺铜读回失败，已保留原快照',hash)
    }
    const candidate={...before,file:undefined,text,sha256:sha256(text)}
    const check=await verify({source:candidate})
    if(!check.checks.every(row=>row.status==='passed')){
      return {gate:remember(check,'apply',hash),diff:noDiff()}
    }
    if(before.file&&sha256(fs.readFileSync(before.file))!==sha256(before.text))
      return reject('SOURCE_CHANGED','PCB','源文件发生变化，请重新检查当前快照',hash)
    candidate.board={...check.board,proof:before.board.proof,revision:before.board.revision}
    const diff=summarizeDiff(before.board,candidate.board,design,changed)
    const totalChanged=current().changed+changed
    head=reference()
    lastVerified=head
    states.set(head,{source:candidate,check,changed:totalChanged,planHash:hash})
    return {gate:projectGate(check,head,hash),diff}
  }
  function rollback({snapshot_ref,transaction_id}){
    if(transaction_id&&transaction_id!==transactionId||!states.has(snapshot_ref))return stale()
    head=snapshot_ref
    return rollbackResult(transactionId,head,true)
  }
  async function call(tool,args={}){
    signal?.throwIfAborted()
    if(!tools.includes(tool))return errorResult('TOOL_NOT_AUTHORIZED','input','工具不在当前模式授权范围内',head)
    if(!args||typeof args!=='object'||Array.isArray(args)){
      if(tool==='pcb_apply_plan')return blocked('INVALID_PLAN','PCB','提供结构化计划对象')
      return errorResult('INVALID_ARGS','input','工具参数必须是对象',head)
    }
    if(tool==='pcb_inspect')return inspect(args)
    if(tool==='pcb_apply_plan'){
      if(exhausted())return apply(args)
      const actions=Array.isArray(args.plan)?args.plan.slice(0,16):[]
      const ops=[...new Set(actions.map(action=>action?.op).filter(op=>repairOps.has(op)))]
      const labels=actions.flatMap(action=>[action?.target_ref,action?.toward_ref,action?.to_ref])
        .map(id=>tokens.get(id)).filter(Boolean)
      const relatedNets=(input().board?.pads??[]).filter(p=>labels.some(item=>item.kind==='component'?p.ref===item.value:
        item.kind==='pad'&&p.ref===item.value[0]&&String(p.num)===item.value[1])).map(p=>p.net).filter(Boolean)
      targets=[...new Set([...labels.map(item=>item.label),...relatedNets])]
      const result=await apply(args)
      const action=ops.join('+')||'invalid_plan'
      const first=labels[0]?.label?.slice(0,32)
      const outcome=result.gate.passed?'PASS':result.gate.violations[0]?.code||'FAIL'
      plans.push(action+(first?' '+first:'')+' → '+outcome)
      return result
    }
    if(tool==='pcb_rollback')return rollback(args)
    if(args.snapshot_ref!==head)return stale()
    const result=remember(await verify(current()),'verify')
    if(result.passed)lastVerified=head
    return result
  }
  function publish(){
    if(head===initialRef)return {}
    const {source:accepted,check,changed,planHash}=current()
    if(source.file&&sha256(fs.readFileSync(source.file))!==sha256(source.text))throw Error('源文件发生变化')
    signal?.throwIfAborted()
    const file=workspaceFile(workspace,revisionDir,'revision'+path.extname(accepted.name))
    atomicWrite(file,accepted.text)
    return {artifact:{before:sha256(source.text),sha256:accepted.sha256,file,changed},check:check.native,gate:projectGate(check,head,planHash)}
  }
  const exhausted=()=>attempts>=APPLY_LIMIT
  function summary(){
    const row=evidence.get(head)
    return makeTaskSummary({constraints:taskConstraints({board:input().board,design,scope}),
      current:input().board?head:null,lastVerified,used:attempts,cap:mode==='edit'?APPLY_LIMIT:0,
      reports:[row?.verification,...(row?.rejected??[])].filter(Boolean),plans:[...plans],
      targets:targets.length?targets:Array.isArray(scope.nets)?scope.nets:[]})
  }
  return {tools,call,publish,exhausted,summary}
}
