import {verifyPhysicalPorts} from '../core/eda/auto-board/circuit-ir.js'
import {overview,applyPlacement,attachPlacement} from './prelayout.js'
import {layerRequest} from '../web/js/assistant-intent.js'
import fs from 'node:fs'
import path from 'node:path'
import {randomUUID,createHash} from 'node:crypto'
import {atomicWrite,workspaceFile,redact,errorMessage,safeCleanup} from '../core/runtime/project-store.js'
import {collectSensitiveKeys} from '../core/llm/client.js'
import {requirements,localDesignTarget} from '../core/eda/auto-board/circuit-ir.js'
import {prepareEngineering} from './engineering.js'
import {cleanText} from './conversations.js'
import {attachments} from './attachments.js'

const hash=v=>createHash('sha256').update(v).digest('hex')
const refuse=message=>{throw Object.assign(Error(message),{status:409})}
const pick=(o,names)=>Object.fromEntries(names.filter(k=>o[k]!=null).map(k=>[k,o[k]]))
const fields=['layers','target','layoutPolicy','boardProfile','useExperience','webResearch','peerReview','requireApproval','profileId','reasoningEffort']
const view=plan=>plan&&pick(plan,['id','version','digest','state','requests','summary','error','taskId','stages','updated','summaryModel'])
function review(prepared,prompt,previous){
  const p=prepared.plan,d=prepared.design
  const risks=[],previewOnly=/电机|小车|H桥|motor/i.test(prompt)
  if(previewOnly)risks.push('电机供电、堵转电流、铜厚与温升须实测或核对。仅预审布线空间，未核定载流能力。')
  if(p.pinReview?.needsReview?.length)risks.push(p.pinReview.needsReview.length+' 个器件需要在画布逐脚确认，通过后才绘图。')
  if(!p.pinReview)risks.push('缺少逐脚核验依据，须在原生工具内复核。')
  if(p.peerReview)risks.push(String(p.peerReview).slice(0,360))
  const edge={left:'左侧',right:'右侧',top:'上侧',bottom:'下侧'}
  const placements=d?.parts.filter(x=>Object.hasOwn(edge,x.edge)).map(x=>x.ref+' '+edge[x.edge])||[]
  const parts=(p.catalogPreview||[]).map(item=>({
    ref:item.ref,model:item.manufacturerPart||item.name||item.value,part:item.part,
    footprint:item.footprint,role:item.role,
    source:p.pinReview?.parts?.find(x=>x.ref===item.ref)?.source,
    status:p.pinReview?.parts?.find(x=>x.ref===item.ref)?.status,
    pins:p.pinReview?.parts?.find(x=>x.ref===item.ref)?.pins||[]
  }))
  const sources=(p.knowledge?.publicSources||[]).flatMap(s=>[s.vendor,...(s.links||[]).map(l=>l.url)])
    .concat((p.pinReview?.parts||[]).map(s=>s.url),(p.guidance?.sources||[]).map(s=>s.url))
  const groups=[...new Set(d?.parts?.map(x=>x.group).filter(Boolean)||[])]
  const target=p.backend+' · '+p.layers+' 层 · '+parts.length+' 个器件'
  const layout=[d?.width&&d?.height?d.width+' × '+d.height+' mm':'按器件确定板框',groups.slice(0,7).join('、'),placements.join('、')].filter(Boolean).join(' · ')
  const old=new Map(previous?.parts.map(x=>[x.ref,x])||[])
  const changed=parts.filter(x=>JSON.stringify(x)!==JSON.stringify(old.get(x.ref))).map(x=>x.ref)
  const removed=[...old.keys()].filter(ref=>!parts.some(x=>x.ref===ref))
  const change=previous?[previous.target===target?'':'原目标 '+previous.target,
    previous.layout===layout?'':'布局约束变化',
    changed.length?'新增或调整 '+changed.join('、'):'',removed.length?'移除 '+removed.join('、'):''].filter(Boolean).join('；')||'器件和引脚一致':undefined
  return {preview:overview(prepared),target,parts,risks,previewOnly,change,sources:[...new Set(sources.filter(s=>typeof s==='string'&&s.startsWith('https://')))].slice(0,15),
    checks:p.pinReview?'已核对 '+p.pinReview.total+' 个引脚，待人工复核 '+p.pinReview.needsReview.length+' 个器件':'等待原生检查',
    layout,
    routing:/电机|小车|motor/i.test(prompt)?'电机接口靠近驱动，优先供电与回流，再布控制及采样线。':'先安排电源、参考平面和关键网络，再连接普通信号。'}
}

