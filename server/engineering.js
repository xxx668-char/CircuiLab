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

function failoverNotice(ctx,{to}){
  const step={node:'failover',label:'已自动切换至备选模型 · '+to.model,status:'done'}
  ctx.emit('step',{steps:[step]})
}

export async function prepareEngineering(ctx,opts,lookup,{matchedSkills=[],promptContext='',providerStore}={}){
  const request=ctx.clean([opts.prompt,ctx.recent,JSON.stringify(ctx.plan.attachments),promptContext].join('\n'))
  const prepared=await prepareDesign({...ctx,lookup,prompt:request,target:opts.target&&opts.target!=='auto'?opts.target:(/kicad/i.test(opts.prompt)?'kicad':'auto'),
    layers:opts.layers,componentPlan:opts.componentPlan&&ctx.clean(opts.componentPlan),
    client:opts.provider?async data=>ctx.clean(await ask(opts,{...data,images:ctx.images,workspace:ctx.workspace,
      role:'planner',providerStore,onFailover:event=>failoverNotice(ctx,event)})):undefined})
  prepared.plan.matchedSkills=matchedSkills
  return prepared
}
export async function runEngineeringTask(ctx,source,opts,{promptContext='',mcpRegistry,providerStore}={}){
  const {signal,emit,plan}=ctx
  const onFailover=event=>failoverNotice(ctx,event)
  if(opts.mode==='design'){
    const result=await designBoardOnJlc({...ctx,providerStore,onFailover,requireApproval:false})
    const {summary,artifact,backend,report}=result
    return {summary,artifact,backend,report,schematicUrl:'/api/projects/'+ctx.projectId+'/schematic'}
  }
  let analysis
  if(source?.board){
    emit('step',{steps:[{node:'geometry',label:'计算铜箔间距与连通性',status:'active'}]})
    analysis=await inspect(source.board,opts.scope,signal)
    emit('step',{steps:[{node:'geometry',label:'计算铜箔间距与连通性',status:'done',detail:analysis,matchedSkills:plan.matchedSkills}]})
  }
  if(opts.provider)return runReActAgent({...ctx,options:opts,source,prompt:ctx.clean(opts.prompt),scope:opts.scope||{},mode:opts.mode,analysis,
    skillContext:ctx.clean(promptContext),mcpRegistry,providerStore,onFailover})
  if(!analysis)return {summary:'已整理 '+plan.attachments.length+' 个附件。'+plan.attachments.map(a=>[a.name,a.excerpt||a.warning||(a.board?a.board.components+' 个器件、'+a.board.nets+' 个网络':a.size+' B')].join(' · ')).join('\n')}
  return {summary:'几何检查完成，共 '+analysis.componentCount+' 个器件、'+analysis.netCount+' 个网络，发现 '+analysis.issueCount+' 项提示。'+Object.entries(analysis.counts).map(([k,v])=>k+' '+v).join('，')}
}
