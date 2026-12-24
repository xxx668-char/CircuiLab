// Host-only integration. Default: fixed STM32 specification. --pa8 run-ID:
// reuse a real run's sealed transfer and derive a manual escape from its pads.
// No model re-query or API key. All state is isolated under the test checkout.
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import {fork} from 'node:child_process'
import {once} from 'node:events'
import {fileURLToPath} from 'node:url'
import {setTimeout as delay} from 'node:timers/promises'
import {cases} from '../benchmarks/boards.mjs'
import {edaStatus} from '../core/eda/jlc-bridge.js'
import {digest,member,sheet} from '../core/eda/auto-board/native.js'
import {startServer} from '../server/index.js'
import {copyVerifiedTransfer} from './host-sealed-design.mjs'

const script=fileURLToPath(import.meta.url)
const scratch=fileURLToPath(new URL('../tmp/routing-handoff/',import.meta.url))
const catalogFile=fileURLToPath(new URL('../tmp/benchmarks/catalog.json',import.meta.url))
const catalog=process.argv.includes('--pa8')||process.argv[2]==='--worker'?[]:
  JSON.parse(await fs.readFile(catalogFile,'utf8'))
const hash=async file=>digest(await fs.readFile(file))

async function api(url,route,body,status=200){
  const res=await fetch(url+'/api/tasks'+route,{signal:AbortSignal.timeout(60000),
    ...(body?{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)}:{})})
  const data=await res.json()
  assert.equal(res.status,status,data.error||route)
  return data
}

async function pauseOnBoard(url,route,afterNet=false){
  const res=await fetch(url+'/api/tasks'+route+'/stream?live=1',{signal:AbortSignal.timeout(420000)})
  assert.equal(res.status,200)
  let buffer=''
  for await(const chunk of res.body.pipeThrough(new TextDecoderStream())){
    buffer+=chunk
    let index
    while((index=buffer.indexOf('\n\n'))>=0){
      const text=buffer.slice(0,index)
      buffer=buffer.slice(index+2)
      if(!text.startsWith('data: '))continue
      const event=JSON.parse(text.slice(6))
      const frame=event.type==='frame'?event:event.frame
      if(frame?.geometry?.pads?.length&&(!afterNet||frame.geometry.activeNet)){
        assert.ok((await api(url,route+'/pause',{})).ok)
        return {pads:frame.geometry.pads.length,caption:frame.caption}
      }
      if(event.type==='end')throw Error(event.task?.error||'任务在第一帧 PCB 前结束')
    }
  }
  throw Error('未收到 PCB 帧')
}

async function waitState(url,route,status){
  const deadline=Date.now()+420000
  while(Date.now()<deadline){
    const task=await api(url,route)
    if(task.status===status)return task
    if(['failed','cancelled','completed','awaiting_approval'].includes(task.status))
      throw Error(task.error||'意外的任务状态 '+task.status)
    await delay(120)
  }
  throw Error('等待状态超时 '+status)
}

// Derive a short escape from live pad centres and orientation. The first
// acceptable pair is selected by the backend preflight, never by net name.

