import path from 'node:path'
import {checkEdit,snapshot} from '../core/eda/revision-proof.js'
import {Worker} from 'node:worker_threads'
export function inspect(board,scope,signal){
  signal?.throwIfAborted()
  return new Promise((resolve,reject)=>{
    const worker=new Worker(new URL('./analysis-worker.js',import.meta.url),{workerData:{board,scope}})
    const abort=()=>{worker.terminate();reject(signal.reason)}
    signal?.addEventListener('abort',abort,{once:true})
    worker.once('message',resolve).once('error',reject).once('exit',()=>signal?.removeEventListener('abort',abort))
  })
}
import {runReActAgent} from '../core/agent/react-loop.js'
import {prepareDesign,designBoardOnJlc} from '../core/eda/auto-board/index.js'
import {ask} from '../core/llm/client.js'
import {partEvidence} from '../core/eda/auto-board/part-evidence.js'

function failoverNotice(ctx,{to}){
  const step={node:'failover',label:'已自动切换至备选模型 · '+to.model,status:'done'}
  ctx.emit('step',{steps:[step]})
}

export async function prepareEngineering(ctx,opts,lookup,{matchedSkills=[],promptContext='',providerStore}={}){
  const request=ctx.clean([opts.prompt,ctx.recent,JSON.stringify(ctx.plan.attachments),promptContext].join('\n'))
  let requests=0
  const routing=[]
  const prepared=await prepareDesign({...ctx,lookup,userRequest:opts.prompt,prompt:request,target:opts.target&&opts.target!=='auto'?opts.target:(/kicad/i.test(opts.prompt)?'kicad':'auto'),
    layers:opts.layers,lockedLayers:opts.lockedLayers,profile:opts.boardProfile,componentPlan:opts.componentPlan&&ctx.clean(opts.componentPlan),
    client:opts.provider?async data=>{if(++requests>8)throw Error('设计请求超过预算')
      return ctx.clean(await ask(opts,{...data,onRoute:route=>{routing.push(route);ctx.emit('route',{modelRoute:route})},signal:AbortSignal.any([ctx.signal,AbortSignal.timeout(180000)].filter(Boolean)),images:ctx.images,workspace:ctx.workspace,
      role:'planner',providerStore,onFailover:event=>failoverNotice(ctx,event)}))}:undefined})
  if(opts.peerReview===true&&opts.provider&&prepared.design){
    const reviewPrompt='独立审图。仅输出 JSON summary，逐项检查电源、接口、必需引脚和需求遗漏。禁止执行操作。需求 '+opts.prompt+
      '\n设计 '+JSON.stringify(prepared.design.parts.map(({ref,part,pins,pinNames})=>({ref,part,pins,pinNames})))
    const review=await ask(opts,{prompt:ctx.clean(reviewPrompt),workspace:ctx.workspace,role:'fast',providerStore,
      signal:AbortSignal.any([ctx.signal,AbortSignal.timeout(180000)].filter(Boolean)),
      onRoute:route=>routing.push(route),onFailover:event=>failoverNotice(ctx,event)})
    prepared.plan.peerReview=ctx.clean(review.summary)
  }
  prepared.plan.partEvidence=partEvidence(prepared.catalogPreview,ctx.plan.attachments)
  prepared.plan.routes=ctx.clean(routing)
  prepared.plan.matchedSkills=matchedSkills
  return prepared
}
export async function runEngineeringTask(ctx,source,opts,{promptContext='',mcpRegistry,providerStore}={}){
  const {signal,emit,plan}=ctx
  const onFailover=event=>failoverNotice(ctx,event)
  if(opts.mode==='design'){
    if(ctx.note){
      if(opts.componentPlan)throw Error('结构化方案需重新提交补充要求')
      ctx.prepared=await prepareEngineering(ctx,{...opts,prompt:opts.prompt+'\n补充要求 '+ctx.note},undefined,{promptContext,providerStore,matchedSkills:plan.matchedSkills})
      Object.assign(ctx.plan,ctx.prepared.plan)
      ctx.emit('revised',{plan:ctx.plan})
    }
    const result=await designBoardOnJlc({...ctx,providerStore,onFailover,requireApproval:false})
    const {summary,artifact,backend,report}=result
    const proof=snapshot(ctx.workspace,ctx.revisionDir,artifact.file||artifact[0],{design:true,check:report,project:artifact.project&&path.relative(ctx.workspace,path.dirname(artifact.project))})
    return {summary,artifact,backend,report,modelRoutingSummary:ctx.prepared.plan.routes?.[0],verified:proof.verified,schematicUrl:'/api/projects/'+ctx.projectId+'/schematic'}
  }
  let analysis
  if(source?.board){
    emit('step',{steps:[{node:'geometry',label:'计算铜箔间距与连通性',status:'active'}]})
    analysis=await inspect(source.board,opts.scope,signal)
    emit('step',{steps:[{node:'geometry',label:'计算铜箔间距与连通性',status:'done',detail:analysis,matchedSkills:plan.matchedSkills}]})
  }
  if(opts.provider){
    const result=await runReActAgent({...ctx,options:opts,source,prompt:ctx.clean(opts.prompt),scope:opts.scope||{},mode:opts.mode,analysis,
    skillContext:ctx.clean(promptContext),mcpRegistry,providerStore,onFailover})
    if(result.artifact){
      const check=await checkEdit({root:ctx.workspace,file:result.artifact.file,dir:ctx.revisionDir,project:source.board.proof?.project,signal,withEdaLock:ctx.withEdaLock})
      result.verified=snapshot(ctx.workspace,ctx.revisionDir,result.artifact.file,{parent:source.board,check}).verified
      if(!result.verified)result.summary='未验证草稿 · '+result.summary
    }
    return result
  }
  if(!analysis)return {summary:'已整理 '+plan.attachments.length+' 个附件。'+plan.attachments.map(a=>[a.name,a.excerpt||a.warning||(a.board?a.board.components+' 个器件、'+a.board.nets+' 个网络':a.size+' B')].join(' · ')).join('\n')}
  return {summary:'几何检查完成，共 '+analysis.componentCount+' 个器件、'+analysis.netCount+' 个网络，发现 '+analysis.issueCount+' 项提示。'+Object.entries(analysis.counts).map(([k,v])=>k+' '+v).join('，')}
}
