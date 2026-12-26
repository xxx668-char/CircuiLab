// Real CLI, no model calls. Run with KICAD_CLI_PATH or a system KiCad CLI.
import fs from 'node:fs'
import path from 'node:path'
import assert from 'node:assert/strict'
import {startServer} from '../server/index.js'
import {safeCleanup} from '../core/runtime/project-store.js'
import {sha256} from '../core/eda/modular-edit.js'
import {kicadStatus,runKicadDrc} from '../core/eda/kicad-bridge.js'

assert.ok(kicadStatus().available,'KiCad CLI missing')
fs.mkdirSync('tmp',{recursive:true})
const dir=fs.mkdtempSync(path.resolve('tmp/ki-mentor-'))
const options={dataDir:path.join(dir,'data'),projectsRoot:path.join(dir,'projects'),headless:true}
let runtime
async function post(route,body){
  const res=await fetch(runtime.url+'/api/'+route,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)})
  const data=await res.json()
  assert.ok(res.ok,data.error)
  return data
}
async function stop(){
  if(!runtime)return
  runtime.server.closeAllConnections()
  await new Promise(resolve=>runtime.server.close(resolve))
  runtime=null
}
try{
  fs.cpSync('examples/circuilab-kicad-demo',path.join(dir,'inputs'),{recursive:true})
  const good=path.join(dir,'inputs','circuilab-demo-ok.kicad_pcb')
  const file=path.join(dir,'inputs','circuilab-demo-narrow.kicad_pcb')
  const original=sha256(fs.readFileSync(file))
  const before=await runKicadDrc(file)
  assert.equal(before.drcCount,1)
  assert.equal(before.groups[0].name,'track_width')
  assert.ok((await runKicadDrc(good)).passed)
  runtime=await startServer(options)
  const {projectId}=await post('boards/open',{path:file})
  const mentor=(op,args)=>post('mentor/'+op,{projectId,...args})
  const scan=await mentor('inspect')
  const {previewId}=await mentor('preview',{sourceHash:scan.sourceHash,findingId:scan.findings[0].id})
  const rev=await mentor('apply',{previewId})
  assert.equal(rev.status,'pending')
  const hash=sha256(fs.readFileSync(rev.file))
  const ref={revisionId:rev.revisionId}
  await stop()
  runtime=await startServer(options)
  assert.equal((await mentor('inspect')).revisions[0].revisionId,rev.revisionId)
  const result=await mentor('verify',ref)
  assert.equal(result.status,'passed',JSON.stringify(result.native))
  const report=await mentor('report',ref)
  assert.equal(report.native.pcbHash,hash)
  assert.equal(report.native.readback,true)
  assert.equal(report.native.minWidthMm,.127)
  assert.equal(report.local.after.minWidth,.15)
  assert.equal(sha256(fs.readFileSync(rev.file)),hash)
  assert.equal(sha256(fs.readFileSync(file)),original)
  assert.equal((await mentor('undo',ref)).status,'undone')
  assert.equal(sha256(fs.readFileSync(rev.file)),original)
  console.log(JSON.stringify({test:'mentor-kicad',originalDrc:before.drcCount,normalDrc:0,restarted:true,...report.native,undo:true,sourceUnchanged:true}))
}finally{await stop();safeCleanup(dir)}
