import {listLessons,revokeLesson} from '../core/eda/auto-board/experience.js'
import {intent} from '../web/js/assistant-intent.js'
import {desktopStream} from '../core/llm/desktop-stream.js'
import {conversationStore} from './conversations.js'
import {revisionReview,checkDelivery} from '../core/eda/revision-review.js'
import {requireCandidate} from './candidate-adoption.js'
import {attachPlacement,movePort} from './prelayout.js'
import {boardPlans} from './board-plans.js'
import {chatChannel} from './chat.js'
import {createMentor} from './mentor.js'
import {planPlacement} from '../core/eda/auto-board/placement-handoff.js'
import {readPlanning} from '../core/eda/auto-board/planning-repair.js'
import {restoreProfile,publicProfiles} from '../core/llm/profile-store.js'
import {applyCopper} from '../core/eda/modular-edit.js'
import {checkEdit,snapshot,evidence,revisionPath,verifyProofBinding,recordManufacturingCheck} from '../core/eda/revision-proof.js'
import {previewLocalEdit,confirmLocalEdit,LocalEditError} from '../core/agent/local-edit-session.js'
import {readRoutingCheckpoint,claimRoutingCheckpoint} from '../core/eda/auto-board/routing-checkpoint.js'
import {openEditor,planBranch} from '../core/eda/auto-board/routing-guidance.js'
import {GuideError} from '../core/eda/auto-board/route-zone.js'
import {requirements,localDesignTarget} from '../core/eda/auto-board/circuit-ir.js'
import {readLayoutCheckpoint,stageGuidedHandoff} from '../core/eda/auto-board/transfer-checkpoint.js'
import {member as candidateMember,sheet as candidateSheet} from '../core/eda/auto-board/native.js'
import {compareOrders} from '../core/agent/hand-cost.js'
import {isHarnessAuthorized,runPcbTask} from './pcb-harness.js'
import {errorResult} from '../core/agent/contracts.js'
import http from 'node:http'
import {once} from 'node:events'
import path from 'node:path'
import {fileURLToPath,pathToFileURL} from 'node:url'
import fs from 'node:fs'
import {randomUUID} from 'node:crypto'
import {attachments,metrics} from './attachments.js'
import {workspaceConfig,openFolder} from '../core/runtime/workspace.js'
import {createTaskScheduler} from '../core/runtime/task-scheduler.js'
import {createProjectStore,createWorkspace,workspaceFile,conversation,appendConversation,confinedWorkspace,
  nextRevision,safeCleanup,safeName,atomicWrite,redact,errorMessage} from '../core/runtime/project-store.js'
import {loadSource,parseBoardText,createSyntheticLargeBoard} from '../core/eda/board-loader.js'
import {kicadStatus} from '../core/eda/kicad-bridge.js'
import {edaStatus,lookupCatalog} from '../core/eda/jlc-bridge.js'
import {providers,listModels,testConnection,collectSensitiveKeys,resolveRoleOptions} from '../core/llm/client.js'
import {createProviderStore} from '../core/llm/profile-store.js'
import {prepareEngineering,inspect,runEngineeringTask} from './engineering.js'
import {applyComponentMove,sha256} from '../core/eda/modular-edit.js'
import {diffBoards,listProjectRevisions,resolveRevisionFile} from '../core/eda/revision-diff.js'
import {runDfmCheck,exportManufacturingPack,listExportPacks} from '../core/eda/manufacture.js'
import {buildBoard3DScene,checkEnclosureFit,parseStl,parseStepShell} from '../core/eda/enclosure-3d.js'
import {createSkillRegistry} from '../core/ecosystem/skills.js'
import {createMcpRegistry} from '../core/ecosystem/mcp-registry.js'
const root=fileURLToPath(new URL('../',import.meta.url))
const web=path.join(root,'web')
const three=path.resolve(root,'node_modules/three/build')
const csp="default-src 'self'; style-src 'self' 'unsafe-inline'; object-src 'none'; frame-ancestors 'none'"

function taskOptions(body,saved,{localOnly=false}={}){
  if(body.layoutPolicy!=null&&!['balanced','quality','compact','compare','manual'].includes(body.layoutPolicy))throw Error('布局策略无效')
  if(body.layers!=null&&![2,4].includes(body.layers))throw Error('仅支持两层或四层板')
  body.lockedLayers=body.layers===2||body.layers===4
  body.layers=body.layers===4?4:2
  if(localOnly)return {...body,provider:undefined}
  if(body.provider)return body
  const required=body.mode==='edit'||body.mode==='design'&&!body.componentPlan
  const selected=body.profileId||body.activeProfileId
  // Local inspection and structured plans stay offline unless a model was requested.
  if(!required&&!selected&&!body.roleRouting&&!body.roleConfigs)return body
  const id=selected||body.roleRouting?.plannerProfileId||saved.roleRouting.plannerProfileId||saved.profiles.find(p=>p.active)?.id
  if(id){
    if(!saved.profiles.some(p=>p.id===id))throw Error('未找到指定模型配置')
    body.roleRouting={...body.roleRouting,plannerProfileId:id}
  }
  const base=resolveRoleOptions(body,'planner',{store:saved})
  const options=!base.provider&&body.mode==='read'?resolveRoleOptions(body,'fast',{store:saved}):base
  if(required&&!options.provider)throw Error('请先选择模型服务')
  return options
}

function enclosureFit(workspace,board,body,bom){
  const {base64,reuseSaved=false,offsetX,offsetY,offsetZ,wallMm,minClearanceMm}=body
  const limit=20*1024*1024,file=workspaceFile(workspace,'agent','enclosure-fit.json')
  if(typeof reuseSaved!=='boolean')throw Error('外壳复用参数无效')
  const saved=reuseSaved&&fs.existsSync(file)?JSON.parse(fs.readFileSync(file,'utf8')).shell:null
  const requested=body.name??saved?.name
  if(typeof requested!=='string'||!/\.(stl|step|stp)$/i.test(requested)||requested!==safeName(requested,160))
    throw Error('外壳文件名或格式无效')
  const ext=path.extname(requested)
  const name=safeName(redact(requested.slice(0,-ext.length)),160-ext.length)+ext
  const upload=workspaceFile(workspace,'uploads',name)
  let bytes
  if(reuseSaved){
    const stat=fs.statSync(upload)
    if(!stat.isFile()||stat.size>limit)throw Error('外壳文件无效或超过 20 MiB')
    bytes=fs.readFileSync(upload)
    if(saved?.name&&path.relative(saved.name,name)===''&&saved.sha256!==sha256(bytes))throw Error('外壳 SHA-256 校验失败')
  }else{
    if(typeof base64!=='string'||!base64.length||base64.length>4*Math.ceil(limit/3)||base64.length%4)
      throw Error('外壳编码无效或超过 20 MiB')
    bytes=Buffer.from(base64,'base64')
    if(bytes.length>limit||bytes.toString('base64')!==base64)throw Error('外壳编码无效或超过 20 MiB')
  }
  const parsed=/\.stl$/i.test(name)?parseStl(bytes):parseStepShell(bytes.toString('utf8'))
  const fit=checkEnclosureFit(board,parsed,{offsetX,offsetY,offsetZ,wallMm,minClearanceMm,bom})
  const {format,triangleCount=0,pointCount=0,bounds,previewPositions=[],bosses=[]}=parsed
  const shell={name,format,triangleCount,pointCount,bounds,bosses,sha256:sha256(bytes)}
  const report=redact({shell,fit})
  if(!reuseSaved)atomicWrite(upload,bytes)
  atomicWrite(file,JSON.stringify(report,null,2))
  return {shell:{...report.shell,previewPositions},fit:report.fit}
}

