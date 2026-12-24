// Explicit host test. Local model fixture, native catalog, real background JLCEDA.
// Only the throwaway fixture changes. Never approve edits in a user's project.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import http from 'node:http'
import {setTimeout as delay} from 'node:timers/promises'
import {cases} from '../benchmarks/boards.mjs'
import {lookupCatalog} from '../core/eda/jlc-bridge.js'
import {startServer} from '../server/index.js'
import {parseBoardText} from '../core/eda/board-loader.js'
import {digest,member,sheet} from '../core/eda/auto-board/native.js'

const choice=process.argv[2]
if(choice==='interrupt')assert.ok(process.send,'Use live-rc2-interrupt.mjs')
assert.ok(['accept','decline','interrupt'].includes(choice))
const root=fs.mkdtempSync(path.resolve('tmp','rc2-change-'))
process.env.TMP=process.env.TEMP=process.env.TMPDIR=root
const design=structuredClone(cases.find(c=>c.id==='usb-c-power').design)
const catalog=process.argv[3]?JSON.parse(fs.readFileSync(process.argv[3])):await lookupCatalog(design.parts.map(p=>p.part),{dataDir:root})
fs.writeFileSync(path.join(root,'catalog.json'),JSON.stringify(catalog))
for(const part of design.parts)for(const pin of catalog.find(c=>c.part===part.part).pins)
  part.pins[pin.pinNumber]??=''
let calls=0,proposed=false
const model=http.createServer(async(req,res)=>{
  for await(const _ of req){}
  const spec=structuredClone(design)
  if(proposed)spec.parts.find(p=>p.ref==='J2').pins={1:'GND',2:'3V3'}
  const value=++calls%2?{summary:'选型',queries:[...new Set(spec.parts.map(p=>p.part))]}:{summary:'逐脚核对',design:spec}
  res.setHeader('Content-Type','application/json')
  res.end(JSON.stringify({choices:[{message:{content:JSON.stringify(value)}}]}))
})
await new Promise(resolve=>model.listen(0,'127.0.0.1',resolve))
const {server,url}=await startServer({dataDir:root,projectsRoot:path.join(root,'projects'),headless:true,lookup:async()=>catalog})
const api=async(route,body,status=200)=>{
  const r=await fetch(url+'/api/tasks'+route,body?{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)}:{})
  const data=await r.json()
  assert.equal(r.status,status,data.error)
  return data
}
let id
try{
  const job=await api('',{mode:'design',target:'jlc',prompt:'设计四层 USB-C 供电稳压板，J2 输出 3.3V',
    model:'offline-change-fixture',provider:'relay',baseUrl:'http://127.0.0.1:'+model.address().port+'/v1',
    webResearch:false,layoutPolicy:'quality',layers:4,requireApproval:false},202)
  id='/'+job.id
  async function waitFor(fn){
    let last
    const end=Date.now()+480000
    while(Date.now()<end){
      const task=await api(id)
      const step=task.status+' '+(task.steps.findLast(s=>s.status==='active')?.label||task.steps.at(-1)?.label||'')
      if(last!==step){console.log(step);last=step}
      if(fn(task))return task
      if(['failed','cancelled','completed','awaiting_approval'].includes(task.status))throw Error(task.error||task.amendment||step)
      await delay(120)
    }
    throw Error('task timeout '+last)
  }
  await waitFor(t=>t.canPause&&t.status==='running'&&t.steps.some(s=>s.node==='sheet'&&s.status==='active'))
  await api(id+'/pause',{})
  await waitFor(t=>t.status==='paused')
  const persisted=JSON.parse(fs.readFileSync(path.join(root,'tasks.json'))).find(t=>t.id===job.id)
  const revision=path.join(persisted.workspaceDir,'revisions','rev-001')
  const original=digest(fs.readFileSync(path.join(revision,'board',sheet)))
  proposed=true
  await api(id+'/approve',{note:'仅对调 J2 的两个引脚，1 接 GND，2 接 3V3'})
  const {changeReview:r}=await waitFor(t=>!!t.changeReview)
  assert.ok(r.reversible&&r.diff.some(d=>d.target==='J2.1'))
  assert.equal(digest(fs.readFileSync(path.join(revision,'board',sheet))),original)
  if(choice==='interrupt'){
    assert.ok(persisted.layoutSeal)
    // Simulate process loss while waiting for a decision, after the native
    // transfer session is closed. Resume must not apply the pending change.
    process.send?.({root,original,calls,job:job.id})
    await new Promise(()=>{})
  }
  await api(id+'/approve',{changeHash:r.hash,decline:choice==='decline'})
  const done=await waitFor(t=>t.status==='completed')
  assert.equal(done.result.verified,true)
  const report=done.result.report
  assert.deepEqual([report.ercErrorCount,report.drcCount,report.ratlineCount,report.geometry.opens,report.readback],[0,0,0,0,true])
  const board=parseBoardText(fs.readFileSync(path.join(revision,'board',member),'utf8'),member)
  const pad=board.pads.find(p=>p.ref==='J2'&&String(p.num)==='1')
  assert.equal(pad.net,choice==='accept'?'GND':'3V3')
  const drafts=fs.readdirSync(revision).filter(n=>n.startsWith('draft-'))
  assert.equal(drafts.length,choice==='accept'?1:0)
  assert.equal(digest(fs.readFileSync(path.join(revision,drafts[0]||'','board',sheet))),original)
  console.log(JSON.stringify({choice,calls,mockModel:true,terminal:pad.net,archived:drafts.length,originalIntact:true,erc:0,drc:0,ratlines:0,opens:0,readback:true}))
}finally{
  if(id)await api(id+'/cancel',{}).catch(()=>{})
  model.closeAllConnections();model.close()
  server.closeAllConnections();server.close()
}
