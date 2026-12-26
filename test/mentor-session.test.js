import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import {startServer} from '../server/index.js'
import {safeCleanup} from '../core/runtime/project-store.js'
import {sha256} from '../core/eda/modular-edit.js'
import http from 'node:http'
import {randomUUID} from 'node:crypto'
import {createProviderStore} from '../core/llm/profile-store.js'
import {parseKicad} from '../core/eda/board-loader.js'

const demo=fs.readFileSync('examples/circuilab-kicad-demo/circuilab-demo-narrow.kicad_pcb','utf8')
const mixed=demo.replace('(end 28 9)(width 0.10)','(end 14 9)(width 0.10)').trim().slice(0,-1)+
  '(segment (start 14 9)(end 21 9)(width 0.20)(layer "F.Cu")(net 1))'+
  '(segment (start 21 9)(end 28 9)(width 0.30)(locked yes)(layer "F.Cu")(net 1)))'
const pro=JSON.stringify({board:{design_settings:{rules:{min_track_width:.127,min_clearance:.127}}}})
async function setup(t,{mentorVerifier}={}){
  fs.mkdirSync('tmp',{recursive:true})
  const root=fs.mkdtempSync(path.resolve('tmp/mentor-test-'))
  const file=path.join(root,'lesson.kicad_pcb'),rules=path.join(root,'lesson.kicad_pro')
  fs.writeFileSync(file,mixed)
  fs.writeFileSync(rules,pro)
  let ctx,id
  const stop=async()=>{
    if(!ctx)return
    ctx.server.closeAllConnections()
    await new Promise(resolve=>ctx.server.close(resolve))
    ctx=null
  }
  const start=async()=>{
    await stop()
    ctx=await startServer({dataDir:path.join(root,'data'),projectsRoot:path.join(root,'projects'),headless:true,mentorVerifier})
  }
  t.after(async()=>{await stop();safeCleanup(root)})
  await start()
  async function post(route,data={}){
    const response=await fetch(ctx.url+'/api/'+route,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(data)})
    const body=await response.json()
    if(!response.ok)throw Error(body.error)
    return body
  }
  const board=await post('boards/open',{path:file})
  id=board.projectId
  const doOp=(op,data={})=>post('mentor/'+op,{projectId:id,...data})
  const scan=await doOp('inspect')
  const preview=()=>doOp('preview',{sourceHash:scan.sourceHash,findingId:scan.findings[0].id})
  const apply=async()=>doOp('apply',{previewId:(await preview()).previewId})
  return {scan,doOp,file,rules,board,root,post,preview,apply,restart:start,url:ctx.url}
}

test('mentor • online explanation uses a fixed question, never local skill text, history or project data',async t=>{
  const s=await setup(t)
  let payload=''
  const relay=http.createServer(async(req,res)=>{
    for await(const c of req)payload+=c
    res.writeHead(200,{'content-type':'text/event-stream'})
    res.end('data: {"choices":[{"delta":{"content":"received"}}]}\n\ndata: [DONE]\n\n')
  })
  await new Promise(resolve=>relay.listen(0,'127.0.0.1',resolve))
  t.after(()=>{relay.closeAllConnections();relay.close()})
  createProviderStore(path.join(s.root,'data')).save({profiles:[{id:'relay',model:'test',provider:'custom',apiKey:randomUUID(),baseUrl:'http://127.0.0.1:'+relay.address().port}]})
  const data={profileId:'relay',turnId:randomUUID(),mentor:{kind:'width',question:'review'},sessionId:'private-session',
    research:true,prompt:'PRIVATE-BOARD',history:[{role:'user',text:'PRIVATE-NET'}]}
  const res=await fetch(s.url+'/api/assistant/chat',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(data)})
  const events=(await res.text()).trim().split('\n').map(line=>JSON.parse(line))
  assert.equal(events.map(event=>event.text).join(''),'received')
  assert.equal(events.at(-1).done,true)
  assert.match(payload,/如何手工复核/)
  assert.doesNotMatch(payload,/PRIVATE|DEMO_NET|private-session|kicad_pcb/)
  assert.match(JSON.parse(payload).messages.map(m=>m.content).join(''),/"knowledge":""/)
  await assert.rejects(s.post('assistant/chat',{...data,mentor:{kind:'arbitrary',question:'review'}}))
})

