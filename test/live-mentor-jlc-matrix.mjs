// Native, opt-in. Run against a generated opamp-acquisition/board under tmp/benchmarks.
// Each case edits only a disposable project clone. No model or external user board.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import {execFile} from 'node:child_process'
import {promisify} from 'node:util'
import {parseEpcb2,records} from '../core/eda/board-loader.js'
import {edaStatus,runNativeJlcDrc} from '../core/eda/jlc-bridge.js'
import {transformEpcb,sha256} from '../core/eda/modular-edit.js'
import {inspectMentor,MENTOR_RULES_VERSION} from '../core/eda/mentor-engine.js'
import {atomicWrite,safeCleanup,workspaceFile} from '../core/runtime/project-store.js'
import {startServer} from '../server/index.js'
import {copyDigest,mentorContext} from '../server/mentor-context.js'
import {clearance} from '../web/js/geometry.js'

const source=workspaceFile(path.resolve('tmp/benchmarks'),path.resolve(process.argv[2]||''))
assert.equal(path.basename(source),'board')
assert.equal(path.basename(path.dirname(source)),'opamp-acquisition')
const sourceDigest=copyDigest(source)
const tool=edaStatus()
assert.ok(tool.available&&tool.headless&&!tool.fallbackToVisible)
const dir=fs.mkdtempSync(path.resolve('tmp/mentor-jlc-test-'))
const options={dataDir:path.join(dir,'data'),projectsRoot:path.join(dir,'projects'),headless:true}
let runtime
const mil=mm=>+(mm/.0254).toFixed(4)
const rounded=n=>+n.toFixed(5)
const close=(x,y)=>Math.abs(x-y)<.0001
const cases=['width','clearance','edge','via','collision','decoupling','reroute']
async function sessions(){
  const env={...process.env,TEMP:dir,TMP:dir,TMPDIR:dir}
  delete env.ELECTRON_RUN_AS_NODE
  const {stdout}=await promisify(execFile)(tool.exe,['session','list'],{windowsHide:true,timeout:20000,env})
  const {ok,value}=JSON.parse(stdout)
  assert.ok(ok&&Array.isArray(value))
  return value
}
async function stop(){
  if(!runtime)return
  runtime.server.closeAllConnections()
  await new Promise(resolve=>runtime.server.close(resolve))
  runtime=null
}
async function post(route,body){
  const r=await fetch(runtime.url+'/api/'+route,{method:'POST',headers:{'content-type':'application/json'},
    body:JSON.stringify(body),signal:AbortSignal.timeout(body.repour?320000:170000)})
  const response=await r.json()
  assert.ok(r.ok,response.error)
  return response
}

// Identify the three straight input segments by their anchors. Reject unexpected
// benchmark geometry rather than silently editing an unrelated record.
function fixture(kind,text,b){
  const rows=records(text),patch=new Map()
  const edit=(i,d)=>patch.set(i,{...rows.find(r=>r.index===i).data,...d})
  const input=b.tracks.filter(t=>t.net==='IN'&&t.layer==='TOP')
  const mid=input.find(t=>close(t.x1,6.8)&&close(t.x2,22)&&close(t.y1,8)&&close(t.y2,8))
  const left=input.find(t=>close(t.x2,6.8)&&close(t.y2,8))
  const right=input.find(t=>close(t.x1,22)&&close(t.y1,8))
  const guard=input.find(t=>close(t.x1,2.73)&&close(t.x2,2.8))
  assert.ok(mid&&left&&right&&guard&&close(b.width,34)&&close(b.height,20),'Unexpected acquisition layout')
  edit(guard.index,{locked:true})
  const via=b.vias.find(v=>v.net==='3V3'&&close(v.x,14.6)&&close(v.y,14.8))
  assert.ok(via)
  const ref=kind==='collision'?'C1':kind==='decoupling'?'C2':null
  if(kind==='via')edit(via.index,{viaDiameter:mil(.42)})
  if(kind==='width')edit(mid.index,{width:mil(.10)})
  if(['edge','clearance','reroute'].includes(kind)){
    const y={edge:.28,clearance:8.39,reroute:9.65}[kind]
    const startX=mil(b.origin.x+(kind==='edge'?2.8:2.8+12-y))
    const endX=mil(b.origin.x+(kind==='reroute'?22:kind==='edge'?23:23+y-9))
    const startY=mil(-b.origin.y-y),endY=kind==='reroute'?mil(-b.origin.y-8):startY
    edit(left.index,{endX:startX,endY:startY})
    edit(mid.index,{startX,startY,endX,endY})
    edit(right.index,{startX:endX,startY:endY})
  }
  if(ref){
    const dy=mil(kind==='collision'?-.7:1.9)
    const component=b.components.find(c=>c.ref===ref)
    assert.ok(component&&!component.locked)
    if(kind==='decoupling')assert.equal(component.value,'100nF')
    for(const {type,index,id,data:d} of rows){
      if((type==='COMPONENT'&&id===component.id||type==='ATTR'&&d.parentId===component.id)&&Number.isFinite(d.x+d.y))
        edit(index,{y:d.y-dy})
    }
    for(const p of b.pads.filter(p=>p.ref===ref)){
      const attached=b.tracks.filter(t=>t.net===p.net&&close(t.x1,p.x)&&close(t.y1,p.y))
      assert.equal(attached.length,1)
      const {index}=attached[0]
      edit(index,{startY:rows.find(r=>r.index===index).data.startY-dy})
    }
  }
  return {ref,targetIndex:kind==='via'?via.index:mid.index,guard:guard.index,
    text:transformEpcb(text,r=>patch.get(r.index))}
}

