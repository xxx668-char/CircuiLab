import fs from 'node:fs'
import {randomUUID,createHash} from 'node:crypto'
import {atomicWrite,redact,workspaceFile,safeCleanup} from '../core/runtime/project-store.js'
import {collectSensitiveKeys} from '../core/llm/client.js'
import {listLessons} from '../core/eda/auto-board/experience.js'

const uuid=/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/
const key=/^[a-zA-Z0-9_-]{6,96}$/
const summary=({id,title,updated,projectId,taskId,revision})=>({id,title,updated,projectId,taskId,revision})
const problem=(message,status=400)=>Object.assign(Error(message),{status})
const brief=(s,n)=>typeof s==='string'?s.trim().slice(0,n):''
export function cleanText(text,keys=[]){
  return redact(String(text),keys).replace(/\b[a-z]:[\\/][^\r\n"<>|]+/gi,'[本地路径]')
    .replace(/(?:\/(?:home|Users)\/)[^\s"<>]+/g,'[本地路径]')
}

// A decision is advisory. Only reject explicit comparisons we can check against copper.
export function conflict(text,board){
  const values={'两':2,'二':2,'四':4,'六':6,'八':8}
  for(const m of text.matchAll(/(?:^|[^\d])(\d+|[两二四六八])\s*层(?:板|PCB|叠层)?/gi)){
    if((values[m[1]]||Number(m[1]))!==board.layers)return '与当前 '+board.layers+' 层板不一致'
  }
  for(const m of text.matchAll(/\b([a-z]+\d+)[.．](\w+)\s*(?:=|连接到|连接|接到|接)\s*([a-z0-9_+\-./]+)/gi)){
    const pin=(m[1]+'.'+m[2]).toUpperCase()
    const net=board.pins.get(pin)
    if(!net||net.toUpperCase()!==m[3].toUpperCase())return pin+' 与当前网络不一致'
  }
  return ''
}

// Bind to stable IDs, never to a project name or the most recent global job.
export function resolveTask(link,get){
  const seen=new Set()
  let id=link.taskId
  while(id&&!seen.has(id)){
    seen.add(id)
    const t=get(id)
    if(!t||t.id!==id||t.projectId!==link.projectId||
       (id===link.taskId&&link.revision!=null&&t.revision!==link.revision))return
    if(!t.checkpointConsumedBy)return t
    id=t.checkpointConsumedBy
  }
}

export function conversationStore({dataDir,providerStore,tasks,readBoard}){
  const root=()=>workspaceFile(dataDir,'conversations')
  const file=id=>{
    if(!uuid.test(id)||typeof id!=='string')throw problem('对话编号无效')
    return workspaceFile(dataDir,'conversations',id+'.json')
  }
  const inflight=new Map()
  const service={handle,begin,get:id=>get(id),save,inflight}
  const get=id=>{
    const f=file(id)
    if(!fs.existsSync(f))throw problem('对话已删除或不存在',404)
    let row
    try{row=JSON.parse(fs.readFileSync(f,'utf8'))}catch{throw problem('对话记录无法读取')}
    if(row?.id!==id||!Array.isArray(row.turns)||!Array.isArray(row.decisions))throw problem('对话记录格式无效')
    return row
  }
  // Index only titles and confirmed decisions. Text search reads on demand.
  let index
  function catalog(){
    if(!index){
      index=new Map()
      if(fs.existsSync(root()))for(const f of fs.readdirSync(root())){
        if(!f.endsWith('.json')||!uuid.test(f.slice(0,-5)))continue
        try{indexRow(get(f.slice(0,-5)))}catch{} // one corrupt file must not hide other sessions
      }
    }
    return index
  }
  function indexRow(row){index.set(row.id,{...summary(row),decisions:row.decisions})}
  function save(row){
    row.updated=Date.now()
    catalog()
    atomicWrite(file(row.id),JSON.stringify(row))
    indexRow(row)
  }
  const keys=()=>collectSensitiveKeys({},providerStore.load())
  function context(row){
    if(!row.projectId)return null
    const job=resolveTask(row,tasks.get)
    let board
    try{board=readBoard(row.projectId)}catch{board={invalid:true}}
    const missing=!!row.taskId&&!job
    const stale=!!board?.invalid||missing||(!board&&!job)
    const digest=board?.hash
    const current=board?.revision
    const accepted=[],held=[],pending=[]
    for(const source of catalog().values()){
      if(source.projectId!==row.projectId)continue
      for(const d of source.decisions){
        const reason=stale||!digest?'工程状态待核对':d.hash!==digest||current!==d.revision?'修订已变化':conflict(d.text,board)
        const unknown=/(待核实|待实测|暂不清楚|尚未测|未实测|待测|未确认|未知|待确认|不确定)/.test(d.text)
        const entries=reason?held:unknown?pending:accepted
        entries.push({reason,text:d.text,revision:d.revision,source:source.title,id:d.id,sessionId:source.id})
      }
    }
    const facts=[]
    if(!stale&&digest){
      facts.push('板图修订 '+current,board.layers+' 层 · '+board.components+' 个器件 · '+board.nets+' 个网络')
      if(job?.revision===current&&job.status==='completed'&&job.result?.verified&&job.result.artifact?.sha256===digest){
        const report=job.result.report
        if(report?.pcbHash===digest){
          const counts=[['ERC 错误',report.ercErrorCount],['ERC 警告',report.ercWarningCount],['DRC 问题',report.drcCount],['飞线',report.ratlineCount]]
            .filter(([,n])=>Number.isInteger(n)&&n>=0).map(([label,n])=>label+' '+n)
          if(report.readback===true)counts.push('工程回读通过')
          if(counts.length)facts.push('本次核验记录 · '+counts.join(' · '))
        }
        const lessons=listLessons(dataDir)
        const learning=job.result?.report?.comparison?.learning||''
        const proof=learning.match(/ · ([a-f0-9]{12})$/)?.[1]
        const hit=proof&&lessons.find(l=>l.state==='verified'&&l.proof.startsWith(proof)&&l.proof===job.result?.artifact?.sha256)
        if(hit)facts.push('该修订曾验证布局策略 '+hit.strategy+'，新布局仍需重新检查')
      }
    }
    if(!stale&&job){
      const label={completed:'已完成',running:'进行中',queued:'排队中',failed:'失败',cancelled:'已停止',paused:'暂停',awaiting_approval:'待确认'}
      facts.push('任务修订 '+job.revision+' · '+(label[job.status]||job.status))
    }
    const mismatch=!!job&&current!=null&&current>job.revision
    return {facts,accepted,held,pending,revision:current,hash:digest,taskId:job?.id,
      notice:missing?'原任务已不可用，请重新关联':stale?'未能核对工程或修订，请重新关联':mismatch?'已有较新的板图修订，请先核对差异':'',
      stale,mismatch}
  }
  function open(row){
    const ref=context(row)
    const turns=row.turns.map(t=>t.state==='waiting'&&!inflight.has(row.id)?{...t,state:'interrupted'}:t)
    return {...summary(row),turns,memory:ref,boardPlan:service.draft?.(row)}
  }
  function handle(method,url,params,body,send){
    const match=url.match(/^\/api\/assistant\/sessions(?:\/([\w-]+))?$/)
    if(!match)return false
    const id=match[1]
    try{
      if(!id&&method==='GET'){
        const q=brief(params.get('q'),120).toLowerCase()
        const result=[]
        for(const entry of catalog().values()){
          if(q&&!entry.title.toLowerCase().includes(q)){
            let row
            try{row=get(entry.id)}catch{continue}
            if(!row.turns.some(t=>(t.prompt+'\n'+t.answer).toLowerCase().includes(q))&&!row.decisions.some(d=>d.text.toLowerCase().includes(q)))continue
          }
          result.push(summary(entry))
        }
        send(result.sort((a,b)=>b.updated-a.updated))
      }else if(!id&&method==='POST'){
        const job=typeof body.taskId==='string'?tasks.get(body.taskId):null
        const projectId=body.projectId||job?.projectId
        if(body.taskId&&(!job||job.projectId!==projectId)||projectId&&(typeof projectId!=='string'||!key.test(projectId)))throw problem('工程或任务不匹配')
        if(projectId&&!job&&!readBoard(projectId))throw problem('请先打开工程')
        const title=brief(cleanText(body.title||job?.title||'',keys()),72)||'新对话'
        const row={id:randomUUID(),title,projectId,taskId:job?.id,revision:job?.revision,turns:[],decisions:[]}
        save(row);send(open(row))
      }else if(id&&method==='GET')send(open(get(id)))
      else if(id&&method==='DELETE'){
        get(id)
        const seal=workspaceFile(dataDir,'conversations','prepared',id+'.json')
        if(fs.existsSync(seal))fs.unlinkSync(seal)
        safeCleanup(workspaceFile(dataDir,'conversations','prepared',id))
        fs.unlinkSync(file(id))
        index?.delete(id)
        inflight.get(id)?.abort()
        send({deleted:true})
      }else if(id&&method==='PUT'){
        const row=get(id)
        if(body.action==='rename'){
          const title=brief(cleanText(body.title||'',keys()),72)
          if(!title)throw problem('请输入对话名称')
          row.title=title
        }else if(body.action==='confirm'){
          const ref=context(row),text=brief(cleanText(body.text||'',keys()),240)
          if(!ref?.hash||ref.stale||ref.mismatch||ref.hash!==body.hash||ref.revision!==body.revision)
            throw problem('板图已变化，请重新核对后再确认',409)
          if(!text||row.decisions.length>=32)throw problem('请检查决定内容或条数')
          row.decisions.push({text,hash:ref.hash,revision:ref.revision,id:randomUUID()})
        }else if(body.action==='forget')row.decisions=row.decisions.filter(d=>d.id!==body.id)
        else throw problem('无效的对话操作')
        save(row);send(open(row))
      }else throw problem('无效的对话操作')
    }catch(e){send({error:e.status?e.message:'本地会话操作失败，请检查目录或工程关联'},e.status||400)}
    return true
  }
  function begin(id,turnId,prompt,controller,secret){
    const row=get(id)
    if(inflight.has(id)||row.turns.some(t=>t.id===turnId))throw problem('当前对话已有请求，请勿重复发送',409)
    const memory=context(row)
    // Revocation, rollback and a new checkpoint invalidate the previous model context only.
    const scope=memory&&createHash('sha256').update(JSON.stringify([memory.taskId,memory.revision,memory.hash,
      memory.accepted.map(d=>d.id),memory.pending.map(d=>d.id),memory.facts])).digest('hex')
    const history=row.turns.filter(t=>t.state==='done'&&(memory?!memory.stale&&t.scope===scope:true)).slice(-4)
      .flatMap(t=>[{role:'user',text:t.prompt.slice(-1600)},{role:'assistant',text:t.answer.slice(-1600)}])
    row.turns.push({id:turnId,prompt:cleanText(prompt,secret),answer:'',state:'waiting',hash:memory?.hash,scope})
    save(row)
    inflight.set(id,controller)
    const draft=service.draft?.(row)
    const activeSummary=draft?.summary||(!draft?.previous?.unverified?draft?.previous?.summary:undefined)
    const pendingPlan=draft&&!row.projectId?{
      version:draft.version,status:draft.state,requests:draft.requests,target:activeSummary?.target,previousVersion:draft.previous?.version,
      layout:activeSummary?.layout,risks:activeSummary?.risks,issue:draft.error,
      parts:activeSummary?.parts.slice(0,48).map(x=>[x.ref,x.model,x.part])}:undefined
    return {memory,history,pendingPlan,finish(answer,state,stats){
      if(inflight.get(id)!==controller)return
      inflight.delete(id)
      if(!fs.existsSync(file(id)))return
      const current=get(id),turn=current.turns.at(-1)
      if(turn?.id!==turnId)return
      Object.assign(turn,{answer:cleanText(answer,secret),state,stats})
      save(current)
    }}
  }
  return service
}
