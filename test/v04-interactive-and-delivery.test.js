import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import {startServer} from '../server/index.js'
import {parseKicad} from '../core/eda/board-loader.js'
import {sha256} from '../core/eda/modular-edit.js'
import {diffBoards,listProjectRevisions,resolveRevisionFile} from '../core/eda/revision-diff.js'
import {runDfmCheck,renderAssemblySvg} from '../core/eda/manufacture.js'
import {decodeJlcText,readManufactureData,exportJlcManufactureFiles} from '../core/eda/jlc-bridge.js'
import {safeCleanup} from '../core/runtime/project-store.js'
import {pcbTestReply} from './fixtures/pcb-agent-model.mjs'

const chip=(ref,x)=>'(footprint "R_0603" (at '+x+' 6)(layer "F.Cu")(property "Reference" "'+ref+'")(property "Value" "1k")'+
  '(pad "1" smd rect (at 0 0)(size 1 1)(layers "F.Cu")(net 1)))'
const text='(kicad_pcb (net 1 "N")(net 2 "GND")(gr_rect (start 0 0)(end 30 20)(layer "Edge.Cuts"))'+
  chip('R1',4)+chip('R2',16)+'(segment (start 4 12)(end 25 12)(layer "F.Cu")(width 0.2)(net 1)))'
const temp=t=>{
  fs.mkdirSync('tmp/verify-v04',{recursive:true})
  const dir=fs.mkdtempSync(path.resolve('tmp/verify-v04/unit-'))
  t.after(()=>safeCleanup(dir))
  return dir
}
async function client(t,dataDir=temp(t),extra={}){
  const {server,url}=await startServer({dataDir,projectsRoot:path.join(dataDir,'projects'),headless:true,...extra})
  t.after(()=>{server.closeAllConnections();server.close()})
  const api=async(route,body,status=200)=>{
    const res=await fetch(url+'/api/'+route,body?{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)}:{})
    const json=await res.json()
    assert.equal(res.status,status,json.error||route)
    return json
  }
  return {api,url}
}
const open=api=>api('boards/open',{name:'demo.kicad_pcb',text})

test('diff normalizes coordinates and pairs equal tracks before matching widths',()=>{
  const b=parseKicad(text),track=b.tracks[0]
  b.vias.push({net:'N',x:9,y:9,w:.6,drill:.3})
  b.tracks.push({...track,width:.3},{...track,net:'GND'})
  const a=structuredClone(b)
  Object.assign(a.components[0],{x:5.00001,y:4,angle:90})
  a.components[1].ref='R3'
  a.tracks=[{...track,width:.3,x1:25.0002,x2:4},{...track,width:.32},{...track,layer:'BOTTOM'}]
  a.vias[0].x++
  const d=diffBoards(b,a)
  assert.deepEqual(d.summary,{movedCount:1,addedComponents:1,removedComponents:1,addedTracks:1,removedTracks:1,
    changedTracks:1,addedVias:1,removedVias:1})
  assert.deepEqual(d.movedComponents,[{ref:'R1',from:{x:4,y:6,angle:0},to:{x:5,y:4,angle:90},dxMm:1,dyMm:-2,dAngle:90}])
  assert.equal(d.changedTracks[0].from.width,.2)
  assert.equal(d.changedTracks[0].to.width,.32)
})

