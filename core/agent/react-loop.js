import path from 'node:path'
import {ask,collectSensitiveKeys} from '../llm/client.js'
import {invokeStructuredStep} from '../llm/protocol.js'
import {redact} from '../runtime/project-store.js'
import {createPcbTools} from './pcb-tools.js'
import {pcbPrompt} from './task-summary.js'

const toolHelp={
  pcb_inspect:'{kind?: component|net|pad,offset?} → 当前快照、摘要和可用引用',
  pcb_verify:'{snapshot_ref} → 当前快照三道检查',
  pcb_apply_plan:'{snapshot_ref,plan:[{op,target_ref,...}]} → gate 与 diff。move: toward_ref,distance_mm；set_width: width_mm；add_via: to_ref,width_mm?；reroute_net: width_mm?,layer?。',
  pcb_rollback:'{snapshot_ref,transaction_id?} → 恢复本任务快照'
}

import {guidanceFor} from '../ecosystem/pcb-knowledge.js'
export async function runReActAgent({knowledge,prompt='',source={},workspace,revisionDir=workspace&&path.join(workspace,'revisions','rev-001'),
  client,options={},mode='read',signal,scope={},emit=()=>{},withEdaLock,maxTurns=8,plan,note,
  skillRegistry,explicitIds,matchedSkills,providerStore,onFailover,verifyNative}){
  if(mode==='edit'&&!workspace)throw Error('局部改板需要独立工程目录')
  const match=skillRegistry?.match({prompt,board:source.board,explicitIds})
  matchedSkills??=match?.matchedSkills??plan?.matchedSkills??[]
  const session=createPcbTools({source,workspace,revisionDir,scope,mode,signal,withEdaLock,verifyNative})
  providerStore=providerStore?.load?.()??providerStore
  const role=mode==='edit'?'planner':'fast',sensitive=collectSensitiveKeys(options,providerStore)
  const observations=[],steps=[],failovers=[]
  let routed,lastGate
  const publish=()=>emit('step',{steps,progress:Math.min(95,steps.length*6)})
  const start=(node,label)=>{
    const step={node,label,status:'active',matchedSkills}
    steps.push(step)
    publish()
    return step
  }
  const instructions=session.tools.map(tool=>tool+' '+toolHelp[tool]).join('\n')
  const responseSchema={type:'object',additionalProperties:false,required:['summary'],properties:{
    summary:{type:'string'},tool:{type:'string',enum:[...session.tools,'finish']},args:{type:'object'}}}
  const attachmentNotes=(plan?.attachments??[]).filter(a=>/\.(?:md|txt|pdf)$/i.test(a.name)&&
    typeof a.excerpt==='string'&&!/\(kicad_pcb|DOCHEAD|"tracks"\s*:|"pads"\s*:/.test(a.excerpt))
    .slice(0,4).map(a=>a.excerpt.replace(/```[\s\S]*?```/g,'').slice(0,400))
  const finish=(summary,domainNote='')=>{
    const accepted=session.publish()
    const verdict=accepted.artifact?'门禁通过，已核验本次隔离修订。':
      mode==='edit'?'未交付新板图。当前保留原快照。':''
    const explanation=mode==='edit'?domainNote||lastGate?.violations.find(v=>v.severity==='error')?.hint||'':
      String(summary||'').slice(0,1000)
    return {summary:redact(verdict+explanation,sensitive),...accepted,
      ...(lastGate&&!accepted.gate?{gate:lastGate}:{}),...(lastGate&&accepted.gate&&!lastGate.passed?{lastAttempt:lastGate}:{}),observations,matchedSkills,
      ...(routed||failovers.length?{modelRoutingSummary:{role,...routed,failovers}}:{})}
  }
  for(let turn=0;turn<Math.min(8,maxTurns);turn++){
    signal?.throwIfAborted()
    const step=start('model','分析工程请求')
    const guidance=guidanceFor(knowledge??match?.knowledge,mode==='edit'||mode==='repair'?'edit':'inspect')
    const {prefix,prompt:instruction,included}=pcbPrompt({summary:session.summary(),clean:value=>redact(value,sensitive),
      instructions:'仅返回 {summary,tool?,args?}。只使用下列工具和当前任务签发的引用。门禁拒绝不得称为成功。\n'+instructions,
      required:{request:String(prompt).slice(0,1500),note:String(note||'').slice(0,400)},
      optional:{checks:guidance.lines,observations:observations.slice(-2),skills:matchedSkills.map(s=>s.id),notes:attachmentNotes}})
    step.guidance={...guidance,lines:included,omitted:[...guidance.omitted,...guidance.lines.filter(l=>!included.includes(l)).map(l=>l.split('@')[0].slice(1))]}
    const onRetry=()=>{step.status='retry';publish()}
    const result=client?await invokeStructuredStep(params=>client({...params,schema:responseSchema,prompt:prefix+instruction,
      observations:observations.slice(-2)}),{signal,onRetry,reasoningEffort:options.reasoningEffort}):
      await ask(options,{promptPrefix:prefix,prompt:instruction,responseSchema,workspace,signal,onRetry,role,providerStore,onRoute:route=>{routed=route},
        onDelta:text=>emit('delta',{text}),
        onFailover:event=>{
          routed=event.to
          failovers.push(event)
          onFailover?.(event)
          steps.push({node:'failover',label:'自动容灾切换 · '+event.to.model,status:'done'})
          publish()
        }})
    step.status='done';step.summary=redact(result.summary.slice(0,400),sensitive);publish()
    if(!result.tool||result.tool==='finish')return finish(result.summary)
    const authorized=session.tools.includes(result.tool)
    const action=start('tool',authorized?result.tool:'检查工具授权')
    const value=await session.call(result.tool,result.args)
    if(value.gate||value.schema==='pcb.gate.v1')lastGate=value.gate||value
    const detail=redact(JSON.stringify(value),sensitive)
    const error=value.schema==='pcb.error.v1'?value.message:null
    observations.push({tool:authorized?result.tool:'rejected',detail,...(error?{error}:{})})
    Object.assign(action,{status:error||value.gate?.passed===false?'failed':'done',
      summary:error||step.summary,detail})
    publish()
    if(result.tool==='pcb_apply_plan'&&session.exhausted())return finish('', '已达到局部修复上限。')
  }
  if(lastGate&&mode==='edit')return finish('', '已达到工具调用上限。')
  throw Error('已达到工具调用轮数上限')
}
