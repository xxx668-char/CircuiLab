import {randomUUID,createHash} from 'node:crypto'
import fs from 'node:fs'
import {archiveDraft} from './draft-archive.js'
import {createStateGraph} from './state-graph.js'
import {designJournal,restoreJournal,readJournal,journalFrame} from './design-journal.js'
import {reviewChanges} from '../eda/auto-board/change-review.js'
import {requireEvidence} from '../eda/auto-board/pin-review.js'
import {buildPlan,planMarkdown} from './task-plan.js'
import path from 'node:path'
import {createProjectStore,createWorkspace,confinedWorkspace,conversation,appendConversation,nextRevision,atomicWrite,redact,errorMessage,safeCleanup} from './project-store.js'

const STAGE_TO_MILESTONE = {
  board_2: 'sheet',
  board_3: 'sheet',
  board_4: 'transfer',
  board_5: 'route',
  board_7: 'route',
  board_9: 'drc',
  board_10: 'drc',
}
export function mergeSteps(existing = [], incoming = [], now = Date.now()) {
  if (!incoming.length) return existing
  const hasMilestones = existing.some((s) => s.milestone)
  const incomingMilestones = incoming.some((s) => s.milestone)
  // ReAct loops emit full non-milestone snapshots; replace without duplicating rows
  // while preserving previously recorded start/end timestamps.
  if (!hasMilestones && !incomingMilestones && incoming.length > 1) {
    return incoming.map((raw, i) => {
      const prev = existing[i]
      const status = raw.status || prev?.status || 'pending'
      const startedAt = raw.startedAt ?? prev?.startedAt ?? (status !== 'pending' ? now : undefined)
      const finished = ['done', 'failed', 'stopped', 'cancelled'].includes(status)
      const finishedAt = finished ? (raw.finishedAt ?? prev?.finishedAt ?? now) : undefined
      const ms = raw.ms ?? (finished && startedAt != null ? Math.max(0, finishedAt - startedAt) : prev?.ms)
      return {
        ...raw,
        status,
        ...(startedAt != null ? { startedAt } : {}),
        ...(finishedAt != null ? { finishedAt } : {}),
        ...(ms != null ? { ms } : {}),
      }
    })
  }
  const list = existing.map((s) => ({ ...s }))
  const closeActiveBefore = (idx) => {
    for (let i = 0; i < idx; i++) {
      const s = list[i]
      if (s.status === 'active' || s.status === 'retry') {
        s.status = 'done'
        s.finishedAt ??= now
        if (s.ms == null && s.startedAt != null) s.ms = Math.max(0, s.finishedAt - s.startedAt)
      }
    }
  }
  for (const raw of incoming) {
    if (!raw || typeof raw !== 'object') continue
    const mappedNode = hasMilestones && STAGE_TO_MILESTONE[raw.node] ? STAGE_TO_MILESTONE[raw.node] : raw.node
    const isMapped = mappedNode !== raw.node
    let idx = list.findIndex((s) =>
      s.node && mappedNode && s.node === mappedNode &&
      (!raw.uniqueKey || s.uniqueKey === raw.uniqueKey) &&
      (s.milestone || isMapped || raw.milestone || ['active', 'retry'].includes(s.status)))
    if (idx === -1 && !raw.node) idx = list.findIndex((s) => s.label === raw.label && ['active', 'retry'].includes(s.status))
    if (idx >= 0) {
      const prev = list[idx]
      const nextStatus =
        isMapped && raw.status === 'done' && (mappedNode === 'sheet' || mappedNode === 'route') && prev.status !== 'done'
          ? (raw.milestoneDone ? 'done' : 'active')
          : (raw.status || prev.status)
      const startedAt = prev.startedAt ?? (nextStatus !== 'pending' ? now : undefined)
      const finished = ['done', 'failed', 'stopped', 'cancelled'].includes(nextStatus)
      const finishedAt = finished ? (raw.finishedAt ?? prev.finishedAt ?? now) : undefined
      const ms = raw.ms ?? (finished && startedAt != null ? Math.max(0, finishedAt - startedAt) : prev.ms)
      const nextSummary = isMapped
        ? [raw.label, raw.summary].filter(Boolean).join(' · ')
        : (raw.summary ?? prev.summary)
      list[idx] = {
        ...prev,
        ...raw,
        node: prev.node,
        label: isMapped && prev.milestone ? prev.label : (raw.label ?? prev.label),
        status: nextStatus,
        summary: nextSummary,
        ...(startedAt != null ? { startedAt } : {}),
        ...(finishedAt != null ? { finishedAt } : {}),
        ...(ms != null ? { ms } : {}),
      }
      if (nextStatus === 'active' || nextStatus === 'retry' || nextStatus === 'done') closeActiveBefore(idx)
    } else {
      const nextStatus = raw.status || 'pending'
      const startedAt = raw.startedAt ?? (nextStatus !== 'pending' ? now : undefined)
      const finished = ['done', 'failed', 'stopped', 'cancelled'].includes(nextStatus)
      const finishedAt = finished ? (raw.finishedAt ?? now) : undefined
      const ms = raw.ms ?? (finished && startedAt != null ? Math.max(0, finishedAt - startedAt) : undefined)
      const entry = {
        ...raw,
        status: nextStatus,
        ...(startedAt != null ? { startedAt } : {}),
        ...(finishedAt != null ? { finishedAt } : {}),
        ...(ms != null ? { ms } : {}),
      }
      if (nextStatus === 'active' || nextStatus === 'retry') closeActiveBefore(list.length)
      list.push(entry)
    }
  }
  return list
}
function semaphore(limit) {
  if (!Number.isInteger(limit) || limit < 1) throw Error('并发数无效')
  const waiting = []
  let active = 0
  function pump() {
    while (active < limit && waiting.length) {
      active++
      waiting.shift()()
    }
  }
  async function take(signal){
    signal?.throwIfAborted()
    await new Promise((resolve,reject)=>{
      const cancel = () => {
        const index = waiting.indexOf(start)
        if (index>=0) { waiting.splice(index,1); reject(signal.reason) }
      }
      function start(){ signal?.removeEventListener('abort',cancel); resolve() }
      signal?.addEventListener('abort',cancel,{once:true})
      waiting.push(start)
      pump()
    })
  }
  return async (fn,signal) => {
    await take(signal)
    let held=true
    const yieldSlot=async wait=>{
      held=false;active--;pump()
      const result=await wait()
      await take(signal)
      held=true
      signal?.throwIfAborted()
      return result
    }
    try { signal?.throwIfAborted(); return await fn(yieldSlot) }
    finally { if(held){active--;pump()} }
  }
}
export function createTaskScheduler({dataDir,projectsRoot=path.resolve(dataDir,'projects'),maxConcurrent=4,edaConcurrency=1}) {
  const acquire = semaphore(maxConcurrent), withEdaLock = semaphore(edaConcurrency)
  // Keep only recent live frames in memory. History uses per-revision files.
  const frames=new Map()
  const jobs = new Map(), store = createProjectStore(dataDir), resuming = new Set()
  const snapshot = j => structuredClone(j.state)
  const isBusy=workspace=>[...jobs.values()].some(j=>j.controller&&!path.relative(workspace,j.state.workspaceDir))
  for(const state of store.tasks()){
    restoreJournal(state)
    jobs.set(state.id,{state,events:[{type:'end',task:state}],listeners:new Set()})
  }
  function start(meta, worker, sensitive = []) {
    const id = meta.id ?? randomUUID()
    if (!/^[a-zA-Z0-9_-]{6,64}$/.test(id) || jobs.has(id)) throw Error('任务编号无效或重复')
    const clean=value=>redact(value,sensitive)
    let sequence=0
    const controller = new AbortController(), signal = controller.signal
    const {attachments:files=[],metrics,request}=meta
    const state = clean({id,reasoningEffort:meta.reasoningEffort,title:meta.title||'工程任务',boardId:meta.boardId,mode:meta.mode,scope:meta.scope,
      ...(meta.planVersion?{planVersion:meta.planVersion,planDigest:meta.planDigest}:{}),
      canPause:meta.mode==='design',canSteer:meta.canSteer===true,requireApproval:meta.requireApproval===true,attachments:files.map(a=>a.info),
      created:Date.now(),status:'queued',progress:0,steps:[],output:''})
    const root=typeof projectsRoot==='function'?projectsRoot():projectsRoot
    const continuing=meta.continueInWorkspace===true
    const known=[...jobs.values()].map(j=>j.state).concat(store.recent())
    const previous=continuing&&known.find(t=>meta.projectId?t.projectId===meta.projectId||t.id===meta.projectId:
      meta.workspaceDir&&!path.relative(t.workspaceDir,meta.workspaceDir))
    if(continuing&&meta.projectId&&!previous)throw Error('未找到当前工程')
    const workspace=state.workspaceDir=continuing?confinedWorkspace(root,meta.workspaceDir||previous?.workspaceDir):createWorkspace(root,state.title,id)
    if(previous&&path.relative(workspace,previous.workspaceDir))throw Error('工程目录不匹配')
    if(isBusy(workspace))throw Error('工程仍在执行，请新建并行任务')
    state.projectId=previous?.projectId||previous?.id||id
    const history=conversation(workspace)
    const {revision,revisionDir}=nextRevision(workspace)
    atomicWrite(path.join(revisionDir,'pending'),'1')
    state.revision=revision
    if(meta.seedRecovery){
      // Persist a checked copy before the source seal can be consumed. Only
      // the new, empty revision allocated above is disposable on failure.
      try{
        const identity={taskId:id,projectId:state.projectId,revision}
        Object.assign(state,meta.seedRecovery({workspace,revisionDir,identity}))
        recoverable()
      }catch(error){safeCleanup(revisionDir);throw error}
    }
    const recent=history.slice(-8).map(t=>t.role+' '+t.content.slice(0,1000)).join('\n')
    const append=(role,content)=>appendConversation(workspace,{role,content,revision,taskId:id},clean)
    append('user',request||state.title)
    const uploadDir=revision===1?path.join(workspace,'uploads'):path.join(revisionDir,'uploads')
    for(const {info,bytes} of files){
      if(path.basename(info.name)!==info.name)throw Error('附件名无效')
      atomicWrite(path.join(uploadDir,info.name),bytes)
    }
    if(meta.source&&!continuing&&meta.mode!=='design'){
      const {text,board,name}=meta.source
      atomicWrite(path.join(workspace,'board',text?'source'+path.extname(name):'snapshot.json'),text||JSON.stringify(board))
    }
    const record=designJournal(state,clean)
    const job = {state,controller,events:[],listeners:new Set()}
    jobs.set(id,job)
    function emit(type,patch={}) {
      if (signal.aborted && type!=='end') return
      if(type==='frame'){
        const frame={type,...clean(patch),serial:randomUUID(),sequence:++sequence}
        record(type,{},frame)
        if(state.activity)frame.activitySeq=state.activity.seq
        frames.delete(id)
        frames.set(id,frame)
        if(frames.size>12)frames.delete(frames.keys().next().value)
        for(const fn of job.listeners)fn(frame)
        return
      }
      if(type==='replan'||type==='end'&&state.status==='completed')frames.delete(id)
      const safe = clean(patch)
      if (type==='delta') state.output += safe.text
      else if (type==='step' && Array.isArray(safe.steps)) {
        const { steps: incoming, ...rest } = safe
        Object.assign(state, rest)
        state.steps = mergeSteps(state.steps, incoming)
      }
      else Object.assign(state,safe)
      record(type,safe)
      const event = type==='delta' ? {type,...safe} : {type,task:snapshot(job)}
      if(type==='plan')Object.assign(event,{plan:state.plan,workspaceDir:workspace})
      job.events.push(event)
      for(const fn of job.listeners) fn(event)
    }
    // Persist a non-executable recovery card. A restart must never retry a
    // model call, approve a plan or publish a pending board on its own.
    function recoverable(){
      if((state.mode!=='design'&&!state.canSteer&&!state.layoutSeal&&!state.routingSeal&&!meta.layoutRecovery)||!request)return
      const {id,title,mode,workspaceDir,projectId,revision,created}=state
      store.saveTask(clean({id,title,mode,workspaceDir,projectId,revision,created,ended:Date.now(),
        progress:state.progress,status:'failed',interrupted:true,steps:state.steps,output:'',error:'上次任务未正常结束，请检查需求并重新提交。',
        reasoningEffort:state.reasoningEffort,modelSends:state.modelSends,planningSeal:state.planningSeal,checkpoint:state.checkpoint,layoutSeal:state.layoutSeal,routingSeal:state.routingSeal,guided:state.guided,retryPrompt:[request,state.note].filter(Boolean).join('\n')}))
    }
    recoverable()
    const trace=[]
    function save(name,value){
      const data=clean(value)
      atomicWrite(path.join(workspace,'agent',name),typeof data==='string'?data:JSON.stringify(data,null,2))
    }
    function persist(){
      save('trace.json',trace)
      const {output,...record}=state
      save('project.circuilab.json',record)
    }
    const context={experienceDir:dataDir,id,workspace,projectId:state.projectId,revision,revisionDir,recent,signal,emit,clean,
      images:files.flatMap(a=>a.visionInputs??[]),withEdaLock:fn=>withEdaLock(fn,signal)}
    context.onWiringReview=async(batch,apply)=>{
      signal.throwIfAborted()
      const gate=Promise.withResolvers()
      job.choose=body=>{
        const selected=apply(body)
        delete job.choose
        gate.resolve(selected)
      }
      signal.addEventListener('abort',gate.resolve,{once:true})
      try{
        emit('plan',{status:'awaiting_approval',canPause:false,wiringReview:batch})
        const next=await gate.promise
        signal.throwIfAborted()
        emit('resume',{status:'running',wiringReview:null})
        return next
      }finally{
        delete job.choose
        signal.removeEventListener('abort',gate.resolve)
      }
    }
    context.recordPlanningCheckpoint=seal=>{
      signal.throwIfAborted()
      state.planningSeal=seal
      recoverable()
    }
    context.recordRoutingCheckpoint=(seal,failure=null)=>{
      state.routingSeal=seal
      const code=failure?.failureCode||failure?.code
      if(code&&code!=='PAUSED_OR_ABORTED')state.failureCode=code
      recoverable()
      emit('step')
    }
    context.recordLayoutCheckpoint=seal=>{
      signal.throwIfAborted()
      state.layoutSeal=seal
      state.checkpoint='原理图转板完成'
      recoverable()
      emit('step')
    }
    const replan=Error('按补充要求更新方案')
    const addNote=note=>{
      if(!note)return
      append('user',note)
      context.note=state.note=[context.note,clean(note)].filter(Boolean).join('\n')
      recoverable()
    }
    job.pause=()=>emit('pause-request',{pauseRequested:true})
    context.requestLayoutPause=job.pause
    context.isRoutingPauseRequested=()=>state.pauseRequested
    context.isViewingRoutes=()=>job.listeners.size>0
    context.confirmChanges=async(review,evaluate,reversible=false)=>{
      signal.throwIfAborted()
      const gate=Promise.withResolvers()
      job.resume=gate.resolve
      const check=hash=>{
        if(hash!==review.hash||evaluate()?.hash!==hash)throw Error('修订或电气变更已过期，请重新审阅')
      }
      job.checkChanges=check
      job.reversible=reversible
      signal.addEventListener('abort',gate.resolve,{once:true})
      try{
        await context.yieldSlot(async()=>{
          emit('plan',{status:'awaiting_approval',canPause:false,changeReview:{...review,reversible}})
          const decision=await gate.promise
          job.declined=decision===false
          signal.throwIfAborted()
          emit('queued',{status:'queued',changeReview:null})
        })
        check(review.hash)
        emit('resume',{status:'running',canPause:true})
        return !job.declined
      }finally{
        signal.removeEventListener('abort',gate.resolve)
        job.checkChanges=null
        job.reversible=false
      }
    }
    context.checkpoint=async (stage,{final=false,onPause}={})=>{
      signal.throwIfAborted()
      if(final)state.canPause=false
      if(!state.pauseRequested)return
      onPause?.()
      const gate=Promise.withResolvers()
      job.resume=gate.resolve
      signal.addEventListener('abort',gate.resolve,{once:true})
      const note=await context.yieldSlot(async()=>{
        emit('paused',{status:'paused',pauseRequested:false,checkpoint:stage})
        recoverable()
        trace.push({node:'pause',status:'done',summary:stage})
        persist()
        const answer=await gate.promise
        signal.removeEventListener('abort',gate.resolve)
        signal.throwIfAborted()
        emit('queued',{status:'queued',checkpoint:null})
        return answer
      })
      emit('resume',{status:'running'})
      if(note&&meta.amend){
        // Retain the running worker, files and checkpoints until the proposal is accepted.
        const original=context.prepared
        const priorPlan=state.plan
        const priorSteps=structuredClone(state.steps)
        emit('amending',{canPause:false,amendment:'正在核对新要求，原进度已保留'})
        const keep=message=>{
          context.prepared=original
          context.plan=priorPlan
          emit('resume',{status:'running',canPause:true,plan:priorPlan,steps:priorSteps,amendment:message})
          recoverable()
        }
        try{
          let transfer
          const proposed=await meta.amend({...context,plan:structuredClone(priorPlan),layoutSeal:state.layoutSeal,
            keepTransfer:value=>{transfer=value}},clean(note))
          signal.throwIfAborted()
          const evaluate=()=>reviewChanges([id,revision,state.replans||0,clean(note)],original,proposed)
          const review=evaluate()
          const nextPlan={...priorPlan,...clean(proposed.plan)}
          delete nextPlan.pinEvidence
          if(review){
            context.prepared=proposed
            emit('revised',{plan:nextPlan,amendment:'新要求涉及电气变更，请核对差异'})
            if(!await context.confirmChanges(review,evaluate,true))
              return keep('已放弃这次变更，继续原方案')
          }
          context.prepared=proposed
          context.plan=nextPlan
          context.amended=true
          context.reusedTransfer=review?undefined:transfer
          if(proposed.plan.layoutPolicy==='compare')emit('step',{steps:[{node:'recompare',label:'将串行核验最多三个新布局',status:'done'}]})
          emit('revised',{plan:nextPlan,amendment:'已接受新要求，原草稿单独保留'})
        }catch(error){
          signal.throwIfAborted()
          return keep('未采用变更，继续原方案。'+clean(error.message))
        }
      }
      if(note){addNote(note);throw replan}
    }
    const graph=createStateGraph({initialState:'plan',onTransition:event=>trace.push(event),nodes:{
      async plan(){
        context.plan=state.plan=clean(buildPlan(state,metrics,request))
        if(meta.matchedSkills)state.plan.matchedSkills=clean(meta.matchedSkills)
        if(meta.prepare){
          context.prepared=await meta.prepare(context)
          Object.assign(state.plan,clean(context.prepared.plan))
          if(state.plan.pinReview?.needsReview?.length)state.requireApproval=true
          state.plan.steps[0].title='生成 '+state.plan.backend+' 原理图和 PCB'
        }
        save('plan.md',planMarkdown(state.plan))
        return {summary:state.plan.summary,next:'execute',pause:true}
      },
      async execute(){
        for(;;){
          try{
            await context.checkpoint('方案就绪')
            context.result=await worker(context)
            break
          }catch(e){
            if(e!==replan)throw e
            // Preserve the abandoned draft without publishing it or reusing its files.
            const previous={layoutSeal:state.layoutSeal,routingSeal:state.routingSeal,revision,taskId:id}
            await archiveDraft(revisionDir,previous,{signal})
            emit('replan',{canPause:true,placement:null,routeStarted:false,comparison:null,progress:0,steps:[],layoutSeal:null,routingSeal:null,failureCode:null,replans:(state.replans||0)+1})
            recoverable()
          }
        }
        return {next:'verify',summary:context.result?.summary||'执行完成'}
      },
      verify(){
        for(const a of state.attachments){
          const digest=createHash('sha256').update(fs.readFileSync(path.join(uploadDir,a.name))).digest('hex')
          if(digest!==a.sha256)throw Error('附件校验失败')
        }
        const artifact=context.result?.artifact
        if(artifact?.sha256&&createHash('sha256').update(fs.readFileSync(artifact.file)).digest('hex')!==artifact.sha256)
          throw Error('修订文件校验失败')
        return {next:'archive',summary:'复核完成'}
      },
      archive(){
        save('plan.md',planMarkdown(state.plan))
        save('report.md',['# '+state.title,context.note&&'补充说明 · '+context.note,
          context.result?.summary||'任务完成',JSON.stringify(context.result?.artifact)].filter(Boolean).join('\n\n'))
        return {summary:'报告已归档'}
      }
    }})
    async function run(){
      emit('start',{started:Date.now(),status:'running'})
      const {resumeAt}=await graph.run(context,{signal})
      // Planning may query the model and library. Only execution competes for a worker slot.
      signal.throwIfAborted()
      const gate=state.requireApproval?Promise.withResolvers():null
      state.status=gate?'awaiting_approval':'queued'
      persist()
      job.checkEvidence=records=>{
          const review=state.plan.pinReview
          if(!review?.needsReview?.length)return
          requireEvidence(review,records)
          const evidence=clean(Object.fromEntries(review.needsReview.map(({ref,model})=>
            [ref,{model,source:records[ref].source.trim(),checked:true,at:new Date().toISOString()}])))
          requireEvidence(review,evidence)
          context.prepared.plan.pinEvidence=state.plan.pinEvidence=evidence
          emit('step',{steps:[{node:'manual_evidence',label:'已登记人工核对依据',status:'done',summary:Object.keys(evidence).join('、')}]})
      }
      if(gate){
        state.pauseRequested=false
        job.resume=gate.resolve
        signal.addEventListener('abort',gate.resolve,{once:true})
      }
      emit('plan')
      if(gate){
        const note=await gate.promise
        signal.removeEventListener('abort',gate.resolve)
        signal.throwIfAborted()
        addNote(note)
        emit('queued',{status:'queued'})
      }
      // A resumed design can reach the router before the POST response is
      // rendered. Let the requesting canvas subscribe before taking a worker
      // slot. An absent viewer, or a CLI resume, must not block execution.
      if(meta.layoutRecovery && meta.waitForCanvas && !job.listeners.size){
        signal.throwIfAborted()
        await new Promise(resolve=>{
          const ready=()=>{
            clearTimeout(timer)
            signal.removeEventListener('abort',ready)
            delete job.canvasReady
            resolve()
          }
          const timer=setTimeout(ready,1500)
          job.canvasReady=ready
          signal.addEventListener('abort',ready,{once:true})
        })
        signal.throwIfAborted()
      }
      await acquire(async yieldSlot=>{
        context.yieldSlot=yieldSlot
        emit('resume',{status:'running'})
        await graph.run(context,{signal,resumeAt})
      },signal)
      return {status:'completed',progress:100,result:context.result}
    }
    emit('queued')
    const work=Promise.resolve().then(run)
    job.done = work.catch(e=>({
      status:signal.aborted&&!job.transferring&&!state.guided?'cancelled':'failed',
      error:signal.aborted?'任务已取消':errorMessage(e),
      ...(e?.diagnostics?.failureCode?{
        failureCode:e.diagnostics.failureCode,
        endpoints:e.diagnostics.endpoints??[],
        nearbyObstacles:e.diagnostics.nearbyObstacles??[],
        isConfirmedRootCause:false
      }:{})
    }))
      .then(out=>{
        const endedAt=Date.now()
        const steps = state.steps.map(s=>{
          if (out.status==='completed' && state.mode==='design' && s.status==='pending')return {...s,status:'skipped'}
          if (out.status==='completed' && ['active','retry','pending'].includes(s.status)) {
            const startedAt=s.startedAt??endedAt
            return {...s,status:'done',startedAt,finishedAt:endedAt,ms:s.ms??Math.max(0,endedAt-startedAt)}
          }
          if (['active','retry'].includes(s.status)) {
            const startedAt=s.startedAt??endedAt
            return {...s,status:'stopped',startedAt,finishedAt:endedAt,ms:s.ms??Math.max(0,endedAt-startedAt)}
          }
          return s
        })
        Object.assign(state,clean({...out,steps,output:state.output,ended:endedAt}))
        if(state.status==='failed'&&(state.canSteer||state.layoutSeal||state.routingSeal||meta.layoutRecovery)&&request)state.retryPrompt=clean([request,state.note].filter(Boolean).join('\n'))
        state.canPause=state.pauseRequested=false
        job.pause=null
        job.controller=null
        job.resume=null
        try{
          append('assistant',state.error||state.result?.summary||state.status)
          if(state.error)save('report.md','# '+state.title+'\n\n'+state.error)
          persist()
          for(const name of ['plan.md','report.md','trace.json','project.circuilab.json']){
            const f=path.join(workspace,'agent',name)
            if(fs.existsSync(f))atomicWrite(path.join(revisionDir,name),fs.readFileSync(f))
          }
          store.saveTask(state)
        }catch(e){state.status='failed';state.error=clean(errorMessage(e))}
        emit('end')
        for(const [key,j] of jobs) if(jobs.size>100 && !j.controller) jobs.delete(key)
        return snapshot(job)
      })
    return {id,done:job.done,workspaceDir:workspace}
  }
  return {start,withEdaLock,isBusy,
    activity:(id,after)=>readJournal(jobs.get(id)?.state,after),
    frame(id,n){
      const state=jobs.get(id)?.state
      if(!state)return
      if(n!=null)return journalFrame(state,n)
      if(frames.has(id))return frames.get(id)
      if(state.status==='failed'&&state.activity?.picture)return journalFrame(state,state.activity.picture)
    },
    list:()=>Array.from(jobs.values(),snapshot).sort((a,b)=>b.created-a.created),
    workspaceDirs:()=>Array.from(jobs.values(),j=>j.state.workspaceDir),
    get:id=>jobs.has(id)?snapshot(jobs.get(id)):null,
    discardLayoutCheckpoint(id){
      const job=jobs.get(id)
      if(job?.state.status!=='failed')return
      delete job.state.layoutSeal
      store.saveTask(job.state)
    },
    discardRoutingCheckpoint(id){
      const job=jobs.get(id)
      if(!job)return
      delete job.state.routingSeal
      store.saveTask(job.state)
    },
    claimResume(id){
      if(resuming.has(id))return false
      const job=jobs.get(id)
      if(!job||job.state.checkpointConsumedBy)return false
      resuming.add(id)
      return true
    },
    finishResume(id,newTaskId=null){
      resuming.delete(id)
      const job=jobs.get(id)
      if(job&&newTaskId){
        job.state.checkpointConsumedBy=newTaskId
        store.saveTask(job.state)
      }
    },
    stopPausedForResume(id){
      const job=jobs.get(id)
      if(job?.controller&&job.state.status==='paused'){
        job.transferring=true
        job.controller.abort()
        return job.done
      }
    },
    pause(id){
      const j=jobs.get(id)
      if(!j?.controller||j.controller.signal.aborted||!j.state.canPause||j.state.pauseRequested||j.state.status!=='running')return false
      j.pause()
      return true
    },
    chooseWiring(id,body){
      const j=jobs.get(id)
      if(!j?.choose||j.controller.signal.aborted||j.state.status!=='awaiting_approval')return false
      try{j.choose(body);return true}catch{return false}
    },
    approve(id,{note='',pinEvidence,changeHash,decline=false}={}){
      const j=jobs.get(id)
      if(!j?.resume||j.controller.signal.aborted||resuming.has(id))return false
      if(typeof note!=='string'||note.length>4000)throw Error('补充说明最多 4000 字')
      if(decline===true&&(!j.checkChanges||!j.reversible||!changeHash))throw Error('没有可放弃的提案')
      if(j.checkChanges){
        if(note.trim())throw Error('确认电气变更时不能同时追加要求')
        j.checkChanges(changeHash)
      }else if(changeHash)throw Error('电气确认已失效')
      if(j.state.status==='awaiting_approval'&&decline!==true)j.checkEvidence?.(pinEvidence)
      if(j.state.status==='paused'&&note.trim()&&(!j.state.canSteer|| (j.state.replans||0)>=3))throw Error('当前仅支持继续原方案')
      j.resume(decline===true?false:note.trim())
      j.resume=null
      return true
    },
    cancel(id){const j=jobs.get(id); if(!j?.controller)return false; j.controller.abort(); return true},
    subscribe(id,listener,{live=false}={}){
      const j=jobs.get(id)
      if(!j)throw Error('找不到任务')
      if(live)listener({type:j.controller?'snapshot':'end',task:snapshot(j)})
      else j.events.forEach(listener)
      j.listeners.add(listener)
      if(live)j.canvasReady?.()
      return ()=>j.listeners.delete(listener)
    }}
}