export async function startServer({dataDir=path.join(root,'data'),port=0,converter,lookup=lookupCatalog,verifyNative,mentorVerifier,projectsRoot,
  pcbHarness={token:process.env.CIRCUILAB_HARNESS_TOKEN,projectId:process.env.CIRCUILAB_HARNESS_PROJECT_ID},smoke=process.env.CIRCUILAB_SMOKE==='1',headless=smoke||!!process.env.NODE_TEST_CONTEXT,rememberPort=!!process.versions.electron&&!smoke}={}){
  const store=createProjectStore(dataDir),boards=new Map()
  const providerStore=createProviderStore(dataDir)
  const config=workspaceConfig({dataDir,projectsRoot,store,smoke,taskRoots:()=>tasks.workspaceDirs()})
  const tasks=createTaskScheduler({dataDir,projectsRoot:config.root})
  const taskModelUpdaters=new Map()
  const skills=createSkillRegistry({dataDir,projectsRoot:config.root,builtinDir:path.join(root,'skills')})
  const conversations=conversationStore({providerStore,dataDir,tasks,readBoard(id){
    const {workspace}=project(id)
    const entry=listProjectRevisions(workspace).at(-1)
    if(!entry)return null
    const {board,sha256:hash}=readRevision(workspace,entry)
    return {revision:entry.revision,hash,layers:board.layers.filter(Boolean).length,
      components:board.components.length,nets:board.nets.length,
      pins:new Map(board.pads.filter(p=>p.ref&&p.num!=null).map(p=>[(p.ref+'.'+p.num).toUpperCase(),p.net||'']))}
  }})
  const streamPool=desktopStream(dataDir)
  const plans=boardPlans({dataDir,conversations,providerStore,tasks,skills,lookup,taskOptions})
  conversations.draft=plans.draft
  const chat=chatChannel({desktopStream:streamPool,providerStore,skills,dataDir,lookup,tasks,conversations})
  const mcpRegistry=createMcpRegistry({dataDir})
  function project(id,dir){
    const rows=[...tasks.list(),...store.recent()]
    const row=rows.find(r=>id?r.projectId===id||r.id===id:dir&&r.workspaceDir&&!path.relative(dir,r.workspaceDir))
    if(!row)throw Error('未找到已登记的工程')
    const workspace=confinedWorkspace(config.root(),config.resolveFolder(row.workspaceDir))
    if(dir&&path.relative(dir,workspace))throw Error('工程目录不匹配')
    return {workspace,id:row.projectId||row.id,row}
  }
  function readRevision(workspace,entry){
    const file=workspaceFile(workspace,entry.file),name=path.basename(file)
    if(!/\.(epcb2|kicad_pcb|pcbdoc)$/i.test(name)||fs.statSync(file).size>64*1024*1024)throw Error('修订文件格式或大小无效')
    const bytes=fs.readFileSync(file)
    const hash=sha256(bytes),text=bytes.toString('utf8')
    if(entry.sha256&&hash!==entry.sha256||sha256(text)!==hash)throw Error('修订文件 SHA-256 校验失败')
    return {file,name,text,sha256:hash,board:parseBoardText(text,name)}
  }
  function register(src,{workspace,id},revision){
    const key=id+'-rev-'+revision
    const proof=evidence(workspace,revision,src.sha256)
    const svg=workspaceFile(workspace,proof&&revision?revisionPath(workspace,revision):workspace,'agent','schematic-preview.svg')
    Object.assign(src.board,{id:key,projectId:id,revision,proof,workspaceDir:workspace,
      schematicUrl:fs.existsSync(svg)?'/api/projects/'+id+'/schematic':undefined})
    src.board.deliveryReview=revisionReview(workspace,src.board)
    boards.set(key,src)
    return src
  }
  // Keep a generated project discoverable after the task history rolls over.
  // Store only the project locator and thumbnail metrics. Re-open always reads
  // the latest revision and validates its evidence, never this cached summary.
  function rememberRevision(board,prior){
    if(!board.revision||!board.proof?.project)return
    const {id,workspace,row}=prior
    const previous=store.recent().find(item=>item.id===id)
    if(previous?.path||previous?.revision===board.revision)return
    store.remember({...metrics(board),id,workspaceDir:workspace,revision:board.revision,
      name:previous?.name||row.title||board.name})
  }
  function latest(prior){
    const {workspace,row}=prior
    let current=listProjectRevisions(workspace).at(-1)
    const task=tasks.list().filter(t=>t.workspaceDir===workspace&&t.status==='completed'&&t.result?.artifact)
      .sort((a,b)=>b.revision-a.revision)[0]
    if(task&&(!current||task.revision>=current.revision)){
      const artifact=task.result.artifact,file=Array.isArray(artifact)?artifact[0]:artifact.file
      if(task.revision===current?.revision&&path.relative(current.file,file))throw Error('任务与修订文件不匹配')
      current={file,revision:task.revision,sha256:artifact.sha256??(current?.file===file?current.sha256:null)}
    }
    if(!current)return row.boardId==='large-150'?boards.get(row.boardId):undefined
    return register(readRevision(workspace,current),prior,current.revision)
  }
  function editable(prior){
    if(tasks.isBusy(prior.workspace))throw Error('工程任务尚未结束，请稍后重试')
    const src=latest(prior)
    if(!src?.text||!src.file)throw Error('工程没有可编辑的 KiCad 或嘉立创板图，压力测试板仅用于检查')
    return src
  }
  function boardFor3D(prior){
    const current=latest(prior)
    if(!current)throw Error('工程尚无板图')
    // An opened EPRO2 archive can supply pad geometry from separate footprint
    // files. Reuse it only if the verified revision still has identical PCB text.
    const original=boards.get(prior.id)
    return original?.text&&original.text===current.text?original.board:current.board
  }
  function materials(workspace){
    const row=listProjectRevisions(workspace).at(-1)
    return row&&Object.keys(evidence(workspace,row.revision,row.sha256)?.files||{}).length?revisionPath(workspace,row.revision):workspace
  }
  function readBom(workspace){
    const file=workspaceFile(workspace,materials(workspace),'agent','bom.json')
    return fs.existsSync(file)?JSON.parse(fs.readFileSync(file,'utf8')):[]
  }
  const revising=new Set()
  const mentor=createMentor({project(id){
    const prior=project(id)
    // A later read-only task can be the first matching row, with no import path.
    const source=store.recent().find(r=>r.id===prior.id&&r.workspaceDir===prior.workspace&&r.path)
    if(source)return {...prior,row:source}
    const file=workspaceFile(prior.workspace,'agent','project.circuilab.json')
    if(fs.existsSync(file)){
      const record=JSON.parse(fs.readFileSync(file,'utf8'))
      if(record.id===prior.id&&record.workspaceDir===prior.workspace&&record.path)return {...prior,row:record}
    }
    return prior
  },editable,revising,withEdaLock:tasks.withEdaLock,verify:mentorVerifier})
  async function revise(prior,body,rollback=false,candidate){
    if(revising.has(prior.workspace))throw Error('正在保存修订')
    revising.add(prior.workspace)
    try{return await reviseLocked(prior,body,rollback,candidate)}finally{revising.delete(prior.workspace)}
  }
  async function reviseLocked(prior,body,rollback,candidate){
    const {workspace}=prior,src=editable(prior)
    if(body.revision!==undefined&&src.board.revision!==body.revision)throw Error('板图已更新，请刷新')
    const {ref,dxMm=0,dyMm=0,rotateDeg=0}=body
    const target=rollback?resolveRevisionFile(workspace,body.targetRevision):null
    const name='revision'+path.extname(target?.name??src.name)
    const {revision,revisionDir}=nextRevision(workspace),revisionId=path.basename(revisionDir)
    try{
      atomicWrite(path.join(revisionDir,'pending'),'1')
      const file=workspaceFile(workspace,revisionDir,name)
      let meta
      if(candidate){
        if(src.sha256!==candidate.before||!src.board.proof?.verified||!src.board.proof.project)
          throw Error('原修订已变化或未经核验')
        atomicWrite(file,candidate.text)
        meta={source:'candidate',summary:'采用备选布局 '+candidate.id,candidateId:candidate.id,sha256:candidate.sha}
      }else if(target){
        const copy=readRevision(workspace,target)
        atomicWrite(file,copy.text)
        meta={source:'rollback',summary:'回滚至 '+target.id,rolledBackTo:target.id,sha256:copy.sha256}
      }else{
        const action={ref,dxMm,dyMm,rotateDeg}
        const patch=await (body.copper?applyCopper:applyComponentMove)(src.file,body.copper||action,{follow:body.follow===true,workspaceDir:revisionDir,name,expectedHash:src.sha256})
        meta={source:'manual',summary:body.copper?'布线调整 · '+patch.changed+' 段':'手动调整 '+ref+'，位移 ('+dxMm+', '+dyMm+') mm，旋转 '+rotateDeg+'°',...action,sha256:patch.after}
      }
      const updated=readRevision(workspace,{file,sha256:meta.sha256})
      const change=target?{rolledBackTo:target.id}:{diff:diffBoards(src.board,updated.board)}
      const artifact={file,sha256:meta.sha256,before:src.sha256}
      const fromRevision=src.board.revision
      const parent=target?{revision:target.revision,proof:evidence(workspace,target.revision,target.sha256)}:src.board
      const check=await checkEdit({root:workspace,file,dir:revisionDir,project:parent.proof?.project,withEdaLock:tasks.withEdaLock,signal:AbortSignal.timeout(120000)})
      if(sha256(fs.readFileSync(src.file))!==src.sha256)throw Error('源文件已变化')
      const proof=snapshot(workspace,revisionDir,file,{parent,check,preflight:candidate?.preflight})
      if(candidate&&!proof.verified)throw Error('候选重新核验未通过，保留原修订')
      if(!proof.verified)meta.summary='未验证草稿 · '+meta.summary
      atomicWrite(workspaceFile(workspace,revisionDir,'revision.json'),JSON.stringify(redact({...meta,fromRevision,timestamp:new Date().toISOString()}),null,2))
      appendConversation(workspace,{role:'assistant',content:meta.summary,revision,taskId:revisionId})
      const {board}=register(updated,prior,revision)
      rememberRevision(board,prior)
      return {board,revision,revisionId,artifact,...change}
    }catch(e){safeCleanup(revisionDir);throw e}
  }
  async function open(body){
    if(body.projectId){
      const prior=project(body.projectId)
      const source=latest(prior)
      if(!source&&body.vehicleSnapshot){
        const snap=vehicleSnapshot(body.projectId)
        if(snap.sha256!==body.vehicleSnapshot)throw Error('板卡版本已变化，请先重新关联')
        const file=fs.readdirSync(workspaceFile(prior.workspace,'board')).find(n=>/^source\.(kicad_pcb|epcb2|pcbdoc)$/i.test(n))
        const raw=readRevision(prior.workspace,{file:workspaceFile(prior.workspace,'board',file),sha256:snap.sha256})
        Object.assign(raw.board,{id:prior.id,projectId:prior.id,workspaceDir:prior.workspace})
        boards.set(prior.id,raw)
        return raw.board
      }
      if(!source)throw Error('工程尚无板图')
      if(body.vehicleSnapshot&&source.sha256!==body.vehicleSnapshot)throw Error('板卡版本已变化，请先重新关联')
      rememberRevision(source.board,prior)
      return source.board
    }
    if(body.fixture==='large-150'){
      const board={...createSyntheticLargeBoard(),id:'large-150'}
      boards.set(board.id,{board})
      return board
    }
    const existing=!body.path&&!body.base64&&!body.text&&store.recent().find(r=>r.id===body.id)
    if(body.id==='large-150')return open({fixture:body.id})
    const buffer=body.base64?Buffer.from(body.base64,'base64'):body.text?Buffer.from(body.text):null
    let file=buffer?safeName(body.name||'',160):body.path||existing?.path
    if(!file)throw Error('请选择本地工程')
    const source=await loadSource(file,{buffer,dataDir,converter,withEdaLock:tasks.withEdaLock})
    const id=existing?.id||sha256(buffer?file+sha256(buffer):path.resolve(file)).slice(0,24)
    const board=source.board
    board.id=id
    const prior=store.recent().find(r=>r.id===id)
    let workspaceDir=prior?.workspaceDir
    if(!workspaceDir||!fs.existsSync(workspaceDir)){
      workspaceDir=createWorkspace(config.root(),redact(board.name),randomUUID())
    }else{
      config.resolveFolder(workspaceDir)
      for(const sub of ['board','uploads','agent'])config.resolveFolder(path.join(workspaceDir,sub))
    }
    atomicWrite(path.join(workspaceDir,'board','source'+path.extname(source.name)),source.text)
    if(buffer){
      file=path.join(workspaceDir,'uploads',file)
      atomicWrite(file,buffer)
    }
    const record={id,path:path.resolve(file),workspaceDir,...metrics(board)}
    atomicWrite(path.join(workspaceDir,'agent','project.circuilab.json'),JSON.stringify(redact(record),null,2))
    Object.assign(board,{projectId:id,workspaceDir})
    boards.set(id,source)
    store.remember(record)
    return board
  }
  let cliFocus
  function publicFrame(id,event,n){
    if(!event?.svg)return event
    return {type:'frame',caption:event.caption,focus:event.focus,serial:event.serial,sequence:event.sequence,activitySeq:event.activitySeq,
      svg:'/api/drawing/'+id+'?v='+event.serial+(n||event.activitySeq?'&seq='+(n||event.activitySeq):'')}
  }
  // Board identity is resolved from the isolated workspace on every binding and
  // every run. Never accept a board, filename or gate result from the browser.
  const vehicleSnapshot=(id,includeFiles=false)=>{
    if(typeof id!=='string'||!id||id==='large-150')throw Error('请先打开真实 PCB 文件')
    const prior=project(id), {workspace}=prior
    if(tasks.isBusy(workspace))throw Error('板级任务运行中，请稍后再核对')
    const current=latest(prior)
    let src=current
    if(!src){
      const dir=workspaceFile(workspace,'board')
      const matches=fs.readdirSync(dir).filter(n=>/^source\.(kicad_pcb|epcb2|pcbdoc)$/i.test(n))
      if(matches.length!==1)throw Error('无法唯一识别板文件，请重新打开')
      const file=workspaceFile(workspace,'board',matches[0])
      src=readRevision(workspace,{file})
      if(boards.get(id)?.text===src.text)src.board=boards.get(id).board
    }
    const receipt=workspaceFile(workspace,'agent','vehicle-check.json')
    const stamp=fs.existsSync(receipt)?JSON.parse(fs.readFileSync(receipt,'utf8')):null
    const native=stamp?.pcbHash===src.sha256?stamp:null
    const files={}
    if(native){
      const sheet=fs.readFileSync(workspaceFile(workspace,'board','P1.esch2'))
      if(sha256(sheet)!==native.schHash||native.ok!==true||native.erc!==0||native.nativeErc!==0||
         native.drc!==0||native.opens!==0||native.ratlines!==0||native.readback!==true)
        throw Error('原理图、PCB 或载板检查结果发生变化。')
      if(includeFiles){files['pcb/PCB1.epcb2']=Buffer.from(src.text);files['sch/Schematic1/P1.esch2']=sheet}
    }
    return {projectId:id,revision:src.board.revision??0,sha256:src.sha256,board:src.board,native,files}
  }
  async function makeCarrier(signal,emit){
    const {buildCarrier}=await import('../core/eda/vehicle-carrier.js')
    const staging=workspaceFile(config.root(),'carrier-'+randomUUID())
    const result=await buildCarrier({workspace:staging,signal,withEdaLock:tasks.withEdaLock,
      emit(type,event){if(type==='step')emit({type:'stage',title:event.steps?.at(-1)?.label||'载板检查中'})}})
    if(!result.carrier?.ok)throw Error('载板接口或原生检查未通过，未切换版本')
    signal.throwIfAborted()
    const bytes=fs.readFileSync(workspaceFile(staging,'board','pcb','PCB1.epcb2'))
    const schematic=fs.readFileSync(workspaceFile(staging,'board','sch','Schematic1','P1.esch2'))
    if(sha256(schematic)!==result.carrier.schHash||sha256(bytes)!==result.carrier.pcbHash)throw Error('载板文件校验不符')
    const board=await open({name:'Optical-'+randomUUID()+'.epcb2',base64:bytes.toString('base64')})
    atomicWrite(workspaceFile(board.workspaceDir,'board','P1.esch2'),schematic)
    const snapshot=vehicleSnapshot(board.projectId)
    if(snapshot.sha256!==result.carrier.pcbHash)throw Error('独立副本与原生结果不一致')
    atomicWrite(workspaceFile(board.workspaceDir,'agent','vehicle-check.json'),JSON.stringify(result.carrier))
    return vehicleSnapshot(board.projectId)
  }
  let robot
  const server=http.createServer(async(req,res)=>{
    const send=(data,code=200)=>{res.writeHead(code,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'});res.end(JSON.stringify(data))}
    let body={},sensitive=[]
    try{
      const host='127.0.0.1:'+server.address().port
      if(req.headers.host!==host||req.headers.origin&&req.headers.origin!=='http://'+host)return send({error:'请求来源无效'},403)
      const {pathname:url,searchParams}=new URL(req.url,'http://'+host)
      // Check the original target too, before URL dot-segment normalization can
      // turn a vendor traversal into a request for a different route.
      if(url.startsWith('/robot/')){
        if(req.url.split('?')[0]!==url||url.includes('%'))return send({error:'路径无效'},404)
        robot??=import('../engines/xunguang/server.js').then(({start})=>start({
          dir:path.join(dataDir,'vehicles'),embeddedHost:()=>host,resolveBoard:vehicleSnapshot,makeCarrier}))
        return (await robot).serve(req,res)
      }
      if(req.url.startsWith('/vendor/three/')||url.startsWith('/vendor/three/')){
        const name=url.slice('/vendor/three/'.length)
        if(req.method!=='GET'||req.url.split('?')[0]!==url||!['three.module.js','three.core.js'].includes(name))
          return send({error:'资源不存在'},404)
        const file=workspaceFile(three,path.resolve(three,name))
        if(path.extname(file)!=='.js'||!fs.statSync(file,{throwIfNoEntry:false})?.isFile())return send({error:'资源不存在'},404)
        res.writeHead(200,{'Content-Type':'text/javascript; charset=utf-8','Content-Security-Policy':csp,'X-Content-Type-Options':'nosniff'})
        return fs.createReadStream(file).pipe(res)
      }
      if(!url.startsWith('/api/')){
        const file=path.resolve(web,url==='/'?'index.html':url.slice(1))
        const mime={'.js':'text/javascript','.html':'text/html','.css':'text/css','.svg':'image/svg+xml'}[path.extname(file)]
        if(!mime||!file.startsWith(web+path.sep)||!fs.existsSync(file))return send({error:'资源不存在'},404)
        res.writeHead(200,{'Content-Type':mime+'; charset=utf-8','Content-Security-Policy':csp})
        return fs.createReadStream(file).pipe(res)
      }
      if(req.method==='POST'||req.method==='PUT'){
        if(!req.headers['content-type']?.startsWith('application/json'))return send({error:'需要 JSON 请求'},415)
        const chunks=[]
        let size=0
        const limitMiB=url==='/api/assistant/plans'?215:url.startsWith('/api/assistant/')?.1:url==='/api/pcb/run-task'||url.startsWith('/api/mentor/') ? .02 : url==='/api/tasks'?215:url.endsWith('/enclosure-fit')?28:90
        for await(const part of req){if((size+=part.length)>limitMiB*1024*1024)throw Error('请求过大');chunks.push(part)}
        body=JSON.parse(Buffer.concat(chunks).toString()||'{}')
      }
      const lesson=url.match(/^\/api\/mentor\/(inspect|preview|apply|cancel|verify|undo|report)$/)
      if(req.method==='POST'&&lesson){
        const cancel=new AbortController()
        res.once('close',()=>cancel.abort())
          // Explicit copper rebuild opens two sequential, isolated editor sessions.
          const timeout=lesson[1]==='verify'&&body?.repour===true?300000:150000
          return send(await mentor(lesson[1],body,AbortSignal.any([cancel.signal,AbortSignal.timeout(timeout)])))
      }
      if(req.method==='POST'&&url==='/api/assistant/plans')return await plans.prepare(body,res,send)
      if(req.method==='POST'&&url==='/api/assistant/position'){
        try{return send(plans.position(body))}catch(e){if(e.status===409)return send({error:e.message},409);throw e}
      }
      if(req.method==='POST'&&url==='/api/assistant/restore-plan'){
        try{return send(plans.restore(body))}catch(e){if(e.status===409)return send({error:e.message},409);throw e}
      }
      if(conversations.handle(req.method,url,searchParams,body,send))return
      if(req.method==='POST'&&url==='/api/assistant/chat')return await chat(body,res,send)
      if(req.method==='POST'&&url==='/api/pcb/run-task'){
        if(!isHarnessAuthorized(req.headers.authorization,pcbHarness.token)||!pcbHarness.projectId)
          return send(errorResult('HARNESS_UNAUTHORIZED','input','Harness 本地授权无效'),403)
        if(!body||Object.keys(body).some(key=>key!=='operation')||!['inspect','verify'].includes(body.operation))
          return send(errorResult('INVALID_PCB_TASK','input','仅接受 inspect 或 verify'),400)
        try{
          const prior=project(pcbHarness.projectId)
          const result=await runPcbTask({operation:body.operation,source:latest(prior),workspace:prior.workspace,
            signal:AbortSignal.timeout(120000),withEdaLock:tasks.withEdaLock,verifyNative})
          return send(result)
        }catch{
          return send(errorResult('PCB_TASK_FAILED','environment','检查绑定的工程和本机 EDA 状态'),400)
        }
      }
      const skill=url.match(/^\/api\/skills\/([^/]+)$/)
      if(req.method==='GET'&&skill)return send(skills.get(decodeURIComponent(skill[1])))
      if(req.method==='DELETE'&&skill)return send(skills.remove(decodeURIComponent(skill[1])))
      const preset=url.match(/^\/api\/mcp\/presets\/([\w-]+)\/install$/)
      if(req.method==='POST'&&preset)return send(await mcpRegistry.installPreset(preset[1]))
      const mcp=url.match(/^\/api\/mcp\/servers\/([\w-]+)(\/test)?$/)
      if(mcp){
        if(req.method==='DELETE'&&!mcp[2])return send(mcpRegistry.remove(mcp[1]))
        if(req.method==='POST'&&mcp[2]){
          const controller=new AbortController()
          res.once('close',()=>controller.abort())
          return send(await mcpRegistry.test(mcp[1],{signal:controller.signal}))
        }
      }
      const revReport=url.match(/^\/api\/projects\/([\w-]+)\/revisions\/(rev-\d+)\/report$/)
      if(req.method==='GET'&&revReport){
        const prior=project(revReport[1]),{workspace}=prior
        const revNum=Number(revReport[2].slice(4))
        const dir=revNum===0?workspaceFile(workspace,'board'):revisionPath(workspace,revNum)
        const candidates=revNum===0?['source.epcb2','source.kicad_pcb','source.pcbdoc','pcb/PCB1.epcb2','module.kicad_pcb','PCB1.PcbDoc']:['revision.epcb2','revision.kicad_pcb','revision.pcbdoc','board/pcb/PCB1.epcb2','board/module.kicad_pcb','board/PCB1.PcbDoc']
        const file=candidates.map(c=>workspaceFile(workspace,dir,c)).find(f=>fs.existsSync(f))
        if(!file)return send({error:'未找到指定修订'},404)
        const actualSha=sha256(fs.readFileSync(file))
        const proofFile=workspaceFile(workspace,revisionPath(workspace,revNum),'proof.json')
        const rawProof=fs.existsSync(proofFile)?JSON.parse(fs.readFileSync(proofFile,'utf8')):null
        return send({revisionId:revReport[2],revision:revNum,actualSha256:actualSha,...verifyProofBinding(rawProof,actualSha)})
      }
      const localEdit=url.match(/^\/api\/projects\/([\w-]+)\/local-edit\/(preview|confirm)$/)
      if(req.method==='POST'&&localEdit){
        const prior=project(localEdit[1]),{workspace}=prior
        if(revising.has(workspace))return send({error:'正在保存修订'},409)
        revising.add(workspace)
        try{
          let src
          try{src=editable(prior)}
          catch(err){
            if(localEdit[2]==='confirm'&&/SHA-256|修订与检查凭证不匹配/.test(err.message))
              return send({error:'源文件已变化，请重新预览差异',code:'SOURCE_CHANGED_REPREVIEW_REQUIRED'},409)
            throw err
          }
          if(localEdit[2]==='preview'){
            const preview=await previewLocalEdit({
              projectId:prior.id,workspace,revision:src.board.revision,source:src,
              plan:body.plan,scope:body.scope||{},externalRefs:body.externalRefs||null,withEdaLock:tasks.withEdaLock,
              rules:body.rules||null,expectedImprovement:body.expectedImprovement||null,
              signal:AbortSignal.timeout(120000)
            })
            return send(preview)
          }
          const {revision,revisionDir}=nextRevision(workspace)
          atomicWrite(path.join(revisionDir,'pending'),'1')
          try{
            const out=await confirmLocalEdit({
              projectId:prior.id,workspace,source:src,approvalToken:body.approvalToken,
              revision,revisionDir,rulesAfter:body.rulesAfter||null,
              withEdaLock:tasks.withEdaLock,verifyNative,signal:AbortSignal.timeout(120000)
            })
            if(out.accepted){
              fs.rmSync(path.join(revisionDir,'pending'),{force:true})
              const updated=readRevision(workspace,{file:out.artifact.file,sha256:out.candidateSha256})
              register(updated,prior,revision)
              appendConversation(workspace,{role:'assistant',content:'局部改板已通过门禁并生成 '+out.revisionId,revision,taskId:out.revisionId})
              return send({...out,board:updated.board})
            }
            fs.rmSync(path.join(revisionDir,'pending'),{force:true})
            return send(out,out.code==='SOURCE_CHANGED_REPREVIEW_REQUIRED'?409:422)
          }catch(err){
            safeCleanup(revisionDir)
            throw err
          }
        }catch(err){
          if(err instanceof LocalEditError)return send({error:err.message,code:err.code,...(err.expectedHash?{expectedHash:err.expectedHash,actualHash:err.actualHash}:{})},err.status||400)
          throw err
        }finally{revising.delete(workspace)}
      }
      const delivery=url.match(/^\/api\/projects\/([\w-]+)\/(revisions|diff|rollback|dfm|export|exports|enclosure-fit)$/)
      if(delivery){
        const prior=project(delivery[1]),{workspace}=prior
        switch(req.method+' '+delivery[2]){
          case 'GET revisions':return send(listProjectRevisions(workspace))
          case 'GET diff':{
            const list=listProjectRevisions(workspace)
            const read=(param,index)=>{
              const id=searchParams.get(param)
              const entry=id===null?list.at(index):list.find(r=>r.id===id)
              if(!entry)throw Error('请指定两个有效的修订')
              return readRevision(workspace,entry).board
            }
            return send(diffBoards(read('from',-2),read('to',-1)))
          }
          case 'POST rollback':return send(await revise(prior,body,true))
          case 'POST dfm':{
            const {board,file,sha256:fileSha256}=editable(prior)
            const dfm=runDfmCheck(board,{bom:readBom(workspace)})
            if(sha256(fs.readFileSync(file))!==fileSha256)throw Error('制造检查期间板图 SHA-256 已变化')
            const verification=recordManufacturingCheck(workspace,board.revision,fileSha256,dfm)
            return send({...dfm,revision:board.revision,verification,...(board.deliveryReview.managed?{review:board.deliveryReview}:{})})
          }
          case 'POST enclosure-fit':return send(enclosureFit(workspace,boardFor3D(prior),body,readBom(workspace)))
          case 'GET exports':return send(listExportPacks(workspace))
          case 'POST export':{
            const {includeNativeGerber=true,includeStep3D=false}=body
            if(typeof includeNativeGerber!=='boolean'||typeof includeStep3D!=='boolean')throw Error('原生导出参数无效')
            const controller=new AbortController(),{signal}=controller
            res.once('close',()=>controller.abort())
            return send(await tasks.withEdaLock(async()=>{
              const {board,text,name,file,sha256:fileSha256}=editable(prior)
              const review=board.deliveryReview
              if(body.revision!=null&&body.revision!==board.revision||body.pcbHash!=null&&body.pcbHash!==fileSha256)
                throw Error('板图已更新，请重新运行 DFM')
              checkDelivery(review,{includeNativeGerber,includeStep3D})
              if((!board.proof?.verified||board.proof.hash!==fileSha256)&&(includeNativeGerber||includeStep3D)&&name.endsWith('.epcb2'))throw Error('未验证草稿不可导出原生制造文件')
              const projectDir=board.proof?.project?workspaceFile(workspace,board.proof.project):path.basename(path.dirname(file))==='pcb'?path.dirname(path.dirname(file)):undefined
              const pack=await exportManufacturingPack({workspace,board,text,name,projectDir,bom:readBom(workspace),includeNativeGerber,includeStep3D,signal,dataDir,
                assertCurrent:()=>{
                  const now=editable(prior)
                  if(now.sha256!==fileSha256||now.board.revision!==board.revision)throw Error('导出期间板图已变化')
                }})
              if(sha256(fs.readFileSync(file))!==fileSha256)throw Error('导出期间板图 SHA-256 已变化')
              const {nativeGerber,step3D,packId,dfm}=pack
              const verification=recordManufacturingCheck(workspace,board.revision,fileSha256,{...dfm,nativeGerber,step3D,packId})
              return {...pack,revision:board.revision,verification}
            },signal))
          }
        }
      }
      const resource=url.match(/^\/api\/projects\/([\w-]+)\/(conversation|schematic)$/)
      if(req.method==='GET'&&resource){
        const {workspace}=project(resource[1])
        if(resource[2]==='conversation')return send(conversation(workspace))
        const file=workspaceFile(workspace,materials(workspace),'agent','schematic-preview.svg')
        if(!fs.existsSync(file))return send({error:'暂无原理图'},404)
        res.writeHead(200,{'Content-Type':'image/svg+xml; charset=utf-8','Cache-Control':'no-store',
          'Content-Security-Policy':"sandbox; default-src 'none'; style-src 'unsafe-inline'",'X-Content-Type-Options':'nosniff'})
        return fs.createReadStream(file).pipe(res)
      }
      switch(req.method+' '+url){
        case 'GET /api/health':return send({ok:true,version:'1.0.0-rc.2'})
        case 'GET /api/lessons':return send(listLessons(dataDir))
        case 'POST /api/lessons/revoke':return revokeLesson(dataDir,body)?send({ok:true}):send({error:'该记录已更新或停用'},409)
        case 'GET /api/skills':return send(skills.list())
        case 'POST /api/skills':return send(skills.create(body))
        case 'POST /api/skills/toggle':return send(skills.toggle(body.id,body.enabled))
        case 'GET /api/mcp/servers':return send(mcpRegistry.list())
        case 'GET /api/mcp/presets':return send(mcpRegistry.listPresets())
        case 'POST /api/mcp/servers':return send(mcpRegistry.upsert(body))
        case 'GET /api/workspace/config':return send(temporaryOrigin?{...config.get(),temporaryOrigin}:config.get())
        case 'POST /api/workspace/config':return send(config.update(body.projectsRoot))
        case 'POST /api/workspace/open-folder':return send(await openFolder(config.resolveFolder(body.path),headless))
        case 'GET /api/providers':return send(providers())
        case 'GET /api/providers/store':return send(publicProfiles({...providerStore.load(),persisted:true}))
        case 'PUT /api/providers/store':{
          const saved=providerStore.load()
          if(Array.isArray(body.profiles))body.profiles=body.profiles.map(p=>p?.hasKey?restoreProfile({...p,profileId:p.id},saved):p)
          return send(publicProfiles(providerStore.save(body)))
        }
        case 'GET /api/eda/status':return send({...edaStatus(),kicad:kicadStatus()})
        case 'GET /api/catalog/search':{
          const q=searchParams.get('q')?.trim()
          if(!edaStatus().available&&lookup===lookupCatalog)return send({available:false,items:[],message:'未检测到嘉立创专业版 CLI'})
          if(!q)return send({available:true,items:[]})
          try{
            const items=await lookup([q],{withEdaLock:tasks.withEdaLock,dataDir:path.join(dataDir,'catalog'),signal:AbortSignal.timeout(120000)})
            return send({available:true,items})
          }catch(e){return send({available:false,items:[],message:redact(errorMessage(e))})}
        }
        case 'POST /api/llm/models':return send(await listModels(restoreProfile(body,providerStore.load())))
        case 'POST /api/llm/test':{
          const workspace=path.join(dataDir,'checks',randomUUID())
          fs.mkdirSync(workspace,{recursive:true})
          try{return send(await testConnection(restoreProfile(body,providerStore.load()),{workspace,signal:AbortSignal.timeout(45000)}))}finally{safeCleanup(workspace)}
        }
        case 'GET /api/boards/recent':return send(store.recent())
        case 'POST /api/boards/open':return send(await open(body))
        case 'POST /api/boards/scene3d':{
          const {boardId,projectId}=body
          if((boardId||projectId)==='large-150'&&(!projectId||projectId==='large-150'))
            return send(buildBoard3DScene(boards.get('large-150')?.board??await open({fixture:'large-150'})))
          const known=boards.get(boardId)?.board
          const prior=project(projectId||known?.projectId||boardId)
          if(boardId&&boardId!==prior.id&&known?.projectId!==prior.id)throw Error('板图与工程不匹配')
          return send(buildBoard3DScene(boardFor3D(prior),readBom(prior.workspace)))
        }
        case 'POST /api/boards/edit-component':{
          if([body.projectId,body.boardId].includes('large-150'))throw Error('压力测试板仅用于检查，不能编辑器件')
          const known=boards.get(body.boardId)?.board
          const prior=project(body.projectId||known?.projectId||body.boardId)
          if(body.boardId&&body.boardId!==prior.id&&known?.projectId!==prior.id)throw Error('板图与工程不匹配')
          return send(await revise(prior,body))
        }
        case 'POST /api/boards/inspect':{
          const src=boards.get(body.boardId)
          if(!src)throw Error('请先打开工程')
          return send(await inspect(src.board,body.scope))
        }
        case 'GET /api/cli/focus':return send(cliFocus&&Date.now()-cliFocus.time<30000?cliFocus:{})
        case 'GET /api/tasks':return send(tasks.list())
        case 'POST /api/assistant/execute':
        case 'POST /api/tasks':{
          let staged
          if(url==='/api/assistant/execute'){
            try{staged=plans.claim(body)}catch(e){if(e.status===409)return send({error:e.message},409);throw e}
          }
          if(staged?.existing)return send(staged.existing)
          if(staged)body=staged.body
          let planningDraft,planningParent
          if(body.resumePlanning){
            planningParent=body.resumePlanning
            const job=tasks.get(planningParent)
            if(!job||job.mode!=='design'||job.status!=='failed'||!job.planningSeal||job.layoutSeal||job.routingSeal||job.note)
              return send({error:'接线断点不可用'},409)
            const {workspace}=project(job.projectId,job.workspaceDir)
            try{
              planningDraft=readPlanning(revisionPath(workspace,job.revision),[job.id,job.projectId,job.revision],job.planningSeal)
            }catch{return send({error:'接线断点校验失败，请取回需求重新提交'},409)}
            body={...planningDraft.options,reasoningEffort:planningDraft.options.reasoningEffort??'auto',mode:'design',target:'jlc',profileId:body.profileId,
              layers:planningDraft.options.lockedLayers?planningDraft.options.layers:undefined}
          }
          const continuing=body.continueInWorkspace===true
          const prior=continuing?project(body.projectId,body.workspaceDir):null
          if(prior&&revising.has(prior.workspace))throw Error('正在保存修订')
        body.mode??='read'
          if(!['edit','read','design'].includes(body.mode))throw Error('任务模式无效')
          if(body.requireApproval!==undefined&&typeof body.requireApproval!=='boolean')throw Error('执行策略无效')
          if(typeof body.prompt!=='string'||!body.prompt.trim())throw Error('请输入工程任务')
        if(body.autoIntent&&body.mode==='edit'&&(intent(body.prompt,{hasBoard:true})!=='edit'||!body.scope||!Object.keys(body.scope).length||!body.requireApproval))throw Error('局部改板需要明确目标和方案确认')
        const request=body.mode==='design'?requirements(body.prompt):{}
        if(request.localOnly){
          body.target=localDesignTarget(request,body.componentPlan,body.target)
          body.peerReview=false
        }
          if(body.mode==='design'&&body.peerReview===true)body.requireApproval=true
          // Pin credentials and their redaction set until an explicit approval override.
          let saved=providerStore.load()
          const taskProviderStore={load:()=>saved}
          sensitive=collectSensitiveKeys(body,saved)
          if(!planningDraft?.input?.parts?.length||body.profileId||body.peerReview||saved.profiles.some(p=>p.active))
            body=taskOptions(request.localOnly?body:restoreProfile(body,saved),saved,request)
          const files=staged?staged.files:await attachments(body.attachments,sensitive)
          const src=prior?latest(prior):boards.get(body.boardId)
          if(prior)body.boardId=src?.board.id
          if(!src&&(body.boardId||!prior&&body.mode==='read'&&!body.attachments?.length))throw Error('请先打开工程')
          if(body.mode==='edit'&&!src?.text)throw Error('压力测试板仅用于检查')
          delete body.attachments
          const match=skills.match({design:body.mode==='design',prompt:body.prompt,board:src?.board,explicitIds:body.skillIds??body.explicitIds})
          if(planningParent&&!tasks.claimResume(planningParent))return send({error:'接线断点已在使用'},409)
          let started
          try{
            staged?.claim()
            started=tasks.start({id:staged?.taskId,planVersion:staged?.planVersion,planDigest:staged?.planDigest,continueInWorkspace:continuing,workspaceDir:prior?.workspace,projectId:prior?.id,
            canSteer:body.mode==='design'&&!!body.provider&&!body.componentPlan,
            amend:body.mode==='design'&&!continuing&&!body.componentPlan&&body.provider?async(ctx,note)=>{
              const moved=movePort(ctx.prepared,note)
              if(moved){
                if(ctx.layoutSeal){
                  const transfer=readLayoutCheckpoint({workspace:ctx.workspace,revisionDir:ctx.revisionDir,sealHash:ctx.layoutSeal,
                    identity:{taskId:ctx.id,projectId:ctx.projectId,revision:ctx.revision}})
                  transfer.prepared=moved
                  ctx.keepTransfer(transfer)
                }
                return moved
              }
              const prompt=[body.prompt,ctx.note,note].filter(Boolean).join('\n补充要求 ')
              if(prompt.length>4000)throw Error('需求过长，请合并后重试')
              const updated=skills.match({design:true,prompt,explicitIds:body.skillIds??body.explicitIds})
              const isolated=fs.mkdtempSync(path.join(ctx.workspace,'amend-'))
              try{
                const candidate=await prepareEngineering({...ctx,note,revisionDir:isolated,recordPlanningCheckpoint:undefined},
                  {...body,prompt},lookup,{...updated,providerStore:taskProviderStore})
                if(candidate.backend==='JLCEDA'&&(!body.layoutPolicy||body.layoutPolicy==='balanced'))
                  candidate.plan.layoutPolicy='compare'
                if(candidate.backend!==ctx.prepared.backend)throw Error('切换工程格式需要新建任务')
                for(const part of ctx.prepared.design?.parts||[])if(part.userPlacement)
                  attachPlacement(candidate.design?.parts.find(p=>p.ref===part.ref),part.userPlacement,candidate.design)
                return candidate
              }finally{safeCleanup(isolated)}
            }:undefined,
            prepare:body.mode==='design'?ctx=>staged?structuredClone(staged.prepared):prepareEngineering(ctx,body,lookup,{...match,planningDraft,providerStore:taskProviderStore}):undefined,matchedSkills:match.matchedSkills,
            title:body.prompt.slice(0,100),request:body.prompt,reasoningEffort:body.reasoningEffort,boardId:body.boardId,mode:body.mode,scope:body.scope,
            requireApproval:body.requireApproval,source:src,metrics:src&&metrics(src.board),attachments:files},
            async ctx=>{
              const result=await runEngineeringTask(ctx,src,body,{...match,mcpRegistry,providerStore:taskProviderStore,verifyNative,layoutTransfer:ctx.reusedTransfer})
              if(result.artifact)result.projectId=ctx.projectId
              return result
            },sensitive)
          }finally{
            if(planningParent)tasks.finishResume(planningParent,started?.id)
          }
          const {id,done}=started
          staged?.finish(tasks.get(id))
          if(!request.localOnly&&!body.componentPlan){
            const modelFields=['profileId','provider','baseUrl','apiKey','model','roleRouting','roleConfigs','label']
            taskModelUpdaters.set(id,override=>{
              const previousStore=saved
              const previous=Object.fromEntries([...modelFields,'reasoningEffort'].map(key=>[key,body[key]]))
              let next={}
              if(override!==null){
                if(!override||typeof override!=='object'||Array.isArray(override))throw Error('模型配置格式无效')
                const savedLatest=providerStore.load()
                next=taskOptions({...restoreProfile(override,savedLatest),mode:body.mode},savedLatest)
                const newSecrets=collectSensitiveKeys(override,savedLatest)
                sensitive.push(...newSecrets.filter(key=>!sensitive.includes(key)))
                sensitive.sort((a,b)=>b.length-a.length)
                saved=savedLatest
                body.reasoningEffort=next.reasoningEffort
              }
              for(const key of modelFields)body[key]=next[key]
              return ()=>{Object.assign(body,previous);saved=previousStore}
            })
            // Completion also covers failed planning and cancellation before the worker is entered.
            const cleanup=()=>taskModelUpdaters.delete(id)
            void done.then(cleanup,cleanup)
          }
          if(body.showOnCanvas===true&&!continuing&&body.mode==='design')cliFocus={id,time:Date.now()}
          return send(tasks.get(id),202)
        }
      }
      if(req.method==='GET'&&url.startsWith('/api/drawing/')){
        const svg=tasks.frame(url.slice('/api/drawing/'.length),searchParams.has('seq')?Number(searchParams.get('seq')):undefined)?.svg
        if(!svg)return send({error:'画面已更新'},404)
        res.writeHead(200,{'Content-Type':'image/svg+xml','Cache-Control':'no-store','Content-Security-Policy':"sandbox; default-src 'none'; style-src 'unsafe-inline'"})
        return res.end(svg)
      }
      const costs=url.match(/^\/api\/tasks\/([\w-]{6,64})\/hand-cost$/)
      if(costs&&req.method==='POST'){
        const job=tasks.get(costs[1]),report=job?.result?.report
        if(job?.status!=='completed'||!job.result.verified||!report?.preflight)return send({error:'缺少已验证修订'},409)
        const prior=project(job.projectId,job.workspaceDir)
        let src
        try{src=editable(prior)}
        catch{return send({error:'无法确认当前工程和快照一致，暂不可核价'},409)}
        if(!src.board.proof?.verified||src.board.revision!==job.revision||src.sha256!==report.pcbHash)return send({error:'修订已变化，请重新预审'},409)
        const dir=revisionPath(prior.workspace,job.revision)
        const read=(...parts)=>fs.readFileSync(workspaceFile(dir,...parts))
        if(sha256(read('board',candidateSheet))!==report.schHash)return send({error:'原理图已变化'},409)
        const stored=JSON.parse(read('agent','drc-report.json'))
        if(stored.pcbHash!==report.pcbHash||stored.schHash!==report.schHash||
          JSON.stringify(stored.preflight)!==JSON.stringify(report.preflight)||JSON.stringify(stored.comparison)!==JSON.stringify(report.comparison))
          return send({error:'任务与工程预审记录不一致'},409)
        const reviews=report.comparison?report.comparison.results.filter(r=>r.passed).map(row=>{
          if(!/^L[123]$/.test(row.id)||row.inputHash!==report.comparison.inputHash)throw Error('候选来源不符')
          const file=(...p)=>read('candidates',row.id,...p)
          const {preflight:r}=JSON.parse(file('agent','drc-report.json'))
          if(!r||sha256(JSON.stringify(r))!==row.reviewHash||r.pcbHash!==row.sha||r.schHash!==report.schHash||
             sha256(file('board',candidateMember))!==r.pcbHash||sha256(file('board',candidateSheet))!==r.schHash)
            throw Error('候选工程或预审记录已变化，请重新核价')
          return {...r,id:row.id}
        }):[{...report.preflight,id:'PCB'}]
        const result=compareOrders(reviews,body,skills.handBudget())
        return send({...result,reviews:reviews.map(({id,size,access,work,routes})=>({id,size,access,missing:work.missing,routes:routes.map(({net,role,minMm,viaCount,narrowTotalMm})=>({net,role,minMm,viaCount,narrowTotalMm}))}))})
      }
      const preview=url.match(/^\/api\/tasks\/([\w-]{6,64})\/candidate\/(L[123])$/)
      if(preview&&['GET','POST'].includes(req.method)){
        const job=tasks.get(preview[1])
        const comparison=job?.result?.report?.comparison
        const row=comparison?.results.find(r=>r.id===preview[2]&&r.passed)
        if(job?.status!=='completed'||!job.result.verified||!row||row.inputHash!==comparison.inputHash)
          return send({error:'没有经过验证的候选'},409)
        const {workspace}=project(job.projectId,job.workspaceDir)
        const dir=revisionPath(workspace,job.revision)
        const text=fs.readFileSync(workspaceFile(dir,'candidates',row.id,'board',candidateMember),'utf8')
        const evidence=JSON.parse(fs.readFileSync(workspaceFile(dir,'candidates',row.id,'agent','drc-report.json'),'utf8'))
        if(sha256(text)!==row.sha||evidence.pcbHash!==row.sha||evidence.candidate?.key!==row.key||
          evidence.schHash!==job.result.report.schHash||evidence.candidate.id!==row.id||evidence.candidate.inputHash!==row.inputHash)
          return send({error:'候选文件或报告与本次修订不符'},409)
        if(req.method==='POST'){
          const sch=sha256(fs.readFileSync(workspaceFile(dir,'candidates',row.id,'board',candidateSheet)))
          const candidate=requireCandidate(job,row,evidence,body,sha256(text),sch)
          if(job.guided||sch!==sha256(fs.readFileSync(workspaceFile(dir,'board',candidateSheet))))
            return send({error:'原理图已变化或存在手动接管的走线'},409)
          return send(await revise(project(job.projectId,workspace),{revision:candidate.revision},false,{...candidate,text}))
        }
        const bom=JSON.parse(fs.readFileSync(workspaceFile(dir,'agent','bom.json'),'utf8'))
        return send({id:row.id,sha:row.sha,scene:buildBoard3DScene(parseBoardText(text,candidateMember),bom)})
      }
      const match=url.match(/^\/api\/tasks\/([\w-]{6,64})(?:\/(stream|cancel|approve|wiring-review|pause|frame|activity|resume-layout|resume-routing|routing-editor))?$/)
      if(match&&tasks.get(match[1])){
        const [,id,op]=match
        if(!op)return send(tasks.get(id))
        if(req.method==='POST'&&op==='resume-layout'){
          const job=tasks.get(id)
          if(body.layoutPolicy!=null&&!['balanced','quality','compact','compare','manual'].includes(body.layoutPolicy))
            return send({error:'布局策略无效'},400)
          const fallback=error=>send({error,code:'LAYOUT_CHECKPOINT_UNAVAILABLE',task:tasks.get(id)},409)
          if(job.guided&&job.routingSeal)return fallback('本修订包含已确认走线，请从布线断点恢复')
          if(job.mode!=='design'||job.status!=='failed'||!job.layoutSeal||!job.retryPrompt)
            return fallback('没有可用的转板检查点，请取回原需求重新提交。')
          if(!tasks.claimResume(id))return send({error:'该检查点正在恢复或已恢复，请勿重复点击。',code:'CHECKPOINT_ALREADY_CONSUMED'},409)
          let claimedFor=null
          try{
            const {workspace}=project(job.projectId,job.workspaceDir)
            if(revising.has(workspace)||tasks.isBusy(workspace))return send({error:'工程仍在执行'},409)
            let transfer
            try{
              const newest=Math.max(0,...fs.readdirSync(workspaceFile(workspace,'revisions'))
                .filter(name=>/^rev-\d+$/.test(name)).map(name=>Number(name.slice(4))))
              if(newest!==job.revision)throw Error('已有更新的修订')
              transfer=readLayoutCheckpoint({workspace,revisionDir:revisionPath(workspace,job.revision),sealHash:job.layoutSeal,
                identity:{taskId:id,projectId:job.projectId,revision:job.revision}})
            }catch(error){
              tasks.discardLayoutCheckpoint(id)
              const reason=error.message.includes('SHA-256')?'转板检查点 SHA-256 校验失败':'转板检查点与原修订不匹配'
              return fallback(reason+'，请取回原需求重新提交。')
            }
            if(!edaStatus().available)return send({error:'嘉立创后台不可用，请检查后重试。'},409)
            if(body.layoutPolicy)transfer.prepared.plan.layoutPolicy=body.layoutPolicy
            const resumed=tasks.start({continueInWorkspace:true,workspaceDir:workspace,projectId:job.projectId,
              mode:'design',title:'续跑布局布线 · '+job.title,request:job.retryPrompt,layoutRecovery:true,waitForCanvas:body.live===true,
              prepare:()=>transfer.prepared},async ctx=>{
              const result=await runEngineeringTask(ctx,undefined,{mode:'design'},{layoutTransfer:transfer})
              return {...result,projectId:ctx.projectId}
            })
            claimedFor=resumed.id
            return send(tasks.get(resumed.id),202)
          }finally{tasks.finishResume(id,claimedFor)}
        }
        if(req.method==='POST'&&op==='resume-routing'||['POST','GET'].includes(req.method)&&op==='routing-editor'){
          const job=tasks.get(id)
          if(!job.routingSeal||!['failed','paused'].includes(job.status))
            return send({error:'没有可用的布线断点，请重新运行。',code:'ROUTING_CHECKPOINT_UNAVAILABLE'},409)
          const editing=op==='routing-editor'
          if(job.checkpointConsumedBy||!editing&&!tasks.claimResume(id))
            return send({error:'该布线断点正在恢复或已恢复，请勿重复点击。',code:'CHECKPOINT_ALREADY_CONSUMED'},409)
          let claimedFor=null
          try{
            const {workspace}=project(job.projectId,job.workspaceDir)
            if(revising.has(workspace)||job.status!=='paused'&&tasks.isBusy(workspace))return send({error:'工程仍在执行'},409)
            const revDir=revisionPath(workspace,job.revision)
            const identity={taskId:id,projectId:job.projectId,revision:job.revision}
            let saved,layoutTransfer
            try{
              const newest=Math.max(0,...fs.readdirSync(workspaceFile(workspace,'revisions'))
                .filter(name=>/^rev-\d+$/.test(name)).map(name=>Number(name.slice(4))))
              if(newest!==job.revision)throw Error('已有更新的修订')
              saved=readRoutingCheckpoint({
                workspace,revisionDir:revDir,sealHash:job.routingSeal,identity,
                expectedHashes:body.expectedHashes||null
              })
              if(job.layoutSeal)layoutTransfer=readLayoutCheckpoint({workspace,revisionDir:revDir,identity,sealHash:job.layoutSeal})
            }catch(err){
              return send({error:err.message,code:err.code||'ROUTING_CHECKPOINT_INVALID',details:err.details||{}},409)
            }
            if(editing||Object.hasOwn(body,'guide')){
              if(!layoutTransfer)return send({error:'缺少已校验的原理图转板断点，不能接手'},409)
              try{
                if(req.method==='GET')return send(openEditor(saved.checkpoint,job.routingSeal))
                const guide=editing?body:body.guide
                const {next,preview}=guide?.moves?planPlacement(saved.checkpoint,job.routingSeal,guide,layoutTransfer):await planBranch(saved.checkpoint,job.routingSeal,guide)
                if(editing)return send(preview)
                saved.checkpoint=next
              }catch(e){
                if(!(e instanceof GuideError))throw e
                if(editing)return send(e.issue)
                return send({...e.issue,error:e.message},409)
              }
            }
            if(!layoutTransfer&&tasks.isBusy(workspace))return send({error:'工程仍在执行'},409)
            if(layoutTransfer&&!edaStatus().available)return send({error:'嘉立创后台不可用，请检查后重试。'},409)
            const resumeId='resume-'+randomUUID().slice(0,12)
            const guided=!!saved.checkpoint.branches?.length||!!layoutTransfer?.prepared.design.reviewedPlacement
            if(guided&&!layoutTransfer)return send({error:'缺少转板断点，已保留手绘分支'},409)
            const stopping=tasks.stopPausedForResume(id)
            if(stopping)await stopping
            const resumed=tasks.start({id:resumeId,continueInWorkspace:true,workspaceDir:workspace,projectId:job.projectId,
              mode:job.mode||'design',title:'续跑布线 · '+job.title,request:job.retryPrompt||job.title,layoutRecovery:true,waitForCanvas:body.live===true,
              seedRecovery:guided?target=>stageGuidedHandoff(target,layoutTransfer,saved.checkpoint):undefined,
              prepare:layoutTransfer?()=>layoutTransfer.prepared:undefined},async ctx=>{
              if(layoutTransfer){
                if(guided){
                  const seals=tasks.get(ctx.id)
                  const target={workspace,revisionDir:ctx.revisionDir,identity:{taskId:ctx.id,projectId:ctx.projectId,revision:ctx.revision}}
                  readLayoutCheckpoint({...target,sealHash:seals.layoutSeal})
                  saved=readRoutingCheckpoint({...target,sealHash:seals.routingSeal})
                  ctx.stagedTransfer=true
                }
                ctx.pauseBeforeCopper=body.pauseBeforeCopper===true&&!!body.guide?.moves
                const result=await runEngineeringTask(ctx,undefined,{mode:'design'},{layoutTransfer,routingTransfer:saved.checkpoint})
                return {...result,resumedFrom:id,projectId:ctx.projectId}
              }
              return {verified:false,summary:'仅恢复布线记录，未生成或验证新板（剩余 '+(saved.checkpoint.remainingNets?.length??0)+' 个网络）',
                resumedFrom:id,remainingNets:saved.checkpoint.remainingNets??[],routedNets:saved.checkpoint.routedNets??[],
                projectId:ctx.projectId}
            })
            claimedFor=resumeId
            claimRoutingCheckpoint({workspace,revisionDir:revDir,sealHash:job.routingSeal,taskId:resumeId})
            return send({...tasks.get(resumed.id),resumedFrom:id},202)
          }finally{if(!editing)tasks.finishResume(id,claimedFor)}
        }
        if(req.method==='GET'&&op==='activity'){
          const after=Number(searchParams.get('after')||0)
          if(!Number.isSafeInteger(after)||after<0)throw Error('记录序号无效')
          return send(tasks.activity(id,after))
        }
        if(req.method==='GET'&&op==='frame'){
          const seq=searchParams.has('seq')?Number(searchParams.get('seq')):undefined
          return send(publicFrame(id,tasks.frame(id,seq),seq)||{})
        }
        if(req.method==='POST'&&op==='pause')return tasks.pause(id)?send({ok:true}):send({error:'当前步骤已结束或不支持暂停'},409)
        if(req.method==='POST'&&op==='wiring-review')return tasks.chooseWiring(id,body)?send({ok:true}):send({error:'选择无效或核对内容已更新，请查看当前任务'},409)
        if(req.method==='POST'&&op==='approve'){
          let rollback,approved=false
          try{
            if(Object.hasOwn(body,'modelOverride')&&['awaiting_approval','paused'].includes(tasks.get(id).status))
              rollback=taskModelUpdaters.get(id)?.(body.modelOverride)
            approved=tasks.approve(id,{note:body.note,pinEvidence:body.pinEvidence,changeHash:body.changeHash,decline:body.decline===true})
          }finally{if(!approved)rollback?.()}
          if(!approved)return send({error:'当前任务不在等待确认'},409)
          return send({ok:true})
        }
        if(req.method==='POST'&&op==='cancel'){
          const ok=tasks.cancel(id)
          if(ok)taskModelUpdaters.delete(id)
          return send({ok})
        }
        if(req.method==='GET'&&op==='stream'){
          res.writeHead(200,{'Content-Type':'text/event-stream','Cache-Control':'no-cache','Connection':'keep-alive'})
          const unsubscribe=tasks.subscribe(id,e=>{
            if(e.type==='frame')e=publicFrame(id,e)
            if(e.type==='snapshot'&&tasks.frame(id))e={...e,frame:publicFrame(id,tasks.frame(id))}
            res.write('data: '+JSON.stringify(e)+'\n\n');if(e.type==='end')res.end()},{live:searchParams.has('live')})
          res.on('close',unsubscribe)
          return
        }
      }
      send({error:'未找到请求的资源'},404)
    }catch(e){send({error:redact(errorMessage(e),[...sensitive,body?.apiKey])},400)}
  })
  // Electron's localStorage is scoped to the full origin, including the loopback port.
  const portFile=path.join(dataDir,'desktop-port.txt')
  const reuse=rememberPort&&!port
  const saved=reuse&&fs.existsSync(portFile)?Number(fs.readFileSync(portFile,'utf8')):0
  const preferred=Number.isInteger(saved)&&saved>=1024&&saved<=65535?saved:0
  let temporaryOrigin=false
  server.once('close',()=>{streamPool.close();robot?.then(x=>x.close()).catch(()=>{})})
  const listen=value=>once(server.listen(value,'127.0.0.1'),'listening')
  let bound=false
  for(let attempt=0;attempt<4;attempt++){
    try{await listen(port||preferred);bound=true;break}
    catch(error){
      if(!preferred||error.code!=='EADDRINUSE')throw error
      if(attempt<3)await new Promise(r=>setTimeout(r,150))
    }
  }
  if(!bound){
    temporaryOrigin=true
    await listen(0)
  }
  if(reuse&&!preferred){
    try{atomicWrite(portFile,String(server.address().port))}
    catch(error){server.close();throw error}
  }
  return {server,resolveFolder:config.resolveFolder,url:'http://127.0.0.1:'+server.address().port}
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  const {url}=await startServer({port:Number(process.env.PORT||4317)})
  console.log('CircuiLab 已启动 '+url)
}
