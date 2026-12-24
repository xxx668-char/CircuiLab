import {directIntent,advise,contextForModel} from './core/advisor.js'
import {mission} from './core/mission.js'
import http from 'node:http'
import {quality,proposeBinding,approveBinding,requireCurrent,vehicleReport} from './core/vehicle.js'
import fs from 'node:fs'
import path from 'node:path'
import {randomUUID} from 'node:crypto'
import {Store,version,guard,message,revise} from './core/store.js'
import {interpret,resuming} from './core/plan.js'
import {clean,propose} from './core/models.js'
import {comparison,recall} from './core/compare.js'
import {check,pipeline,root,titles,inspectStored} from './core/pipeline.js'
const assets={
 '/':'web/index.html','/design.js':'cad/design.js',
 '/three.js':'node_modules/three/build/three.module.min.js','/three.core.min.js':'node_modules/three/build/three.core.min.js',
 '/orbit.js':'node_modules/three/examples/jsm/controls/OrbitControls.js',
 '/rounded.js':'node_modules/three/examples/jsm/geometries/RoundedBoxGeometry.js'
}
const types={'.html':'text/html','.js':'text/javascript','.css':'text/css','.svg':'image/svg+xml','.png':'image/png'}
const allowedActions=['chat','update','approve','discard','restore','run','bind','carrier']
export async function start({dir=path.join(root,'data'),port=0,printPDF,embeddedHost,resolveBoard,makeCarrier}={}){
 const store=new Store(dir)
 const logger=embeddedHost?await import('./core/telemetry.js'):null
 const telemetry=logger?.createTelemetry(store,{resolveBoard})
 const normal=embeddedHost?'vehicle':'auto'
 function present(saved){
   if(!embeddedHost||!saved)return saved
   const item={...saved}
   try{requireCurrent(item,resolveBoard)}catch{item.boardStale=true}
   item.plan=mission(item,logger.ruleAdvisory(store,item))
   return item
 }
 let current=null
 const seen=new Set()
 const server=http.createServer(async (req,res)=>{
  const send=(v,code=200,kind='application/json')=>{res.writeHead(code,{'Content-Type':kind+(kind.startsWith('text/')?'; charset=UTF-8':'')});res.end(Buffer.isBuffer(v)||typeof v==='string'?v:JSON.stringify(v))}
  const json=e=>send({error:clean(e.message)},400)
  res.setHeader('Cache-Control','no-store')
  res.setHeader('X-Content-Type-Options','nosniff')
  res.setHeader('Content-Security-Policy',"default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; frame-ancestors 'self'; object-src 'none'; base-uri 'none'")
  const addr=embeddedHost?embeddedHost():'127.0.0.1:'+server.address().port
  if(req.headers.host!==addr||req.headers.origin&&req.headers.origin!=='http://'+addr)return send({},403)
  let id,emit,p,body,ctrl
  try{
   const url=new URL(req.url,'http://'+addr),route=url.pathname,q=url.searchParams
   if(telemetry&&route.startsWith('/api/telemetry/'))return await telemetry.handle(req,res,route,q,send)
   if(req.method==='GET'){
    if(route==='/api/list')return send({list:store.list(),running:current?.id||null,api:!!(process.env.XG_API_KEY&&process.env.XG_API_BASE&&process.env.XG_MODEL)})
    if(route==='/api/project'){
     const saved=inspectStored(store,store.get(q.get('id')))
     return send(present(saved))
    }
    if(route==='/api/guide'){
     const {guide,guideStyle}=await import('./core/guide.js')
     return send({html:guide(present(inspectStored(store,store.get(q.get('id'))))),css:guideStyle})
    }
    if(route==='/api/trace'){
     const item=store.get(q.get('id')),step=version(item).steps[q.get('mode')==='mcu'?'mcu':'single']
     if(!check(store,item,step))throw Error('当前版本暂无有效轨迹')
     return send(fs.readFileSync(store.folder(item,step.path,'trace.json')))
    }
    const relative=assets[route]||(/^\/[\w-]+\.(js|css|png|svg)$/.test(route)?'web'+route:null)
    if(!relative||!fs.existsSync(path.join(root,relative)))return send({},404)
    let data=fs.readFileSync(path.join(root,relative))
    if(['/orbit.js','/rounded.js'].includes(route))data=Buffer.from(data.toString().replaceAll("'three'","'./three.js'"))
    return send(data,200,types[path.extname(relative)])
   }
   if(req.method!=='POST'||req.headers['x-workshop']!=='local'||req.headers['content-type']!=='application/json')return send({},403)
   let str=''
   req.setEncoding('utf8')
   for await(const part of req){str+=part;if(str.length>16384)throw Error('输入过长')}
   body=JSON.parse(str)
   if(route==='/api/stop'){
    if(!current||body.key!==current.key)return send({stopped:false})
    current.ctrl.abort();return send({stopped:true})
   }
   if(current)throw Error('当前已有计算任务。可切换项目查看或停止当前任务。')
   id=body.id
   if(id){
    p=store.get(id)
    if(body.head!==p.head)throw Error('方案版本已改变，请刷新后核对。')
   }
   if(p&&(body.token||embeddedHost&&['approve','discard'].includes(body.action))&&mission(p).token!==body.token)throw Error('方案已发生变化，请重新打开再继续。')
   if(route!=='/api/command'&&route!=='/api/export')return send({},404)
   if(typeof body.key!=='string'||!/^[\w-]{8,80}$/.test(body.key)||seen.has(body.key))throw Error('重复或无效请求')
   seen.add(body.key);if(seen.size>4096)seen.delete(seen.values().next().value)
   ctrl=new AbortController()
   current={key:body.key,id,ctrl}
   res.on('close',()=>{if(!res.writableEnded)ctrl.abort()})
   if(route==='/api/export'){
    if(!p)throw Error('请选择工程')
    requireCurrent(p,resolveBoard)
    const {deliver}=await import('./core/deliver.js')
    const i=version(p).integration
    const files=i?.native?resolveBoard(i.board.projectId,true).files:{}
    const result=await deliver(store,present(p),printPDF,ctrl.signal,files)
    requireCurrent(p,resolveBoard)
    ctrl.signal.throwIfAborted()
    res.setHeader('Content-Disposition','attachment; filename="XunGuang-V'+p.head+'.zip"')
    return send(result,200,'application/zip')
   }
   if(!allowedActions.includes(body.action)||(!p&&body.action!=='chat'))throw Error('不允许的项目操作')
   res.writeHead(200,{'Content-Type':'application/x-ndjson; charset=utf-8'})
   emit=e=>{if(!res.destroyed)res.write(JSON.stringify(e)+'\n')}
   let job=null
   const {action}=body
   if(action==='bind'||action==='carrier'){
    const sameReview=action==='bind'&&p.pending?.integration?.board.projectId===body.projectId&&body.token
    if(!resolveBoard||p.pending&&!sameReview)throw Error('请先处理已有方案')
    const snapshot=action==='carrier'?await makeCarrier(ctrl.signal,emit):resolveBoard(body.projectId)
    ctrl.signal.throwIfAborted()
    proposeBinding(p,snapshot,action==='carrier'?'design':body.state)
    message(p,'agent','已读取独立快照，请审阅接口、板框与实物状态，再决定是否关联。')
   }else if(action==='chat'){
    const text=clean(body.text).trim()
    if(!text)throw Error('请输入工程需求')
    const compareOnly=p&&/^(?:比较版本|对比版本|查看经验|查看验证结果|哪个增益更好)[。！？? ]*$/.test(text)
    const topic=p&&embeddedHost?directIntent(text):null
    const summary=p?present(inspectStored(store,p)):null
    const provider=resuming(text)||compareOnly||topic?'local':body.provider||'local'
    let advice=null
    if(provider!=='local'){
     emit({type:'stage',title:'正在思考…'})
     try{
      advice=await propose(provider,text,p?version(p).spec:null,{cwd:guard(store.root,'inference'),signal:ctrl.signal,emit,
        context:summary?contextForModel(summary):null,history:p?.messages.filter(m=>m.role==='user').map(m=>m.text)})
     }catch(e){
      ctrl.signal.throwIfAborted()
      if(!embeddedHost)throw e
      const fallback=interpret(text,p?version(p).spec:null)
      if(!['edit','create'].includes(fallback.intent))throw e
      // No second model request and no automatic execution on a degraded plan.
      body.auto=false
      advice={intent:fallback.intent,changes:{},degraded:true,reply:clean(e.message)+' 已按本地规则保留草案，请核对后执行。'}
     }
     ctrl.signal.throwIfAborted()
    }
    const answer=topic==='verify'?{intent:'resume',reply:'按当前方案核对断点并继续。'}:
      topic?{intent:'ask',reply:advise(summary,topic)}:compareOnly?{intent:'ask',reply:recall(p,store)}:interpret(text,p?version(p).spec:null,advice)
    let reply=answer.reply
    if(!p&&answer.intent==='create'){
     p=store.create(text,answer.changes)
     if(body.auto!==false)job={mode:normal}
    }
    if(!p){emit({type:'answer',text:reply});return res.end()}
    message(p,'user',text)
    if(answer.intent==='edit'&&p.pending)throw Error('请先处理待确认的改动，之后再调整参数。')
    if(answer.intent==='edit'){
     const prev=p.head
     reply+='\n'+revise(p,answer.changes,{confirm:answer.confirm||advice?.degraded})
     if(p.head!==prev&&body.auto!==false)job={mode:normal}
    }
    if(answer.intent==='resume'){
     if(p.pending)reply='当前有待确认的改动，请先保留或应用。'
     else if(embeddedHost&&(summary?.boardStale||summary?.status==='stale'||summary?.plan?.softwarePassed))reply=advise(summary,'summary')
     else job=topic==='verify'?{mode:normal}:p.request||{mode:normal}
    }
    message(p,'agent',reply,{provider:advice?.degraded?'local':provider,metrics:advice?.metrics})
   }else if(action==='update'){
    if(p.pending)throw Error('请先处理待确认方案。')
    const reply=revise(p,body.changes)
    message(p,'agent',reply)
   }else if(action==='discard'){p.pending=null;message(p,'agent','已保留现有设计。')}
   else if(action==='approve'){
    if(!p.pending||p.pending.base!==p.head)throw Error('待确认方案已过期')
    const base=p.head
    if(p.pending.integration){
      approveBinding(p,resolveBoard(p.pending.integration.board.projectId))
      message(p,'agent',quality(version(p)).note)
    }else message(p,'agent',revise(p,p.pending.changes,{accepted:true}))
    if(body.auto&&p.head!==base)job={mode:normal}
   }else if(action==='restore'){
    const n=body.rev
    if(!Number.isSafeInteger(n)||!p.versions[n-1])throw Error('无效版本')
    p.head=n;p.pending=null;p.request=null;p.status='draft'
    message(p,'agent','已回到 V'+n+'，其余版本和对话均保留。')
   }else if(action==='run')job={mode:body.mode==='auto'||!body.mode?normal:body.mode,track:body.track,rebuild:body.rebuild===true}
   inspectStored(store,p)
   current.id=p.id
   store.save(p,action)
   emit({type:'project',project:present(p)})
   if(job){
    requireCurrent(p,resolveBoard)
    const validate=()=>requireCurrent(p,resolveBoard)
    const ok=await pipeline(store,p,{...job,validate},emit,ctrl.signal)
    validate()
    const v=version(p)
    const bad=Object.values(v.steps).filter(r=>!r.ok)
    let report=bad.length?'请复核 '+bad.map(r=>titles[r.name]+' · '+(r.error||r.fault||'未通过')).join('，'):'本次检查完成。'
    if(v.steps.full?.ok)report+=' 算法基准 '+v.steps.full.baseline+'/9，扰动 '+v.steps.full.stress+'/45。'
    if(v.steps.mcuFull?.ok)report+=' 固件基准 '+v.steps.mcuFull.baseline+'/9，扰动 '+v.steps.mcuFull.stress+'/45。'
    if(v.steps.training?.training){
     const t=v.steps.training.training
     report+=' 扩展训练 '+t.passed+'/180，双端一致 '+t.matched+'/90。'
     if(!t.comparison?.speedGoal||t.comparison.regressions?.length)report+=' 综合指标未全部改善，保留稳定控制策略。'
    }
    if(v.spec.speedMmS!==250)report+=' 标准验收限定 250 mm/s，当前速度仅用于试跑。'
    const fixable=['single','full'].some(key=>v.steps[key]?.ok===false&&v.steps[key].path)
    if(['auto','vehicle'].includes(job.mode)&&fixable&&!v.steps.tune&&v.steps.build?.ok&&p.status!=='stale'){
     emit({type:'stage',title:'定位循迹偏差，至多比较三个新参数'})
     await pipeline(store,p,{mode:'tune'},emit,ctrl.signal)
    }
    if((job.mode==='tune'||fixable)&&v.steps.tune?.ok&&v.steps.tune.trials){
     const trials=v.steps.tune.trials
     report+='\n独立调参集 · '+(trials.length-1)+' / 3 个新参数。'+trials.map(r=>'\n增益 '+r.controlGain+'　'+r.passed+'/'+r.total+'　最差 P95 '+r.p95Mm+' mm').join('')
    }
    if((job.mode==='tune'||fixable)&&v.steps.tune?.ok&&v.steps.tune.improved){
     const gain=v.steps.tune.recommendedGain
     const initial=v.steps.tune.trials?.[0],best=v.steps.tune.trials?.find(t=>t.controlGain===gain)
     if(initial&&best)report+='\n调参集转向变化总量 '+initial.turnVariation+' → '+best.turnVariation+'。'+(best.turnVariation>initial.turnVariation?'修正更频繁或幅度更大。':'')
     report+='\n建议另存增益 '+gain+'，需重跑验收。'
     if(!p.pending)p.pending={changes:{controlGain:gain},base:p.head,reason:'调参集有改善，正式验收需重跑。',labels:['增益 '+gain]}
    }
    const compared=['auto','vehicle'].includes(job.mode)&&comparison(p,store)
    if(compared)report+='\n'+compared
    if(p.status==='stale')report='旧记录失效，请重新验证。'
    if(embeddedHost&&version(p).integration)report+=' '+quality(version(p)).status+'，接线和供电仍需现场确认。'
    validate()
    message(p,'agent',report+' 实车未验证。')
    store.save(p,ok?'checked':'blocked')
    emit({type:'project',project:present(p)})
   }
   res.end()
  }catch(e){
   const error=ctrl?.signal.aborted?'任务已停止，已完成的步骤保留。':clean(e.message)
   if(p&&p.status==='running'){p.status='interrupted';store.save(p,'interrupted')}
   if(emit){emit({type:'error',message:error,project:present(p)});res.end()}
   else if(!res.headersSent)json(Error(error))
  }finally{if(ctrl&&current?.ctrl===ctrl)current=null}
 })
 if(embeddedHost)return {serve(req,res){req.url=req.url.slice('/robot'.length);server.emit('request',req,res)},close(){current?.ctrl.abort();telemetry?.close();const finish=()=>current?setTimeout(finish,25):store.close();finish()}}
 await new Promise((resolve,reject)=>{server.on('error',reject);server.listen(port,'127.0.0.1',resolve)})
 return {url:'http://127.0.0.1:'+server.address().port,store,close:async()=>{current?.ctrl.abort();server.closeAllConnections();await new Promise(r=>server.close(r));while(current)await new Promise(r=>setTimeout(r,20));store.close()}}
}
if(import.meta.main){const app=await start({port:4386});console.log(app.url)}
