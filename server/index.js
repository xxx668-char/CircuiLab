import http from 'node:http'
import path from 'node:path'
import {fileURLToPath,pathToFileURL} from 'node:url'
import fs from 'node:fs'
import {randomUUID} from 'node:crypto'
import {attachments,metrics} from './attachments.js'
import {workspaceConfig,openFolder} from '../core/runtime/workspace.js'
import {createTaskScheduler} from '../core/runtime/task-scheduler.js'
import {createProjectStore,createWorkspace,safeName,atomicWrite,redact,errorMessage} from '../core/runtime/project-store.js'
import {loadSource,createSyntheticLargeBoard} from '../core/eda/board-loader.js'
import {edaStatus} from '../core/eda/jlc-bridge.js'
import {providers,listModels,ask} from '../core/llm/client.js'
import {inspect,runEngineeringTask} from './engineering.js'
import {sha256} from '../core/eda/modular-edit.js'
const root=fileURLToPath(new URL('../',import.meta.url))
const web=path.join(root,'web')
export async function startServer({dataDir=path.join(root,'data'),port=0,converter,projectsRoot,smoke=process.env.CIRCUILAB_SMOKE==='1',headless=smoke||!!process.env.NODE_TEST_CONTEXT}={}){
  const store=createProjectStore(dataDir),boards=new Map()
  const config=workspaceConfig({dataDir,projectsRoot,store,smoke,taskRoots:()=>tasks.workspaceDirs()})
  const tasks=createTaskScheduler({dataDir,projectsRoot:config.root})
  async function open(body){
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
    boards.set(id,source)
    store.remember(record)
    return board
  }
  const server=http.createServer(async(req,res)=>{
    const send=(data,code=200)=>{res.writeHead(code,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'});res.end(JSON.stringify(data))}
    let body={}
    try{
      const host='127.0.0.1:'+server.address().port
      if(req.headers.host!==host||req.headers.origin&&req.headers.origin!=='http://'+host)return send({error:'请求来源无效'},403)
      const {pathname:url,searchParams}=new URL(req.url,'http://'+host)
      if(!url.startsWith('/api/')){
        const file=path.resolve(web,url==='/'?'index.html':url.slice(1))
        const mime={'.js':'text/javascript','.html':'text/html','.css':'text/css','.svg':'image/svg+xml'}[path.extname(file)]
        if(!mime||!file.startsWith(web+path.sep)||!fs.existsSync(file))return send({error:'资源不存在'},404)
        res.writeHead(200,{'Content-Type':mime+'; charset=utf-8','Content-Security-Policy':"default-src 'self'; style-src 'self' 'unsafe-inline'; object-src 'none'; frame-ancestors 'none'"})
        return fs.createReadStream(file).pipe(res)
      }
      if(req.method==='POST'){
        if(!req.headers['content-type']?.startsWith('application/json'))return send({error:'需要 JSON 请求'},415)
        const chunks=[]
        let size=0
        for await(const part of req){if((size+=part.length)>(url==='/api/tasks'?215:90)*1024*1024)throw Error('请求过大');chunks.push(part)}
        body=JSON.parse(Buffer.concat(chunks).toString()||'{}')
      }
      switch(req.method+' '+url){
        case 'GET /api/health':return send({ok:true,version:'0.1.0'})
        case 'GET /api/workspace/config':return send(config.get())
        case 'POST /api/workspace/config':return send(config.update(body.projectsRoot))
        case 'POST /api/workspace/open-folder':return send(await openFolder(config.resolveFolder(body.path),headless))
        case 'GET /api/providers':return send(providers())
        case 'GET /api/eda/status':return send(edaStatus())
        case 'POST /api/llm/models':return send(await listModels(body))
        case 'POST /api/llm/test':{
          const workspace=path.join(dataDir,'checks',randomUUID())
          fs.mkdirSync(workspace,{recursive:true})
          const reply=await ask(body,{prompt:'仅回复连接成功',workspace,signal:AbortSignal.timeout(45000)})
          return send({ok:!!reply.summary})
        }
        case 'GET /api/boards/recent':return send(store.recent())
        case 'POST /api/boards/open':return send(await open(body))
        case 'POST /api/boards/inspect':{
          const src=boards.get(body.boardId)
          if(!src)throw Error('请先打开工程')
          return send(await inspect(src.board,body.scope))
        }
        case 'GET /api/tasks':return send(tasks.list())
        case 'POST /api/tasks':{
          const src=boards.get(body.boardId)
          body.mode??='read'
          if(!['edit','read','design'].includes(body.mode))throw Error('任务模式无效')
          if(body.requireApproval!==undefined&&typeof body.requireApproval!=='boolean')throw Error('执行策略无效')
          if(!src&&(body.boardId||body.mode==='read'&&!body.attachments?.length))throw Error('请先打开工程')
          if(['design','edit'].includes(body.mode)&&!body.provider)throw Error('请先选择模型服务')
          if(body.mode==='edit'&&!src?.text)throw Error('压力测试板仅用于检查')
          if(typeof body.prompt!=='string'||!body.prompt.trim())throw Error('请输入工程任务')
          const files=await attachments(body.attachments,[body.apiKey])
          delete body.attachments
          const {id}=tasks.start({title:body.prompt.slice(0,100),request:body.prompt,boardId:body.boardId,mode:body.mode,scope:body.scope,
            requireApproval:body.requireApproval,source:src,metrics:src&&metrics(src.board),attachments:files},
            ctx=>runEngineeringTask(ctx,src,body),[body.apiKey])
          return send(tasks.get(id),202)
        }
      }
      const match=url.match(/^\/api\/tasks\/([\w-]{6,64})(?:\/(stream|cancel|approve))?$/)
      if(match&&tasks.get(match[1])){
        const [,id,op]=match
        if(!op)return send(tasks.get(id))
        if(req.method==='POST'&&op==='approve'){
          if(!tasks.approve(id,{note:body.note}))return send({error:'当前任务不在等待确认'},409)
          return send({ok:true})
        }
        if(req.method==='POST'&&op==='cancel')return send({ok:tasks.cancel(id)})
        if(req.method==='GET'&&op==='stream'){
          res.writeHead(200,{'Content-Type':'text/event-stream','Cache-Control':'no-cache','Connection':'keep-alive'})
          const unsubscribe=tasks.subscribe(id,e=>{res.write('data: '+JSON.stringify(e)+'\n\n');if(e.type==='end')res.end()},{live:searchParams.has('live')})
          res.on('close',unsubscribe)
          return
        }
      }
      send({error:'未找到请求的资源'},404)
    }catch(e){send({error:redact(errorMessage(e),[body?.apiKey])},400)}
  })
  await new Promise((resolve,reject)=>server.once('error',reject).listen(port,'127.0.0.1',resolve))
  return {server,resolveFolder:config.resolveFolder,url:'http://127.0.0.1:'+server.address().port}
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  const {url}=await startServer({port:Number(process.env.PORT||4317)})
  console.log('CircuiLab 已启动 '+url)
}