test('manual move, collision and edge rejection, revision diff, forward rollback, reopen and SHA verification',async t=>{
  const dataDir=temp(t),{api}=await client(t,dataDir)
  const {projectId,workspaceDir:dir,id:boardId}=await open(api)
  const route='projects/'+projectId+'/',edit='boards/edit-component'
  const action={projectId,boardId,ref:'R1',dxMm:2,dyMm:1,rotateDeg:90}
  const moved=await api(edit,action)
  assert.equal(moved.revision,1)
  assert.equal(moved.revisionId,'rev-001')
  assert.deepEqual(moved.diff.movedComponents[0].to,{x:6,y:7,angle:-90})
  const history=await api(route+'conversation')
  assert.equal(history[0].role,'assistant')
  assert.equal(history[0].revision,1)
  assert.match(history[0].content,/R1/)
  assert.ok(history[0].taskId&&history[0].time)
  const snapshot=()=>fs.readdirSync(dir,{recursive:true}).map(n=>{
    const f=path.join(dir,n)
    return [n,fs.statSync(f).isFile()?sha256(fs.readFileSync(f)):null]
  })
  const prior=snapshot()
  assert.match((await api(edit,{...action,dxMm:10,dyMm:-1},400)).error,/碰撞/)
  assert.match((await api(edit,{...action,dxMm:-5.5},400)).error,/板边/)
  assert.deepEqual(snapshot(),prior)
  assert.match((await api(edit,{boardId:'large-150',ref:'R1'},400)).error,/压力测试板/)
  assert.deepEqual((await api(route+'revisions')).map(r=>r.id),['rev-000','rev-001'])
  for(const query of ['','?from=rev-000&to=rev-001'])assert.deepEqual(await api(route+'diff'+query),moved.diff)
  await api(route+'rollback',{targetRevision:'../rev-000'},400)
  const second=(await client(t,dataDir)).api
  assert.equal((await second('boards/open',{projectId})).components[0].x,6)
  const rollback=await second(route+'rollback',{targetRevision:'rev-000'})
  assert.equal(rollback.revisionId,'rev-002')
  assert.equal(rollback.rolledBackTo,'rev-000')
  assert.equal(rollback.artifact.sha256,sha256(text))
  assert.equal(fs.readFileSync(rollback.artifact.file,'utf8'),text)
  assert.equal(sha256(fs.readFileSync(moved.artifact.file)),moved.artifact.sha256)
  assert.equal((await second('boards/open',{projectId})).components[0].x,4)
  assert.equal((await second(route+'conversation')).at(-1).revision,2)
  fs.appendFileSync(rollback.artifact.file,' ')
  assert.match((await second('boards/open',{projectId},400)).error,/校验失败/)
  await second(route+'export',{includeNativeGerber:false},400)
})
test('Copilot uses the newest manual edit and reserves another revision after a read-only task',async t=>{
  const {api,url}=await client(t)
  const {projectId,workspaceDir}=await open(api)
  const edit=()=>api('boards/edit-component',{projectId,ref:'R1',dxMm:1})
  const first=await edit()
  const task=await api('tasks',{mode:'read',prompt:'检查',continueInWorkspace:true,projectId,requireApproval:true},202)
  assert.equal(task.boardId,first.board.id)
  assert.equal(task.revision,2)
  await api('boards/edit-component',{projectId,ref:'R1',dyMm:1},400)
  await api('tasks/'+task.id+'/approve',{})
  await (await fetch(url+'/api/tasks/'+task.id+'/stream')).text()
  assert.equal((await api('tasks/'+task.id)).status,'completed')
  fs.writeFileSync(path.join(workspaceDir,'revisions/rev-002/check.kicad_pcb'),text)
  assert.equal((await edit()).revisionId,'rev-003')
  assert.deepEqual(listProjectRevisions(workspaceDir).map(r=>r.revision),[0,1,3])
  assert.equal((await api('boards/open',{projectId})).components[0].x,6)
})
test('Copilot edits start from the SHA-256 of the last manual edit or rollback',async t=>{
  const {api,url}=await client(t,temp(t),{verifyNative:async()=>({passed:true,drcCount:0,ratlineCount:0})})
  const {projectId}=await open(api),route='projects/'+projectId+'/'
  const peer=http.createServer(async(req,res)=>{
    const result=await pcbTestReply(req,'N',.3)
    res.setHeader('Content-Type','application/json')
    res.end(JSON.stringify({choices:[{message:{tool_calls:[{function:{arguments:JSON.stringify(result)}}]}}]}))
  })
  await new Promise(resolve=>peer.listen(0,'127.0.0.1',resolve))
  t.after(()=>{peer.closeAllConnections();peer.close()})
  async function patch(source){
    const task=await api('tasks',{mode:'edit',prompt:'调整 N',continueInWorkspace:true,projectId,
      provider:'custom',baseUrl:'http://127.0.0.1:'+peer.address().port+'/v1',model:'gpt-6.3-astra'},202)
    await (await fetch(url+'/api/tasks/'+task.id+'/stream',{signal:AbortSignal.timeout(10000)})).text()
    const done=await api('tasks/'+task.id)
    assert.equal(done.status,'completed',done.error)
    assert.equal(done.result.artifact.before,source.artifact.sha256)
    const board=await api('boards/open',{projectId})
    assert.equal(board.components[0].x,source.board.components[0].x)
    assert.equal(board.tracks[0].width,.3)
  }
  await patch(await api('boards/edit-component',{projectId,ref:'R1',dxMm:2}))
  const restored=await api(route+'rollback',{targetRevision:'rev-000'})
  assert.equal(restored.revision,3)
  await patch(restored)
  assert.deepEqual((await api(route+'revisions')).map(r=>r.revision),[0,1,2,3,4])
})
test('EPCB2 edits are isolated and rollback restores original bytes',async t=>{
  const {api}=await client(t)
  const source=[['POLY','outline',{layerId:11,path:[0,0,'L',1200,0,1200,-800,0,-800,0,0]}],
    ['COMPONENT','J1',{x:200,y:-400,layerId:1}],['COMPONENT','J2',{x:1000,y:-400,layerId:1}]]
    .map(([type,id,d])=>JSON.stringify({type,id})+'||'+JSON.stringify(d)).join('|\n')
  const {projectId,workspaceDir}=await api('boards/open',{name:'pcb.epcb2',text:source})
  const result=await api('boards/edit-component',{projectId,ref:'J1',dxMm:1,rotateDeg:90})
  assert.equal(result.diff.movedComponents[0].dxMm,1)
  assert.equal(path.extname(result.artifact.file),'.epcb2')
  const restored=await api('projects/'+projectId+'/rollback',{targetRevision:'rev-000'})
  assert.equal(restored.artifact.sha256,sha256(source))
  assert.equal(resolveRevisionFile(workspaceDir,'rev-001').sha256,result.artifact.sha256)
})