// A generic request alone gives no safe basis for picking a circuit.
const generic=/^(?:请|帮我|现在|开始|想|我|给我|可以|来|先|直接|试着|试试|你|我们|做|规划|新建|设计|画|绘制|生成|一|个|块|张|的|[两二四24]层|简单|小|新|复杂|普通|测试|漂亮|一下|从零|随便|重新|[，,\s])*(?:板子?|电路板|电路|PCB板?|模块)(?:吧|啊|呀|试试|看看|[。！!\s])*$/i

// No project or scheduler task exists during preparation. Persist the exact checked
// input separately from the bounded, visible conversation.
export function boardPlans({dataDir,conversations,providerStore,tasks,skills,lookup,taskOptions}){
  const {get,save,inflight}=conversations
  const seal=id=>workspaceFile(dataDir,'conversations','prepared',id+'.json')
  const upload=(id,digest)=>workspaceFile(dataDir,'conversations','prepared',id,digest)
  const archive=(id,digest)=>{
    if(!/^[a-f0-9]{64}$/.test(digest))refuse('计划校验码无效')
    return upload(id,'version-'+digest+'.json')
  }
  function remember(row,old){
    const prior=old?.state==='ready'?old:old?.previous
    if(!prior?.digest)return
    const entries=row.planHistory??=[]
    if(entries.some(x=>x.digest===prior.digest))return
    const data=fs.readFileSync(seal(row.id),'utf8')
    if(hash(data)!==prior.digest)refuse('计划文件已变化，无法存档')
    atomicWrite(archive(row.id,prior.digest),data)
    entries.push({version:prior.version,digest:prior.digest,target:prior.summary.target,request:prior.requests.at(-1).slice(0,100)})
  }
  function checkedInput(id,digest){
    const file=seal(id)
    if(!fs.existsSync(file))refuse('计划文件缺失，请重新核对')
    const data=fs.readFileSync(file,'utf8')
    if(hash(data)!==digest)refuse('计划校验失败，请重新核对')
    return JSON.parse(data)
  }
  // Never authorize execution from an unverified display copy. Older builds
  // replaced the conversation record during an edit but often left the seal.
  function legacyPreview(row){
    try{
      const file=seal(row.id)
      if(!fs.existsSync(file))return
      const old=JSON.parse(fs.readFileSync(file,'utf8'))
      if(old.id!==row.id||!Number.isInteger(old.version)||old.version>=row.boardPlan.version)return
      return {version:old.version,summary:review(old.prepared,old.prompt),unverified:true}
    }catch{return}
  }
  function draft(row){
    const plan=row.boardPlan
    if(!plan)return
    const info={...view(plan),...pick(plan.options,['layers','target','layoutPolicy','boardProfile','webResearch','useExperience','requireApproval','peerReview'])}
    info.history=row.planHistory||[]
    if(info.state==='checking'&&!inflight.has(row.id))info.state='interrupted'
    if(info.state==='ready'&&!inflight.has(row.id)){
      try{checkedInput(row.id,plan.digest)}catch{info.state='blocked';info.error='计划文件缺失或校验失败，请修改计划后重新核对'}
    }
    if(['checking','interrupted','blocked'].includes(info.state)&&!plan.digest){
      const old=plan.previous
      if(old){
        info.previous=pick(old,['version','summary','digest'])
        try{checkedInput(row.id,old.digest)}catch{info.previous.unverified=true}
      }else if(plan.version>1)info.previous=legacyPreview(row)
    }
    if(info.state==='starting'&&tasks.get(plan.taskId))info.state='started'
    if(info.state==='starting')info.error='上次启动结果尚未核实，请从任务列表核对，未自动重建。'
    return info
  }
  async function prepare(body,res,send){
    const row=get(body.sessionId),old=row.boardPlan
    if(inflight.has(row.id)||old?.state==='starting'||old?.state==='started')return send({error:'当前会话已有任务，请回到画布或新建对话'},409)
    if(row.projectId)return send({error:'请在独立的新对话中规划新板'},409)
    if((body.version??0)!==(old?.version||0))return send({error:'计划已更新，请重新打开会话'},409)
    const saved=providerStore.load(),keys=collectSensitiveKeys({},saved)
    if(typeof body.prompt!=='string'||!body.prompt.trim())return send({error:'请描述设计要求'},400)
    const request=cleanText(body.prompt.trim(),keys)
    if(request!==body.prompt.trim())return send({error:'请移除路径、密钥等敏感内容后再规划'},400)
    const requests=[...(old?.requests||[])]
    if(request!==requests.at(-1))requests.push(request)
    const opts={...old?.options,...pick(body,fields)}
    if(Object.values(opts).some(v=>!['string','number','boolean'].includes(typeof v)||String(v).length>180||cleanText(v,keys)!==String(v)))return send({error:'请检查计划选项'},400)
    if(['webResearch','useExperience','requireApproval','peerReview'].some(k=>opts[k]!=null&&typeof opts[k]!=='boolean'))return send({error:'请检查计划策略'},400)
    if(!['auto','jlc','kicad','altium',undefined].includes(opts.target))return send({error:'目标格式不支持'},400)
    const {layers,error}=layerRequest(request)
    if(error)return send({error},400)
    if(layers)opts.layers=layers
    if(opts.layers!==undefined&&![2,4].includes(opts.layers))return send({error:'板层数无效'},400)
    if(opts.layers===2)delete opts.boardProfile
    // Keep original requests intact. Only the compiled specification carries the active layer value.
    const prompt=requests.join('\n修改要求（同项以后者为准）：')+(opts.layers?'\n最终板层 '+opts.layers+' 层':'')
    if(prompt.length>4000)return send({error:'计划超出设计输入长度，请合并要求后重新提交，未截断执行'},400)
    const ctrl=new AbortController()
    res.on('close',()=>{if(!res.writableFinished)ctrl.abort()})
    const signal=AbortSignal.any([ctrl.signal,AbortSignal.timeout(600000)])
    const previous=old?.state==='ready'?old:old?.previous
    const plan={previous,placements:{...old?.placements},edges:{...old?.edges},evidence:old?.evidence,id:row.id,version:(old?.version||0)+1,state:'checking',requests,options:opts,stages:[],updated:Date.now()}
    if(old?.state==='ready'&&fs.existsSync(seal(row.id))&&hash(fs.readFileSync(seal(row.id)))===old.digest)remember(row,old)
    const persist=()=>{
      const latest=get(row.id)
      latest.planHistory=row.planHistory
      latest.boardPlan=plan
      save(latest)
    }
    persist()
    inflight.set(row.id,ctrl)
    res.writeHead(200,{'Content-Type':'application/x-ndjson; charset=utf-8','Cache-Control':'no-store'})
    const write=obj=>{if(!res.destroyed)res.write(JSON.stringify(obj)+'\n')}
    let workspace
    try{
      write({status:'正在思考…',version:plan.version})
      if(!body.attachments?.length&&!old?.evidence?.length&&requests.every(q=>generic.test(q))){
        plan.state='clarify'
        return
      }
      const spec=requirements(prompt)
      if(spec.localOnly)opts.target=localDesignTarget(spec,undefined,opts.target)
      const settings=taskOptions({...opts,mode:'design',prompt},saved,spec)
      plan.summaryModel=settings.model
      const files=await attachments(body.attachments,keys)
      signal.throwIfAborted()
      const evidence=files.length?files.map(f=>f.info):old?.evidence||[]
      for(const f of files)atomicWrite(upload(row.id,f.info.sha256),f.bytes)
      plan.evidence=evidence
      const match=skills.match({design:true,prompt})
      workspace=fs.mkdtempSync(path.join(dataDir,'precheck-'))
      const move=request.match(/^(?:请|帮我|将|把|\s)*(调试口|SWD(?:接口)?|[JP]\d+)\s*(?:移到|挪到|放到|改到|放在|移动到)(?:板子?|PCB)?([左右上下])(?:边|端|侧)?[。！!\s]*$/i)
      let prepared
      // A single edge constraint can be revised without asking a model to rebuild nets.
      if(move&&old?.state==='ready'&&!files.length&&Object.keys(opts).every(k=>opts[k]===old.options[k])){
        const previous=checkedInput(row.id,old.digest).prepared
        if(previous.backend==='JLCEDA'&&previous.design){
          plan.stages.push('沿用已核对的器件与网络，更新板边约束')
          prepared=previous
        }
      }
      prepared??=await prepareEngineering({workspace,signal,revision:1,plan:{attachments:evidence},clean:v=>redact(v,keys),
        onWiringReview(batch){
          throw Error('接线待确认，请在修改计划时明确 '+batch.issues.slice(0,6).map(x=>x.ref+' '+x.before+'（'+x.choices.map(c=>c.label).join(' 或 ')+'）').join('，'))
        },
        withEdaLock:fn=>tasks.withEdaLock(fn,signal),
        emit(type,e){
          const step=e.steps?.findLast(x=>x.label)
          const stage=e.modelRoute?.stage
          const label=({selection:'正在选择器件…',wiring:'正在分配引脚和网络…',inspect:'正在复核方案…'})[stage]||
            (step?.node==='guidance'?null:step?.label)
          if(!label||signal.aborted)return
          const text=cleanText(label,keys).slice(0,140)
          if(plan.stages.at(-1)!==text){
            plan.stages=[...plan.stages.slice(-11),text]
            write({status:text})
          }
        }},settings,lookup,{...match,providerStore:{load:()=>saved}})
      signal.throwIfAborted()
      if(move){
        const matches=prepared.design?.parts.filter(x=>/^[JP]\d+$/i.test(x.ref)&&
          (move[1].toUpperCase()===x.ref||(/SWD|调试/i.test(move[1])&&/SWD|调试/i.test(x.role))))
        if(matches?.length!==1)throw Error('无法唯一确定接口，请明确位号后修改')
        const {ref,part}=matches[0]
        if(plan.placements[ref]?.mode==='lock')throw Error(ref+' 已锁定，请先解除锁定')
        delete plan.placements[ref]
        plan.edges[ref]={part,edge:({左:'left',右:'right',上:'top',下:'bottom'})[move[2]]}
      }
      for(const [ref,lock] of Object.entries(plan.edges)){
        const part=prepared.design?.parts.find(x=>x.ref===ref&&x.part===lock.part)
        if(!part||part.fixed||part.locked||prepared.design.moduleFit||prepared.backend!=='JLCEDA'){
          throw Error(ref+' 接口已变化或存在机械约束，请重新核对位号、料号和板边要求')
        }
        part.edge=lock.edge
      }
      for(const hint of Object.values(plan.placements))attachPlacement(prepared.design?.parts.find(c=>c.ref===hint.ref),hint,prepared.design)
      const incomplete=prepared.plan.pinReview?.parts?.find(x=>x.envelopeOnly)
      if(incomplete)throw Error(incomplete.ref+' 缺少焊盘编号，请核对封装后再画板')
      if(prepared.plan.pinReview?.conflicts?.length)throw Error('引脚分配存在冲突，请修正后核对')
      if(opts.layers&&prepared.plan.layers!==opts.layers)throw Error('当前方案与要求的板层不一致，请重新核对')
      const record={id:row.id,version:plan.version,prompt,options:opts,prepared,evidence,requests,edges:plan.edges,placements:plan.placements}
      const data=JSON.stringify(redact(record,keys))
      if(data!==JSON.stringify(record))throw Error('方案含敏感字段，请移除后重新核对')
      plan.summary=redact(review(prepared,prompt,previous?.summary),keys)
      atomicWrite(seal(row.id),data)
      plan.digest=hash(data)
      plan.state='ready'
      delete plan.previous
    }catch(e){
      plan.state=signal.aborted?'interrupted':'blocked'
      plan.error=signal.aborted?'核对中断，已保留要求':cleanText(errorMessage(e),keys).slice(0,360)
    }finally{
      inflight.delete(row.id)
      if(workspace)safeCleanup(workspace)
      if(ctrl.signal.aborted&&!fs.existsSync(workspaceFile(dataDir,'conversations',row.id+'.json'))){
        safeCleanup(workspaceFile(dataDir,'conversations','prepared',row.id))
      }
      try{persist();write({plan:draft({id:row.id,boardPlan:plan})})}catch{write({error:'会话已删除或计划未保存'})}
      res.end()
    }
  }
  function restore({sessionId,version,digest,sourceVersion}){
    const row=get(sessionId),p=row.boardPlan
    if(!p||row.projectId||p.version!==version||!digest||inflight.has(row.id)||p.taskId)
      refuse('计划已变化或正在核对，请重新打开会话')
    const historical=sourceVersion!=null&&row.planHistory?.find(x=>x.version===sourceVersion&&x.digest===digest)
    const old=p.previous
    let checked
    if(historical){
      const file=archive(row.id,digest)
      if(!fs.existsSync(file))refuse('历史计划缺失')
      const bytes=fs.readFileSync(file)
      if(hash(bytes)!==digest)refuse('历史版本校验失败')
      checked=JSON.parse(bytes)
    }else{
      if(sourceVersion!=null||!old||old.digest!==digest||!['blocked','interrupted','checking'].includes(p.state))
        refuse('旧版不可恢复')
      checked=checkedInput(row.id,digest)
    }
    if(checked.id!==row.id||checked.version!==(historical||old).version)refuse('旧版与当前会话不匹配')
    checkedFiles(checked)
    if(p.state==='ready')remember(row,p)
    const data=JSON.stringify({...checked,version:version+1})
    row.boardPlan={id:row.id,state:'ready',version:version+1,digest:hash(data),updated:Date.now(),
      options:checked.options,evidence:checked.evidence,placements:checked.placements||{},edges:checked.edges||{},requests:checked.requests||[checked.prompt],
      summary:review(checked.prepared,checked.prompt,p.summary),
      stages:['已恢复 V'+checked.version+'，未执行画板']}
    atomicWrite(seal(row.id),data)
    save(row)
    return draft(row)
  }
  function checkedFiles(checked){
    return (checked.evidence||[]).map(info=>{
      const file=upload(checked.id,info.sha256)
      const bytes=fs.existsSync(file)&&fs.readFileSync(file)
      if(!bytes||hash(bytes)!==info.sha256)refuse('计划附件缺失或已改变，请重新上传核对')
      return {bytes,info}
    })
  }
  function claim({sessionId,version,digest}){
    const row=get(sessionId),p=row.boardPlan
    if(!p||!p.digest||p.digest!==digest||p.version!==version||inflight.has(row.id))refuse('方案已变化或正在核对，请刷新')
    if(p.taskId){
      const task=tasks.get(p.taskId)
      if(!task)refuse('上次启动结果待核对，已阻止重复创建')
      return {existing:task}
    }
    if(p.state!=='ready'||row.projectId)refuse('计划尚未核对完成')
    const checked=checkedInput(row.id,digest)
    if(checked.id!==row.id||checked.version!==version)refuse('计划与会话不匹配')
    verifyPhysicalPorts(checked.prepared.design,checked.prepared.catalog,checked.prompt)
    const files=checkedFiles(checked)
    const taskId=randomUUID()
    const claim=()=>{p.taskId=taskId;p.state='starting';row.projectId=taskId;row.taskId=taskId;save(row)}
    return {taskId,claim,files,planVersion:p.version,planDigest:digest,body:{...checked.options,prompt:checked.prompt,mode:'design'},prepared:checked.prepared,
      finish(job){row.revision=job.revision;p.state='started';save(row)}}
  }
  function position({sessionId,version,digest,move}){
    const row=get(sessionId),p=row.boardPlan
    if(!p||p.state!=='ready'||p.version!==version||p.digest!==digest||p.taskId||row.projectId||inflight.has(row.id))refuse('方案已变更，请刷新')
    const checked=checkedInput(row.id,digest)
    if(checked.id!==row.id||checked.version!==version)refuse('计划与会话不匹配')
    checkedFiles(checked)
    let hint
    try{hint=applyPlacement(checked.prepared,move)}catch(e){refuse(e.message)}
    remember(row,p)
    checked.version++
    checked.placements={...checked.placements,[hint.ref]:hint}
    if(checked.edges)delete checked.edges[hint.ref]
    const data=JSON.stringify(checked)
    const summary=review(checked.prepared,checked.prompt,p.summary)
    summary.change=hint.ref+' · '+({lock:'锁定位置和角度',prefer:'区域偏好',edge:'指定板边'})[hint.mode]
    row.boardPlan={...p,version:checked.version,digest:hash(data),summary,updated:Date.now(),placements:checked.placements,edges:checked.edges,
      stages:[summary.change+'，待原生布局核对']}
    atomicWrite(seal(row.id),data)
    save(row)
    return draft(row)
  }
  return {draft,prepare,restore,claim,position}
}
