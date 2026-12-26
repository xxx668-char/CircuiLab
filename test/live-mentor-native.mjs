// Host-only acceptance. Supply a local, generated USB-C benchmark project:
// node test/live-mentor-native.mjs tmp/benchmarks/combined-XXXXXX/usb-c-power/board
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import {execFile} from 'node:child_process'
import {promisify} from 'node:util'
import {parseBoardText,records} from '../core/eda/board-loader.js'
import {edaStatus} from '../core/eda/jlc-bridge.js'
import {transformEpcb,sha256} from '../core/eda/modular-edit.js'
import {atomicWrite,safeCleanup,workspaceFile} from '../core/runtime/project-store.js'
import {startServer} from '../server/index.js'
import {copyDigest} from '../server/mentor-context.js'

const source=workspaceFile(path.resolve('tmp/benchmarks'),path.resolve(process.argv[2]||''))
assert.equal(path.basename(source),'board')
assert.equal(path.basename(path.dirname(source)),'usb-c-power')
const sourceDigest=copyDigest(source)
const tool=edaStatus()
assert.ok(tool.available&&tool.headless&&!tool.fallbackToVisible,'请安装支持无界面检查的嘉立创 CLI')
const dir=fs.mkdtempSync(path.resolve('tmp/mentor-jlc-'))
const sample=path.join(dir,'sample'),file=path.join(sample,'pcb','PCB1.epcb2')
let server
async function sessions(){
  const env={...process.env,TEMP:dir,TMP:dir,TMPDIR:dir}
  delete env.ELECTRON_RUN_AS_NODE
  const {stdout}=await promisify(execFile)(tool.exe,['session','list'],{windowsHide:true,timeout:20000,env})
  const {ok,value}=JSON.parse(stdout)
  assert.ok(ok&&Array.isArray(value))
  return value
}
function stop(){
  if(!server)return
  server.closeAllConnections()
  return new Promise(resolve=>server.close(resolve))
}
const options={dataDir:path.join(dir,'data'),projectsRoot:path.join(dir,'projects'),headless:true}
let url
async function post(route,body){
  const r=await fetch(url+'/api/'+route,{method:'POST',headers:{'content-type':'application/json'},
    body:JSON.stringify(body),signal:AbortSignal.timeout(170000)})
  const response=await r.json()
  assert.ok(r.ok,response.error)
  return response
}
try{
  fs.cpSync(source,sample,{recursive:true,filter:f=>!fs.lstatSync(f).isSymbolicLink()})
  const clean=fs.readFileSync(file,'utf8')
  const tracks=parseBoardText(clean,file).tracks.filter(t=>t.net==='CC1'&&!t.locked)
  const trial=tracks.find(t=>t.layer==='BOTTOM'&&Math.abs(t.width-.15)<.001)
  const sibling=tracks.find(t=>t.index!==trial?.index)
  assert.ok(trial&&sibling&&tracks.length>=3,'需要含多段 CC1 的四层 USB-C 试验板')
  const narrow=transformEpcb(clean,r=>{
    if(r.index===trial.index)return {...r.data,width:.1/.0254}
    if(r.index===sibling.index)return {...r.data,locked:true}
  })
  atomicWrite(file,narrow)
  const original=copyDigest(sample)
  ;({server,url}=await startServer(options))
  const board=await post('boards/open',{path:path.join(sample,'Circuit.eprj3')})
  const lesson=(op,args={})=>post('mentor/'+op,{projectId:board.projectId,...args})
  const {findings,sourceHash}=await lesson('inspect')
  assert.equal(sourceHash,sha256(narrow))
  const item=findings.find(f=>f.kind==='width'&&f.target.recordIndex===trial.index)
  assert.ok(item?.repairable,item?.blockedReason)
  assert.equal(item.actual,.1)
  const preview=await lesson('preview',{findingId:item.id,sourceHash})
  assert.equal(preview.changes.length,1)
  const saved=await lesson('apply',{previewId:preview.previewId})
  assert.equal(saved.status,'pending')
  const {revisionId}=saved
  const fixed=fs.readFileSync(saved.file,'utf8')
  const before=records(narrow),after=records(fixed)
  const originalSegment=before.find(r=>r.index===trial.index)
  const resultSegment=after.find(r=>r.index===trial.index)
  assert.ok(Math.abs(resultSegment.data.width*.0254-.15)<1e-7)
  originalSegment.data.width=resultSegment.data.width
  assert.deepEqual(after,before,'改动应仅限于指定线段的线宽')
  await stop()
  ;({server,url}=await startServer(options))
  const [reopened]=(await lesson('inspect')).revisions
  assert.equal(reopened.status,'pending')
  assert.equal(reopened.revisionId,revisionId)
  const prior=new Set((await sessions()).map(s=>s.sessionId??s.id))
  const verified=await lesson('verify',{revisionId})
  const created=(await sessions()).filter(s=>!prior.has(s.sessionId??s.id))
  assert.ok(created.every(s=>s.status==='closed'&&s.headless===true),'检查会话未关闭或误用了前台')
  assert.equal(verified.status,'passed',verified.message)
  const report=await lesson('report',{revisionId})
  assert.equal(report.native.pcbHash,sha256(fixed))
  assert.equal(report.native.readback,true)
  assert.equal(report.native.drcCount,0)
  assert.equal(report.native.unconnected,0)
  assert.equal(report.manufacturing,'not_run')
  assert.equal(report.hardware,'not_run')
  assert.equal(sha256(fs.readFileSync(saved.file)),sha256(fixed))
  assert.equal(copyDigest(sample),original)
  assert.equal((await lesson('undo',{revisionId})).status,'undone')
  assert.equal(fs.readFileSync(saved.file,'utf8'),narrow)
  assert.equal(copyDigest(source),sourceDigest)
  console.log(JSON.stringify({test:'mentor-jlc',fixture:'usb-c-power',widthMm:[.1,.15],
    changed:1,net:'CC1',sameNetPreserved:tracks.length-1,lockedPreserved:true,restarted:true,
    ...report.native,sourceUnchanged:true,undo:true,createdSessions:created.length,remaining:0}))
}finally{
  await stop()
  safeCleanup(dir)
}