test('DFM checks trace, spacing, via, outline and BOM tiers with passive substitutions',()=>{
  const board=parseKicad(text)
  const trace=board.tracks[0]
  trace.width=.12
  board.tracks.push({...trace,net:'GND',y1:12.2,y2:12.2})
  board.vias.push({x:.4,y:3,drill:.18,w:.4})
  board.components.push({...board.components[0],ref:'U1',value:'STM32F103C8T6'}, {...board.components[1],ref:'C1',value:'0.1uF',footprint:'C_0603'})
  const d=runDfmCheck(board,{bom:[{ref:'R1',part:'C21190'},{ref:'R2',part:'C99999'},{ref:'U1',part:'C8734'}]})
  assert.equal(d.passed,false)
  assert.ok(d.score>=0&&d.score<100)
  for(const id of ['traceWidth','clearance','viaDrill','annularRing','edgeClearance','collision'])
    assert.equal(d.checks.find(c=>c.id===id).status,'fail',id)
  const b=d.bomAnalysis
  assert.deepEqual([b.basicCount,b.extendedCount,b.unassignedCount],[1,2,1])
  assert.match(b.items[1].suggestion,/C21190/)
  assert.match(b.items[2].suggestion,/扩展库/)
  assert.match(b.items[3].suggestion,/C14663/)
  board.components[0].ref='R<&"'
  assert.match(renderAssemblySvg(board),/R&lt;&amp;&quot;/)
})
test('DFM threshold equality and estimated outline',()=>{
  const b=parseKicad(text)
  b.tracks[0].width=.127
  b.tracks.push({...b.tracks[0],y1:12.254,y2:12.254,net:'GND'})
  b.vias=[{x:.58,y:5,diam:.56,drill:.3}]
  const result=runDfmCheck(b)
  assert.equal(result.passed,true)
  assert.equal(result.summary.warn,3)
  b.estimatedBounds=true
  b.vias[0].x=0
  assert.equal(runDfmCheck(b).passed,true)
})

