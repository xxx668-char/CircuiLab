// Host-only: spawn and restart CircuiLab without restarting the desktop or JLCEDA.
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import http from 'node:http'
import {fork} from 'node:child_process'
import {once} from 'node:events'
import {fileURLToPath} from 'node:url'
import {setTimeout as delay} from 'node:timers/promises'
import {cases} from '../benchmarks/boards.mjs'
import {edaStatus,lookupCatalog} from '../core/eda/jlc-bridge.js'
import {digest,member,sheet} from '../core/eda/auto-board/native.js'
import {startServer} from '../server/index.js'

const script=fileURLToPath(import.meta.url)
const [mode,rootArg,catalogArg]=process.argv.slice(2)
const read=async file=>JSON.parse(await fs.readFile(file,'utf8'))
if(mode==='--worker'){
  const {url,server}=await startServer({dataDir:rootArg,projectsRoot:path.join(rootArg,'projects'),
    lookup:async()=>read(catalogArg),headless:true})
  process.send({url})
  process.on('message',message=>{
    if(message==='stop'){server.closeAllConnections();server.close(()=>process.exit(0))}
  })
}else{
  assert.ok(edaStatus().available,'需要嘉立创后台运行能力')
  const scratch=path.resolve('tmp/verify-layout-resume')
  await fs.mkdir(scratch,{recursive:true})
  const root=await fs.mkdtemp(path.join(scratch,'run-'))
  const good=path.join(root,'good'),bad=path.join(root,'bad')
  await fs.mkdir(good)
  const fixture=cases.find(row=>row.id==='stm32-minsys').design
  const catalogFile=mode?path.resolve(mode):path.join(root,'catalog.json')
  const tempEnv={...process.env,TEMP:root,TMP:root,TMPDIR:root}
  if(!mode){
    for(const key of ['TEMP','TMP','TMPDIR'])process.env[key]=root
    const catalog=await lookupCatalog([...new Set(fixture.parts.map(part=>part.part))],{dataDir:root})
    await fs.writeFile(catalogFile,JSON.stringify(catalog))
  }
  const children=new Set()
  async function start(dir){
    const worker=fork(script,['--worker',dir,catalogFile],{windowsHide:true,env:tempEnv,stdio:['ignore','inherit','inherit','ipc']})
    children.add(worker)
    worker.once('exit',()=>children.delete(worker))
    const {url}=await Promise.race([once(worker,'message').then(([payload])=>payload),
      once(worker,'exit').then(()=>{throw Error('服务进程提前退出')})])
    return {worker,url}
  }
  const stop=async(worker,abrupt=false)=>{
    if(!children.has(worker))return
    const exit=once(worker,'exit')
    if(abrupt)worker.kill('SIGKILL')
    else worker.send('stop')
    await exit
  }
  const api=async(url,route,body,status=200)=>{
    const res=await fetch(url+'/api/'+route,body?{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)}:{})
    const data=await res.json()
    assert.equal(res.status,status,data.error)
    return data
  }
  const until=async(fn,timeout=360000)=>{
    const deadline=Date.now()+timeout
    while(Date.now()<deadline){
      const result=await fn()
      if(result)return result
      await delay(35)
    }
    throw Error('等候任务超时')
  }
  const catalog=await read(catalogFile)
  const modelDesign={...fixture,parts:fixture.parts.map(part=>({
    ...part,pins:Object.fromEntries(catalog.find(item=>item.part===part.part).pins
      .map(({pinNumber})=>[pinNumber,part.pins[pinNumber]??'']))
  }))}
  let calls=0
  const model=http.createServer(async(req,res)=>{
    for await(const _ of req){}
    calls++
    const value=calls===1
      ?{summary:'选型',queries:[...new Set(fixture.parts.map(part=>part.part))]}
      :{summary:'STM32 最小系统逐脚网络',design:modelDesign}
    res.setHeader('content-type','application/json')
    res.end(JSON.stringify({choices:[{message:{content:JSON.stringify(value)}}]}))
  })
  await new Promise(resolve=>model.listen(0,'127.0.0.1',resolve))
  try{
    const first=await start(good)
    const request={mode:'design',target:'jlc',layers:2,prompt:'绘制 STM32F103C8T6 最小系统',
      provider:'relay',model:'restart-fixture',baseUrl:'http://127.0.0.1:'+model.address().port+'/v1'}
    const job=await api(first.url,'tasks',request,202)
    const data=path.join(good,'tasks.json')
    const card=await until(async()=>{
      const rows=await read(data).catch(error=>{if(error.code==='ENOENT')return [];throw error})
      const found=rows.find(task=>task.id===job.id)
      if(found?.layoutSeal)return found
      // tasks.json stores crash recovery records even while the live task is healthy.
      if(found?.steps?.length){
        const active=await api(first.url,'tasks/'+job.id)
        if(active.status==='awaiting_approval')throw Error('先核对目录中的封装与厂商来源 '+JSON.stringify(active.plan?.pinReview?.needsReview))
        if(['failed','cancelled'].includes(active.status))throw Error(active.error||active.status)
      }
    })
    await stop(first.worker,true)
    const countBeforeRestart=calls
    assert.ok(countBeforeRestart>0)
    console.log('转板检查点已写入，已退出原进程，模型请求',countBeforeRestart)

    const rev=path.join(card.workspaceDir,'revisions','rev-001'),sourceSch=path.join(rev,'board',sheet)
    const schHash=digest(await fs.readFile(sourceSch)),pcbHash=digest(await fs.readFile(path.join(rev,'board',member)))
    await fs.cp(good,bad,{recursive:true})
    const badProject=path.join(bad,'projects',path.basename(card.workspaceDir))
    const badTasks=path.join(bad,'tasks.json')
    await fs.writeFile(badTasks,JSON.stringify((await read(badTasks)).map(row=>({...row,workspaceDir:badProject}))))
    const badSheet=path.join(badProject,'revisions','rev-001','agent','layout-checkpoint','board',sheet)
    await fs.appendFile(badSheet,'\n')
    const rejectedServer=await start(bad)
    const rejected=await api(rejectedServer.url,'tasks/'+job.id+'/resume-layout',{},409)
    assert.equal(rejected.code,'LAYOUT_CHECKPOINT_UNAVAILABLE')
    assert.match(rejected.error,/SHA-256/)
    assert.ok(rejected.task.retryPrompt&&!rejected.task.layoutSeal)
    assert.deepEqual(await fs.readdir(path.join(badProject,'revisions')),['rev-001'])
    await stop(rejectedServer.worker)
    console.log('篡改检查点后返回恢复卡，未新建修订')

    const restarted=await start(good)
    const parked=await api(restarted.url,'tasks/'+job.id)
    assert.equal(parked.status,'failed')
    assert.ok(parked.layoutSeal)
    assert.deepEqual(await fs.readdir(path.join(card.workspaceDir,'revisions')),['rev-001'])
    assert.equal(calls,countBeforeRestart)
    const resumed=await api(restarted.url,'tasks/'+job.id+'/resume-layout',{},202)
    const task=await until(async()=>{
      const row=await api(restarted.url,'tasks/'+resumed.id)
      if(row.status==='failed'||row.status==='cancelled')throw Error(row.error)
      return row.status==='completed'&&row
    })
    assert.equal(task.revision,2)
    assert.equal(task.result.verified,true)
    assert.equal(task.result.report.resumedFromRevision,1)
    assert.equal(task.result.report.schHash,schHash)
    assert.equal(task.result.report.drcCount,0)
    assert.equal(task.result.report.ratlineCount,0)
    assert.equal(task.result.report.geometry.opens,0)
    assert.equal(task.result.report.readback,true)
    const finished=path.join(card.workspaceDir,'revisions','rev-002')
    const erc=await read(path.join(finished,'agent','erc-report.json'))
    assert.ok(erc.ok&&erc.errors.length===0)
    assert.equal(digest(await fs.readFile(sourceSch)),schHash)
    assert.equal(digest(await fs.readFile(path.join(rev,'board',member))),pcbHash)
    assert.equal(digest(await fs.readFile(path.join(finished,'board',sheet))),schHash)
    assert.equal(calls,countBeforeRestart)
    await api(restarted.url,'tasks/'+job.id+'/resume-layout',{},409)
    const result={originalPid:first.worker.pid,resumedPid:restarted.worker.pid,modelRequestsBefore:countBeforeRestart,
      modelRequestsAfter:calls,schHash,erc:0,drc:0,ratlines:0,unconnected:0,hashMismatch:'recovery-card',rev:2}
    await fs.writeFile(path.join(root,'acceptance.json'),JSON.stringify(result,null,2)+'\n')
    console.log(JSON.stringify(result))
    console.log('Evidence:',path.relative(process.cwd(),root))
  }finally{
    model.closeAllConnections();model.close()
    await Promise.allSettled([...children].map(worker=>stop(worker)))
  }
}
