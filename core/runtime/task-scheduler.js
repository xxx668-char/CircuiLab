import {randomUUID,createHash} from 'node:crypto'
import fs from 'node:fs'
import {createStateGraph} from './state-graph.js'
import {buildPlan,planMarkdown} from './task-plan.js'
import path from 'node:path'
import {createProjectStore,createWorkspace,confinedWorkspace,conversation,nextRevision,atomicWrite,redact,errorMessage} from './project-store.js'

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
  return async (fn,signal) => {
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
    try { signal?.throwIfAborted(); return await fn() }
    finally { active--; pump() }
  }
}
export function createTaskScheduler({dataDir,projectsRoot=path.resolve(dataDir,'projects'),maxConcurrent=4,edaConcurrency=1}) {
  const acquire = semaphore(maxConcurrent), withEdaLock = semaphore(edaConcurrency)
  const jobs = new Map(), store = createProjectStore(dataDir)
  const snapshot = j => structuredClone(j.state)
  for (const state of store.tasks()) jobs.set(state.id,{state,events:[{type:'end',task:state}],listeners:new Set()})
  function start(meta, worker, sensitive = []) {
    const id = meta.id ?? randomUUID()
    if (!/^[a-zA-Z0-9_-]{6,64}$/.test(id) || jobs.has(id)) throw Error('任务编号无效或重复')
    const clean=value=>redact(value,sensitive)
    const controller = new AbortController(), signal = controller.signal
    const {attachments:files=[],metrics,request}=meta
    const state = clean({id,title:meta.title||'工程任务',boardId:meta.boardId,mode:meta.mode,scope:meta.scope,
      requireApproval:meta.requireApproval===true,attachments:files.map(a=>a.info),
      created:Date.now(),status:'queued',progress:0,steps:[],output:''})
    const root=typeof projectsRoot==='function'?projectsRoot():projectsRoot
    const continuing=meta.continueInWorkspace===true
    const known=[...jobs.values()].map(j=>j.state).concat(store.recent())
    const previous=continuing&&known.find(t=>meta.projectId?t.projectId===meta.projectId||t.id===meta.projectId:
      meta.workspaceDir&&!path.relative(t.workspaceDir,meta.workspaceDir))
    if(continuing&&meta.projectId&&!previous)throw Error('未找到当前工程')
    const workspace=state.workspaceDir=continuing?confinedWorkspace(root,meta.workspaceDir||previous?.workspaceDir):createWorkspace(root,state.title,id)
    if(previous&&path.relative(workspace,previous.workspaceDir))throw Error('工程目录不匹配')
    if([...jobs.values()].some(j=>j.controller&&!path.relative(workspace,j.state.workspaceDir)))throw Error('工程仍在执行，请新建并行任务')
    state.projectId=previous?.projectId||previous?.id||id
    const history=conversation(workspace)
    const {revision,revisionDir}=nextRevision(workspace)
    state.revision=revision
    const recent=history.slice(-8).map(t=>t.role+' '+t.content.slice(0,1000)).join('\n')
    const append=(role,content)=>{
      history.push(clean({role,content:String(content||''),revision,taskId:id,time:Date.now()}))
      atomicWrite(path.join(workspace,'agent','conversation.json'),JSON.stringify(history,null,2))
    }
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
    const job = {state,controller,events:[],listeners:new Set()}
    jobs.set(id,job)
    function emit(type,patch={}) {
      if (signal.aborted && type!=='end') return
      const safe = clean(patch)
      if (type==='delta') state.output += safe.text
      else Object.assign(state,safe)
      const event = type==='delta' ? {type,...safe} : {type,task:snapshot(job)}
      if(type==='plan')Object.assign(event,{plan:state.plan,workspaceDir:workspace})
      job.events.push(event)
      for(const fn of job.listeners) fn(event)
    }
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
    const context={id,workspace,projectId:state.projectId,revision,revisionDir,recent,signal,emit,clean,
      images:files.flatMap(a=>a.visionInputs??[]),withEdaLock:fn=>withEdaLock(fn,signal)}
    const graph=createStateGraph({initialState:'plan',onTransition:event=>trace.push(event),nodes:{
      async plan(){
        context.plan=state.plan=clean(buildPlan(state,metrics,request))
        if(meta.matchedSkills)state.plan.matchedSkills=clean(meta.matchedSkills)
        if(meta.prepare){
          context.prepared=await meta.prepare(context)
          Object.assign(state.plan,clean(context.prepared.plan))
          state.plan.steps[0].title='生成 '+state.plan.backend+' 原理图和 PCB'
        }
        save('plan.md',planMarkdown(state.plan))
        return {summary:state.plan.summary,next:'execute',pause:true}
      },
      async execute(){
        context.result=await worker(context)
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
      if(gate){
        job.resume=gate.resolve
        signal.addEventListener('abort',gate.resolve,{once:true})
      }
      emit('plan')
      if(gate){
        const note=await gate.promise
        signal.removeEventListener('abort',gate.resolve)
        signal.throwIfAborted()
        context.note=state.note=clean(note)
        if(context.note)append('user',context.note)
        emit('queued',{status:'queued'})
      }
      await acquire(async()=>{
        emit('resume',{status:'running'})
        await graph.run(context,{signal,resumeAt})
      },signal)
      return {status:'completed',progress:100,result:context.result}
    }
    emit('queued')
    const work=Promise.resolve().then(run)
    job.done = work.catch(e=>({status:signal.aborted?'cancelled':'failed',error:signal.aborted?'任务已取消':errorMessage(e)}))
      .then(out=>{
        const steps = state.steps.map(s=>['active','retry'].includes(s.status)? {...s,status:'stopped'}:s)
        Object.assign(state,clean({...out,steps,output:state.output,ended:Date.now()}))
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
  return {start,withEdaLock,list:()=>Array.from(jobs.values(),snapshot).sort((a,b)=>b.created-a.created),
    workspaceDirs:()=>Array.from(jobs.values(),j=>j.state.workspaceDir),
    get:id=>jobs.has(id)?snapshot(jobs.get(id)):null,
    approve(id,{note=''}={}){
      const j=jobs.get(id)
      if(!j?.resume||j.controller.signal.aborted)return false
      if(typeof note!=='string'||note.length>4000)throw Error('补充说明最多 4000 字')
      j.resume(note.trim())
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
      return ()=>j.listeners.delete(listener)
    }}
}