test('local manufacturing pack, SHA-256 manifest, active CPL, BOM enrichment and newest-first history',async t=>{
  const {api}=await client(t)
  const {projectId,workspaceDir}=await open(api),route='projects/'+projectId+'/'
  fs.writeFileSync(path.join(workspaceDir,'agent/bom.json'),JSON.stringify([{ref:'R1,R2',part:'C21190'}]))
  await api('boards/edit-component',{projectId,ref:'R1',dxMm:2,dyMm:1,rotateDeg:90})
  const {verification,revision,...dfm}=await api(route+'dfm',{})
  assert.equal(dfm.bomAnalysis.basicCount,2)
  assert.equal(dfm.bomAnalysis.items[0].qty,2)
  assert.deepEqual(await api(route+'exports'),[])
  const pack=await api(route+'export',{includeNativeGerber:false})
  assert.equal(pack.exportDir,path.join(workspaceDir,'exports',pack.packId))
  assert.match(pack.packId,/^pack-\d+-\w+$/)
  assert.equal(pack.nativeGerber,false)
  const read=n=>fs.readFileSync(path.join(pack.exportDir,n))
  const manifest=JSON.parse(read('manifest.json'))
  assert.equal(manifest.revision,revision)
  assert.equal(verification.manufacturing.status,'passed')
  assert.equal(pack.verification.manufacturing.packId,pack.packId)
  assert.equal(sha256(read('manifest.json')),pack.manifestSha256)
  assert.deepEqual(manifest.dfmSummary,dfm.summary)
  assert.deepEqual(JSON.parse(read('DFM_Report.json')),dfm)
  assert.match(read('DFM_Report.md').toString(),/DFM/)
  assert.match(read('BOM_JLCPCB.csv').toString(),/^\uFEFFComment,Designator,Footprint,LCSC Part #\r\n1k,"R1,R2",R_0603,C21190/)
  assert.match(read('CPL_JLCPCB.csv').toString(),/R1,1k,R_0603,6,13,90,Top/)
  assert.match(read('Assembly_Top.svg').toString(),/data-ref="R1"/)
  assert.deepEqual(manifest.files,pack.files)
  assert.equal(pack.files.length,5)
  for(const {name,size,sha256:hash} of manifest.files){
    assert.equal(read(name).length,size)
    assert.equal(sha256(read(name)),hash)
  }
  const second=await api(route+'export',{})
  assert.equal(second.nativeGerber,false)
  assert.ok(second.nativeNote)
  assert.deepEqual((await api(route+'exports')).map(p=>p.packId),[second.packId,pack.packId])
})
test('workspace junctions cannot redirect revision reads or pack writes',async t=>{
  const {api}=await client(t)
  const {workspaceDir,projectId}=await open(api)
  const other=temp(t)
  fs.symlinkSync(other,path.join(workspaceDir,'exports'),'junction')
  await api('projects/'+projectId+'/export',{includeNativeGerber:false},400)
  assert.deepEqual(fs.readdirSync(other),[])
  fs.symlinkSync(other,path.join(workspaceDir,'revisions/rev-001'),'junction')
  assert.throws(()=>listProjectRevisions(workspaceDir),/链接/)
})
test('offline headless payload preserves binary chunks, UTF-16LE tabs and UTF-8 BOM',async t=>{
  const bytes=Buffer.alloc(300001,0xfa),s='位号\t封装\r\nR1\t0603'
  const file=new File([Buffer.from('\uFEFF'+s,'utf16le')],'BOM.csv')
  const data=await readManufactureData({
    dmt_Board:{getAllBoardsInfo:async()=>[{pcb:{uuid:'test'}}]},
    dmt_EditorControl:{openDocument:async id=>id,waitForDocumentReady:async(id,ms)=>id==='test'&&ms===25000},
    pcb_ManufactureData:{
      getGerberFile:async(...args)=>{assert.deepEqual(args,['Gerber',false,'mm']);return new File([bytes],'g.zip')},
      getPickAndPlaceFile:async(...args)=>{assert.deepEqual(args,['PickAndPlace','csv','mm']);return file},
      getBomFile:async(...args)=>{assert.deepEqual(args,['BOM','csv']);return file}
    }
  })
  assert.deepEqual(Buffer.from(data.gerberBase64,'base64'),bytes)
  for(const encoded of [data.bomBase64,data.pnpBase64])assert.equal(decodeJlcText(Buffer.from(encoded,'base64')),s)
  assert.equal(decodeJlcText(Buffer.from('\uFEFF'+s)),s)
  const dir=temp(t)
  await assert.rejects(exportJlcManufactureFiles(dir,path.join(dir,'exports/pack-invalid')),/工程清单/)
})
