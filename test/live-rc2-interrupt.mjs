// Host only. Kill only our fixture service, never a desktop/EDA session.
import {fork} from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import {once} from 'node:events'
import {setTimeout as delay} from 'node:timers/promises'
import assert from 'node:assert/strict'
import {startServer} from '../server/index.js'
import {digest,member,sheet} from '../core/eda/auto-board/native.js'
import {parseBoardText} from '../core/eda/board-loader.js'

const child=fork(new URL('./live-rc2-change.mjs',import.meta.url),['interrupt',...process.argv.slice(2)],{windowsHide:true})
const exited=once(child,'exit')
const timer=setTimeout(()=>child.kill(),360000)
let data
try{
  ;[data]=await Promise.race([once(child,'message'),exited.then(()=>{throw Error('未能到达待确认状态')})])
}finally{
  clearTimeout(timer)
  child.kill()
  await exited
}
const {root,original,job,calls}=data
const projectsRoot=path.join(root,'projects')
const {server,url}=await startServer({dataDir:root,projectsRoot,headless:true})
async function api(route,body){
  const res=await fetch(url+'/api/tasks/'+route,body?{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)}:{})
  const row=await res.json()
  assert.ok(res.ok,row.error)
  return row
}
try{
  const old=await api(job)
  assert.ok(old.layoutSeal&&!old.changeReview)
  const fresh=await api(job+'/resume-layout',{})
  const end=Date.now()+360000
  let task
  do{
    await delay(250)
    task=await api(fresh.id)
    if(['failed','cancelled','awaiting_approval'].includes(task.status))throw Error(task.error||task.status)
  }while(task.status!=='completed'&&Date.now()<end)
  assert.equal(task.status,'completed')
  assert.equal(task.revision,2)
  const report=task.result.report
  assert.deepEqual([report.ercErrorCount,report.drcCount,report.ratlineCount,report.geometry.opens,report.readback],[0,0,0,0,true])
  const folder=path.join(task.workspaceDir,'revisions','rev-002','board')
  const pcb=parseBoardText(fs.readFileSync(path.join(folder,member),'utf8'),member)
  assert.equal(pcb.pads.find(p=>p.ref==='J2'&&String(p.num)==='1').net,'3V3')
  assert.equal(digest(fs.readFileSync(path.join(folder,sheet))),original)
  console.log(JSON.stringify({callsBefore:calls,originalIntact:true,pin:'3V3',revision:2,erc:0,drc:0,opens:0,ratlines:0,readback:true}))
}finally{
  server.closeAllConnections()
  server.close()
}