function measure(b,kind){
  const input=b.tracks.filter(t=>t.net==='IN'&&t.layer==='TOP')
  switch(kind){
    case 'via':{
      const v=b.vias.find(v=>v.net==='3V3'&&close(v.x,14.6)&&close(v.y,14.8))
      return (v.w-v.drill)/2
    }
    case 'collision':{
      const [a,z]=['C1','R1'].map(ref=>b.components.find(c=>c.ref===ref))
      return Math.max(0,(a.h+z.h)/2-Math.abs(a.y-z.y))
    }
    case 'decoupling':{
      const [a,z]=['C2','U1'].map(ref=>b.pads.find(p=>p.ref===ref&&p.net==='3V3'))
      return Math.hypot(a.x-z.x,a.y-z.y)
    }
    case 'edge':return Math.min(...input.map(t=>Math.min(t.y1,t.y2)-t.width/2))
    case 'width':return Math.min(...input.map(t=>t.width))
    default:return Math.min(...input.flatMap(t=>b.pads.filter(p=>p.ref==='R2').map(p=>clearance(t,p))))
  }
}

async function exercise(kind){
  const sample=path.join(dir,kind),file=path.join(sample,'pcb','PCB1.epcb2')
  fs.cpSync(source,sample,{recursive:true,filter:f=>!fs.lstatSync(f).isSymbolicLink()})
  const text=fs.readFileSync(file,'utf8')
  const ctx=await mentorContext({row:{path:file}},{text,sha256:sha256(text),board:{revision:0},file,name:file},MENTOR_RULES_VERSION)
  const parse=t=>parseEpcb2(t,file,new Map(ctx.library))
  const injected=fixture(kind,text,parse(text))
  const raw=injected.text,before=parse(raw)
  atomicWrite(file,raw)
  const original=copyDigest(sample)
  const control=path.join(dir,kind+'-control')
  fs.cpSync(sample,control,{recursive:true})
  const previous=new Set((await sessions()).map(s=>s.sessionId??s.id))
  const initial=await runNativeJlcDrc(control,{dataDir:dir,signal:AbortSignal.timeout(150000)})
  assert.equal(copyDigest(control),original)
  console.error(kind,'initial DRC',initial.drcCount,'ratlines',initial.ratlineCount)
  assert.equal(initial.ratlineCount,0)
  const board=await post('boards/open',{path:path.join(sample,'Circuit.eprj3')})
  const mentor=(op,args={})=>post('mentor/'+op,{projectId:board.projectId,...args})
  const {findings,sourceHash}=await mentor('inspect')
  assert.equal(sourceHash,sha256(raw))
  const item=findings.find(f=>f.kind===kind&&(injected.ref?f.target.ref===injected.ref:f.target.recordIndex===injected.targetIndex))
  assert.ok(item?.repairable,item?.blockedReason)
  const preview=await mentor('preview',{findingId:item.id,sourceHash})
  const saved=await mentor('apply',{previewId:preview.previewId})
  assert.equal(saved.status,'pending')
  assert.deepEqual(saved.changes,preview.changes)
  const ref={revisionId:saved.revisionId}
  const candidate=fs.readFileSync(saved.file,'utf8'),after=parse(candidate)
  const beforeMm=rounded(measure(before,kind)),afterMm=rounded(measure(after,kind))
  assert.notEqual(beforeMm,afterMm)
  assert.ok(kind==='decoupling'||kind==='collision'?afterMm<=item.required:afterMm>=item.required)
  const pinMap=b=>b.pads.map(p=>[p.ref,p.num,p.layer,p.net])
  assert.deepEqual(pinMap(before),pinMap(after))
  assert.deepEqual(before.layers,after.layers)
  assert.deepEqual(before.outline,after.outline)
  const unchanged=b=>b.tracks.filter(t=>t.index===injected.guard||t.locked)
  assert.ok(unchanged(before).some(t=>t.locked))
  assert.deepEqual(unchanged(before),unchanged(after))
  assert.deepEqual(inspectMentor(candidate,file,ctx).findings.map(f=>f.kind),[])
  await stop()
  runtime=await startServer(options)
  const [reopened]=(await mentor('inspect')).revisions
  assert.equal(reopened.status,'pending')
  assert.equal(reopened.revisionId,ref.revisionId)
  assert.ok(reopened.canRepour)
  const verified=await mentor('verify',{...ref,repour:true})
  const created=(await sessions()).filter(s=>!previous.has(s.sessionId??s.id))
  assert.equal(verified.status,'passed',verified.message)
  assert.ok(created.length>=3&&created.every(s=>s.status==='closed'&&s.headless===true),'Unexpected session status')
  const report=await mentor('report',ref),n=report.native
  assert.equal(report.sourceHash,sourceHash)
  assert.equal(report.hash,n.pcbHash)
  assert.equal(report.copyHash,copyDigest(saved.directory))
  assert.equal(report.status,'passed')
  assert.equal(n.toolVersion,initial.edaVersion)
  assert.equal(n.ercWarningCount,0)
  assert.equal(n.repour.previousHash,sha256(candidate))
  assert.equal(n.repour.count,2)
  assert.equal(n.repour.saved,true)
  const actual=fs.readFileSync(saved.file,'utf8')
  const geometry=t=>records(t).filter(r=>r.type!=='POURED')
  assert.deepEqual(geometry(actual),geometry(candidate))
  assert.equal(n.pcbHash,sha256(actual))
  assert.equal(n.readback,true)
  assert.equal(n.drcCount,0)
  assert.equal(n.unconnected,0)
  assert.equal(n.erc,'passed')
  assert.equal(n.ercErrorCount,0)
  assert.equal(report.hardware,'not_run')
  assert.equal(sha256(fs.readFileSync(saved.file)),n.pcbHash)
  assert.equal((await mentor('undo',ref)).status,'undone')
  assert.equal(fs.readFileSync(saved.file,'utf8'),raw)
  assert.equal(copyDigest(sample),original)
  assert.equal(copyDigest(source),sourceDigest)
  console.log(JSON.stringify({test:'mentor-jlc',kind,sourceHash,initialDrc:initial.drcCount,
    initialUnconnected:initial.ratlineCount,beforeMm,afterMm,changes:preview.changes,...n,
    restarted:true,sourceUnchanged:true,undo:true,lockedPreserved:true,createdSessions:created.length,remaining:0}))
}
try{
  runtime=await startServer(options)
  const selected=process.argv.slice(3)
  let failures=0
  for(const kind of selected.length?selected:cases){
    assert.ok(cases.includes(kind))
    try{await exercise(kind)}catch(e){console.error(kind,e);failures++}
  }
  assert.equal(failures,0,'JLCEDA native repair cases failed')
}finally{
  await stop()
  safeCleanup(dir)
}