test('mentor • confirm one segment, retain locked and healthy siblings, restart and undo the exact copy',async t=>{
  const s=await setup(t)
  assert.equal(s.scan.sourceHash,sha256(mixed))
  assert.equal(s.scan.findings.length,1)
  const f=s.scan.findings[0]
  assert.deepEqual([f.kind,f.target.index,f.target.layer,f.target.net,f.actual,f.required],['width',0,'TOP','DEMO_NET',.1,.127])
  const p=await s.preview()
  assert.equal(p.changes.length,1)
  assert.deepEqual([p.local.before.minWidth,p.local.after.minWidth],[.1,.15])
  assert.equal((await s.doOp('inspect')).revisions.length,0)
  const saved=await s.doOp('apply',{previewId:p.previewId})
  const ref={revisionId:saved.revisionId}
  assert.equal(saved.status,'pending')
  assert.equal(saved.native,null)
  assert.ok(saved.file.startsWith(s.board.workspaceDir+path.sep))
  const edited=fs.readFileSync(saved.file,'utf8')
  assert.deepEqual(parseKicad(edited).tracks.map(t=>t.width),[.15,.2,.3])
  assert.equal(edited.slice(edited.indexOf('(segment (start 14')),mixed.slice(mixed.indexOf('(segment (start 14')))
  assert.equal(fs.readFileSync(s.file,'utf8'),mixed)
  assert.equal(fs.readFileSync(path.join(saved.directory,'source.kicad_pro'),'utf8'),pro)
  await s.restart()
  const back=await s.doOp('inspect')
  assert.deepEqual(back.revisions,[saved])
  const report=await s.doOp('report',ref)
  assert.equal(report.hash,sha256(edited))
  assert.equal(report.sourceHash,sha256(mixed))
  assert.equal(report.hardware,'not_run')
  assert.equal(report.manufacturing,'not_run')
  assert.equal(JSON.stringify(report).includes('lesson.kicad_pcb'),false)
  assert.equal((await s.doOp('undo',ref)).status,'undone')
  assert.equal(fs.readFileSync(saved.file,'utf8'),mixed)
  await assert.rejects(s.doOp('undo',ref))
  await assert.rejects(s.doOp('verify',ref))
  assert.equal((await s.post('boards/open',{projectId:s.board.projectId})).tracks[0].width,.10)
})
test('mentor • stricter local project floors are used even without a CLI',async t=>{
  const s=await setup(t)
  fs.writeFileSync(s.rules,pro.replace('0.127','0.19'))
  const scan=await s.doOp('inspect')
  assert.equal(scan.findings[0].required,.19)
  assert.match(scan.findings[0].rule,/KiCad/)
  await assert.rejects(s.preview())
  const p=await s.doOp('preview',{sourceHash:scan.sourceHash,findingId:scan.findings[0].id})
  assert.equal(p.local.after.minWidth,.19)
})
test('mentor • tokens are single-use, scoped, replaceable, cancellable and never survive restart',async t=>{
  const s=await setup(t)
  await assert.rejects(s.doOp('preview',{sourceHash:'0'.repeat(64),findingId:s.scan.findings[0].id}))
  await assert.rejects(s.doOp('preview',{sourceHash:s.scan.sourceHash,findingId:'arbitrary'}))
  const a=await s.preview(),b=await s.preview()
  await assert.rejects(s.doOp('apply',{previewId:a.previewId}))
  await s.doOp('cancel',{previewId:b.previewId})
  await assert.rejects(s.doOp('apply',{previewId:b.previewId}))
  const c=await s.preview()
  const other=await s.post('boards/open',{name:'other.kicad_pcb',text:mixed})
  await assert.rejects(s.doOp('apply',{projectId:other.projectId,previewId:c.previewId}))
  await s.doOp('apply',{previewId:c.previewId})
  await assert.rejects(s.doOp('apply',{previewId:c.previewId}))
  const d=await s.preview()
  await s.restart()
  await assert.rejects(s.doOp('apply',{previewId:d.previewId}))
  await assert.rejects(s.doOp('report',{revisionId:'../../board'}))
  assert.equal((await s.doOp('inspect')).revisions.length,1)
})
test('mentor • a timed-out preview cannot create a copy even if the clock is reset',async t=>{
  const s=await setup(t)
  const {previewId}=await s.preview()
  const future=Date.now()+15*60*1000
  const clock=t.mock.method(Date,'now',()=>future)
  try{
    await assert.rejects(s.doOp('apply',{previewId}),/预览已失效/)
  }finally{clock.mock.restore()}
  await assert.rejects(s.doOp('apply',{previewId}),/预览已失效/)
  assert.deepEqual((await s.doOp('inspect')).revisions,[])
  assert.equal(fs.readFileSync(s.file,'utf8'),mixed)
})
test('mentor • an unavailable model does not prevent local lessons, preview or undo',async t=>{
  const s=await setup(t)
  const event=await s.post('assistant/chat',{
    profileId:'missing',turnId:randomUUID(),mentor:{kind:'width',question:'review'}
  })
  assert.match(event.error,/所选模型已失效/)
  const scan=await s.doOp('inspect')
  assert.ok(scan.findings[0].reason&&scan.findings[0].advice)
  const copy=await s.apply()
  assert.equal(copy.status,'pending')
  assert.equal((await s.doOp('undo',{revisionId:copy.revisionId})).status,'undone')
  assert.equal(fs.readFileSync(s.file,'utf8'),mixed)
})
test('mentor • source, rule or candidate changes invalidate preview and saved evidence',async t=>{
  const s=await setup(t)
  const token=await s.preview()
  fs.appendFileSync(s.rules,'\n')
  await assert.rejects(s.doOp('apply',{previewId:token.previewId}))
  fs.writeFileSync(s.rules,pro)
  const saved=await s.apply()
  for(const f of [s.rules,s.file,saved.file,path.join(saved.directory,'source.kicad_pro')]){
    const original=fs.readFileSync(f)
    fs.appendFileSync(f,' ')
    const ref={revisionId:saved.revisionId}
    assert.equal((await s.doOp('inspect')).revisions[0].status,'stale')
    assert.equal((await s.doOp('report',ref)).status,'stale')
    await assert.rejects(s.doOp('undo',ref))
    await assert.rejects(s.doOp('verify',ref))
    fs.writeFileSync(f,original)
  }
})
test('mentor • simulated missing CLI, DRC failure, incomplete evidence and successful retry remain distinct',async t=>{
  const results=[
    {status:'pending',message:'缺少工具'},
    {status:'failed',message:'违规',drcCount:1,unconnected:0},
    {status:'passed',drcCount:0,unconnected:0},
    {status:'passed',drcCount:0,unconnected:0,toolVersion:'10.0.8',readback:true}]
  let runs=0
  const s=await setup(t,{mentorVerifier:async({file})=>{
    assert.notEqual(file,saved.file)
    assert.deepEqual(fs.readFileSync(file),fs.readFileSync(saved.file))
    return {...results[runs++],pcbHash:sha256(fs.readFileSync(file))}
  }})
  const saved=await s.apply(),ref={revisionId:saved.revisionId}
  let previous='pending'
  for(const expected of ['pending','failed','failed','passed']){
    await s.restart()
    const reopened=(await s.doOp('inspect')).revisions[0]
    assert.equal(reopened.status,previous)
    assert.equal(reopened.revisionId,ref.revisionId)
    assert.equal((await s.doOp('verify',ref)).status,expected)
    assert.equal((await s.doOp('inspect')).revisions[0].status,expected)
    previous=expected
  }
  const report=await s.doOp('report',ref)
  assert.equal(report.checks.length,4)
  assert.equal(report.native.hash,report.hash)
  assert.equal(runs,4)
  assert.equal(fs.readFileSync(s.file,'utf8'),mixed)
})
test('mentor • a verifier that changes its disposable board cannot overwrite or certify the saved copy',async t=>{
  const s=await setup(t,{mentorVerifier:async({file})=>{
    fs.appendFileSync(file,' ')
    return {status:'passed',toolVersion:'10.0',readback:true,drcCount:0,unconnected:0}
  }})
  const saved=await s.apply(),bytes=fs.readFileSync(saved.file)
  assert.equal((await s.doOp('verify',{revisionId:saved.revisionId})).status,'failed')
  assert.deepEqual(fs.readFileSync(saved.file),bytes)
  assert.equal(fs.readFileSync(s.file,'utf8'),mixed)
})