function* guidesFor(editor) {
  const pairs = editor.remainingNets.map(net=>editor.pads.filter(p=>p.net===net))
    .filter(pair=>pair.length===2 && pair.every(p=>!p.unavailable))
    .sort((a,b)=>span(a)-span(b))
  function span([a,b]) { return Math.hypot(a.x-b.x,a.y-b.y) }
  for (const pair of pairs) {
    const [from,to]=pair.sort((a,b)=>Number(a.through)-Number(b.through))
    const row=editor.pads.filter(p=>p.ref===from.ref)
    const axis=from.w>=from.h?'x':'y'
    const outward=Math.sign(from[axis]-row.reduce((s,p)=>s+p[axis],0)/row.length)
    if(!outward||from.through)continue
    const step=outward*(Math.max(from.w,from.h)/2+0.30)
    const x=axis==='x'?Math.round((from.x+step)*10)/10:from.x
    const y=axis==='y'?Math.round((from.y+step)*10)/10:from.y
    const zone={mode:'must',layer:from.layer,x1:x-0.22,x2:x+0.22,y1:y-0.22,y2:y+0.22}
    yield {revision:editor.revision,from:from.id,to:to.id,points:[[from.x,from.y,from.layer],[x,y,from.layer]],zone}
  }
}
async function viaEscape(editor,design,submit){
  const name=p=>design.parts.find(c=>c.ref===p.ref)?.pinNames?.[p.num]
  const from=editor.pads.find(p=>/^PA8\b/i.test(name(p)))
  assert.ok(from?.net&&editor.remainingNets.includes(from.net),'PA8 尚未接网或已完成')
  const targets=editor.pads.filter(p=>p.net===from.net&&p!==from)
  const to=targets.find(p=>/^DE$/i.test(name(p)))
  assert.ok(to&&targets.length>=2,'要求 PA8 驱动 RS485 DE，且有其他端点')
  const row=editor.pads.filter(p=>p.ref===from.ref)
  const axis=from.w>=from.h?'x':'y'
  const sign=Math.sign(from[axis]-row.reduce((s,p)=>s+p[axis],0)/row.length)
  for(const margin of [.65,.85,1.05,1.25]){
    const t=Math.round((from[axis]+sign*(Math.max(from.w,from.h)/2+margin))*10)/10
    const x=axis==='x'?t:from.x,y=axis==='y'?t:from.y
    const guide={revision:editor.revision,from:from.id,to:to.id,points:[[from.x,from.y,1],[x,y,1],[x,y,2]]}
    const result=await submit(guide)
    if(!result.ok){
      // A direct approach can fold back right at the target. Independently
      // preflight up to three bottom corridors outside its pad row.
      const along=to.w>=to.h?'x':'y'
      const side=editor.pads.filter(p=>p.ref===to.ref)
      const outward=Math.sign(to[along]-side.reduce((s,p)=>s+p[along],0)/side.length)
      const across=along==='x'?'y':'x'
      const towards=Math.sign(from[across]-to[across])
      for(const distance of [4,3,5]){
        const center={...to}
        center[along]=Math.round(to[along]+outward*(Math.max(to.w,to.h)/2+.6))
        center[across]=Math.round(to[across]+towards*distance)
        const {x:u,y:v}=center
        const zone={x1:u-.25,x2:u+.25,y1:v-.25,y2:v+.25,layer:2,mode:'must'}
        if([from,to,{x,y}].some(p=>Math.abs(p.x-u)<=.25&&Math.abs(p.y-v)<=.25))continue
        if((await submit({...guide,zone})).ok)return {...guide,zone}
      }
      continue
    }
    // Target the middle of a routable bottom segment, with both terminals
    // and the via centre outside the box. Replan and verify it independently.
    const line=result.paths.find(p=>p.layer===2&&Math.hypot(p.a[0]-p.b[0],p.a[1]-p.b[1])>1.2)
    if(!line)continue
    const [u,v]=line.a.map((a,i)=>Math.round((a+line.b[i])*10)/20)
    const zone={x1:u-.25,x2:u+.25,y1:v-.25,y2:v+.25,layer:2,mode:'must'}
    if([from,to,{x,y}].some(p=>Math.abs(p.x-u)<=.25&&Math.abs(p.y-v)<=.25))continue
    if((await submit({...guide,zone})).ok)return {...guide,zone}
  }
  throw Error('实际 PA8 焊盘附近没有通过预检的过孔和通道')
}
async function run(){
  assert.ok(edaStatus().available,'需要本机嘉立创专业版后台运行能力')
  const fixture=cases.find(row=>row.id==='stm32-minsys').design
  const mixed=process.argv.includes('--pa8')
  if(!mixed)assert.ok(fixture.parts.every(p=>catalog.some(row=>row.part===p.part)),'本地云端器件目录不完整')
  await fs.mkdir(scratch,{recursive:true})
  const root=await fs.mkdtemp(path.join(scratch,'run-'))
  const source=mixed?copyVerifiedTransfer(root,process.argv[process.argv.indexOf('--pa8')+1]):null
  console.log('Evidence',path.relative(process.cwd(),root))
  const workers=new Set()
  async function start(){
    const worker=fork(script,['--worker',root,...(mixed?['--pa8']:[])],{windowsHide:true,stdio:['ignore','inherit','inherit','ipc'],
      env:{...process.env,TEMP:root,TMP:root,TMPDIR:root}})
    workers.add(worker)
    worker.once('exit',()=>workers.delete(worker))
    const [{url}]=await Promise.race([once(worker,'message'),
      once(worker,'exit').then(()=>{throw Error('服务进程提前退出')})])
    return {url,worker}
  }
  async function stop(worker){
    if(!workers.has(worker))return
    const exit=once(worker,'exit')
    worker.send('stop')
    await exit
  }
  try{
    const first=await start()
    const job=mixed?await api(first.url,'/'+source.parent.id+'/resume-layout',{live:true},202):
      await api(first.url,'',{mode:'design',target:'jlc',layers:2,
      prompt:'STM32F103C8T6 最小系统',componentPlan:fixture},202)
    const route='/'+job.id
    const frame=await pauseOnBoard(first.url,route,mixed)
    const paused=await waitState(first.url,route,'paused')
    assert.ok(paused.routingSeal&&paused.layoutSeal)
    assert.equal(paused.revision,mixed?2:1)
    const dir=path.join(paused.workspaceDir,'revisions')
    const rev=path.join(dir,mixed?'rev-002':'rev-001')
    const pcb=path.join(rev,'board',member),sch=path.join(rev,'board',sheet)
    const sourcePcb=await hash(pcb),sourceSch=await hash(sch)
    console.log('已暂停并封存',frame)
    await stop(first.worker)
    const {url,worker}=await start()
    assert.notEqual(first.worker.pid,worker.pid)
    const parked=await api(url,route)
    assert.equal(parked.status,'failed')
    assert.equal(parked.routingSeal,paused.routingSeal)
    const endpoint=route+'/routing-editor'
    const editor=await api(url,endpoint)
    assert.equal(editor.revision,parked.routingSeal)
    assert.equal(editor.pads.length,frame.pads)
    if(process.argv.includes('--placement')){
      const revision=editor.revision
      assert.ok(editor.parts?.length)
      let selected
      const errors=[]
      for(const p of editor.parts.filter(p=>!p.locked&&!p.keepRotation&&/^[CR]/.test(p.ref))){
        const moves=[{ref:p.ref,x:p.x+.25,y:p.y,rotation:(p.rotation+90)%360}]
        const preview=await api(url,endpoint,{revision,moves})
        if(!preview.ok){errors.push(preview.message);continue}
        selected={revision,moves}
        break
      }
      assert.ok(selected,JSON.stringify(errors))
      assert.equal((await api(url,endpoint,{...selected,revision:'stale'})).code,'GUIDE_STALE')
      assert.deepEqual(await api(url,endpoint),editor)
      const resumed=await api(url,route+'/resume-routing',{guide:selected},202)
      const task=await waitState(url,'/'+resumed.id,'completed')
      const {report}=task.result
      assert.equal(task.result.verified,true)
      assert.deepEqual([report.ercErrorCount,report.drcCount,report.ratlineCount,report.geometry.opens,report.readback],[0,0,0,0,true])
      assert.equal(await hash(pcb),sourcePcb)
      assert.equal(await hash(sch),sourceSch)
      console.log('placement OK',selected.moves,report.pcbHash)
      return
    }
    const guides=mixed?[await viaEscape(editor,source.design,guide=>api(url,endpoint,guide))]:[...guidesFor(editor)]
    assert.ok(guides.length,'断点没有尚未完成的双焊盘网络')
    const invalid={...guides[0],to:guides[0].from}
    const failed=await api(url,endpoint,invalid)
    assert.equal(failed.ok,false)
    assert.equal(failed.code,'GUIDE_INVALID')
    const refused=await api(url,route+'/resume-routing',{guide:invalid},409)
    assert.equal(refused.code,failed.code)
    assert.deepEqual(await api(url,endpoint),editor)
    assert.deepEqual((await fs.readdir(dir)).sort(),mixed?['rev-001','rev-002']:['rev-001'])
    let guide,preview
    const rejected=[]
    for(const candidate of guides){
      const result=await api(url,endpoint,candidate)
      if(result.ok){guide=candidate;preview=result;break}
      rejected.push({from:candidate.from,code:result.code,reason:result.message})
    }
    assert.ok(guide,'合法分支预检未通过 '+JSON.stringify(rejected))
    assert.ok(preview.paths.some(p=>p.manual&&p.locked)&&preview.paths.some(p=>!p.manual&&p.locked))
    assert.deepEqual(await api(url,endpoint),editor)
    const net=editor.pads.find(p=>p.id===guide.from).net
    console.log('分支通过预检',net,guide.from,guide.to,preview.message)
    const resume=process.argv.includes('--canvas')
      ?await (await import('./host-guided-canvas.mjs')).runCanvasHandoff({url,root,taskId:job.id,guide,editor})
      :await api(url,route+'/resume-routing',{guide},202)
    const task=await waitState(url,'/'+resume.id,'completed')
    assert.equal(task.revision,paused.revision+1)
    assert.equal(task.result.verified,true)
    const {report}=task.result
    assert.equal(report.resumedFromRevision,paused.revision)
    assert.equal(report.ercErrorCount,0)
    assert.equal(report.readback,true)
    assert.equal(report.drcCount,0)
    assert.equal(report.ratlineCount,0)
    assert.equal(report.geometry.opens,0)
    const [branch]=report.geometry.guides
    assert.equal(branch.net,net)
    assert.equal(branch.from,guide.from)
    assert.equal(branch.to,guide.to)
    assert.equal(branch.manualLines,1)
    assert.equal(branch.manualVias,mixed?1:0)
    if(mixed){
      assert.equal(branch.zone.layer,2)
      assert.equal(report.layers,4)
      assert.equal(report.schHash,source.sourceSchematic)
      assert.equal(report.geometry.placement.candidates.length,1)
      source.checkSource()
    }
    assert.equal(branch.readback,true)
    assert.equal(branch.zone.mode,'must')
    assert.equal(branch.met,true)
    assert.ok(branch.insideMm>=0.05)
    assert.equal(await hash(pcb),sourcePcb)
    assert.equal(await hash(sch),sourceSch)
    const finished=path.join(dir,mixed?'rev-003':'rev-002')
    assert.equal(await hash(path.join(finished,'board',sheet)),sourceSch)
    assert.equal(await hash(path.join(finished,'board',member)),report.pcbHash)
    const erc=JSON.parse(await fs.readFile(path.join(finished,'agent','erc-report.json'),'utf8'))
    assert.ok(erc.ok&&erc.errors.length===0)
    await api(url,route+'/resume-routing',{guide},409)
    const result={board:mixed?'PA8':'stm32-minsys',source:mixed?'sealed-transfer':'structured',pid:first.worker.pid,resumedPid:worker.pid,
      terminals:editor.pads.filter(p=>p.net===net).length,placement:report.geometry.placement?.selected,
      frame,remaining:editor.remainingNets.length,invalidRejected:failed.code,preflightPreserved:true,
      rejected,guide,branch,originalHashesUnchanged:true,sourcePcb,sourceSch,finalPcb:report.pcbHash,
      signal:report.geometry.signal, warnings:report.geometry.review?.warnings,
      erc:erc.errors.length,drc:report.drcCount,ratlines:report.ratlineCount,opens:report.geometry.opens}
    await fs.writeFile(path.join(root,'acceptance.json'),JSON.stringify(result,null,2)+'\n')
    console.log(JSON.stringify(result))
  }finally{
    await Promise.allSettled([...workers].map(stop))
  }
}

if(process.argv[2]==='--worker'&&process.send){
  const root=process.argv[3]
  assert.equal(path.dirname(root),path.resolve(scratch))
  const parts=process.argv.includes('--pa8')?[]:JSON.parse(await fs.readFile(catalogFile,'utf8'))
  const {url,server}=await startServer({dataDir:root,projectsRoot:path.join(root,'projects'),
    lookup:async()=>structuredClone(parts),headless:true})
  process.send({url})
  process.on('message',message=>{
    if(message==='stop'){server.closeAllConnections();server.close(()=>process.exit(0))}
  })
}else await run()
