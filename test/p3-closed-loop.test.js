import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import {partEvidence} from '../core/eda/auto-board/part-evidence.js'
import {checkLayout} from '../core/eda/auto-board/measure.js'
import {routeBoard} from '../core/eda/auto-board/router.js'
import {hashRoutingInputs,readRoutingCheckpoint,sealRoutingCheckpoint} from '../core/eda/auto-board/routing-checkpoint.js'
import {readCloudDevices,readNativeSchematicErc} from '../core/eda/jlc-bridge.js'
import {sha256} from '../core/eda/modular-edit.js'
import {recordManufacturingCheck} from '../core/eda/revision-proof.js'
import {safeCleanup} from '../core/runtime/project-store.js'
import {startServer} from '../server/index.js'

function tempDir(t){
  fs.mkdirSync('tmp',{recursive:true})
  const dir=fs.mkdtempSync(path.resolve('tmp/p3-loop-'))
  t.after(()=>safeCleanup(dir))
  return dir
}

test('P3 restores a completed net and routes only the remaining net after budget exhaustion',async t=>{
  const workspace=tempDir(t),revisionDir=path.join(workspace,'revisions','rev-001')
  const pad=(ref,x,y,net)=>({id:ref+'.1',ref,num:'1',x,y,w:.8,h:.8,layer:1,net})
  const pads=Object.fromEntries([
    pad('R1',-3,3,'A'),pad('R2',-1,3,'A'),
    pad('R3',-9,-3,'B'),pad('R4',9,-3,'B')
  ].map(p=>[p.id,p]))
  const model={width:24,height:16,holes:[],footprintHoles:[],paths:[],vias:[],plane:false,pads}
  const hashes=hashRoutingInputs({inputText:'routing input',rules:{width:24,height:16},pads})
  const identity={taskId:'p3-routing',projectId:'p3-board',revision:1}
  let saved
  await assert.rejects(routeBoard(model,{expandedLimit:20,onCheckpoint:snapshot=>{saved=snapshot}}),
    error=>error.diagnostics.failureCode==='SEARCH_BUDGET_EXCEEDED')
  assert.equal(saved.failure.code,'SEARCH_BUDGET_EXCEEDED')
  assert.deepEqual(saved.routedNets,['A'])
  assert.deepEqual(saved.remainingNets,['B'])
  assert.ok(saved.routedPaths.length&&saved.routedPaths.every(p=>p.net==='A'))
  assert.deepEqual(model.paths,[])
  const {sealHash}=sealRoutingCheckpoint({workspace,revisionDir,identity,...hashes,...saved})
  const {checkpoint}=readRoutingCheckpoint({workspace,revisionDir,identity,sealHash,expectedHashes:hashes})
  const visited=[]
  await routeBoard(model,{checkpoint,onNet:({net})=>visited.push(net)})
  assert.deepEqual(visited,['B'])
  assert.deepEqual(model.paths.filter(p=>p.net==='A'),checkpoint.routedPaths)
  assert.equal(checkLayout(model).errors.length,0)
})

function boardText(width=.25){
  return `(kicad_pcb (layers (0 "F.Cu" signal) (31 "B.Cu" signal))
    (net 1 "3V3") (gr_rect (start 0 0) (end 20 12) (layer "Edge.Cuts"))
    (footprint "C_0603" (layer "F.Cu") (at 6 6) (property "Reference" "C4")
      (pad "1" smd rect (at 0 0) (size .8 .8) (layers "F.Cu") (net 1)))
    (segment (start 6 6) (end 10 6) (width ${width}) (layer "F.Cu") (net 1)))`
}

test('P3 DFM and export bind manufacturing to the exact revision and invalidate it on changes',async t=>{
  const dir=tempDir(t)
  const {server,url}=await startServer({dataDir:dir,projectsRoot:path.join(dir,'projects'),headless:true,
    verifyNative:async()=>({passed:true,erc:'passed',drcCount:0,ratlineCount:0,edaVersion:'4.1.126'})})
  t.after(()=>{server.closeAllConnections();server.close()})
  async function post(route,body={}){
    const response=await fetch(url+'/api/'+route,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)})
    const data=await response.json()
    assert.ok(response.ok,JSON.stringify(data))
    return data
  }
  const base=await post('boards/open',{name:'p3.kicad_pcb',text:boardText()})
  const endpoint='projects/'+base.projectId+'/'
  const baseline=await post(endpoint+'dfm')
  assert.equal(baseline.revision,0)
  assert.equal(baseline.verification.manufacturing.status,'passed')
  assert.equal(baseline.verification.native.status,'not_run')
  assert.equal(baseline.verification.hardware.status,'not_run')
  const preview=await post(endpoint+'local-edit/preview',{plan:[{op:'move_component',ref:'C4',dxMm:.5,dyMm:0,rotateDeg:0}]})
  const revision=await post(endpoint+'local-edit/confirm',{approvalToken:preview.approvalToken})
  const proofFile=path.join(path.dirname(revision.artifact.file),'proof.json')
  assert.equal(revision.verification.manufacturing.status,'not_run')
  const dfm=await post(endpoint+'dfm')
  assert.deepEqual(dfm.verification.native,revision.verification.native)
  assert.deepEqual(dfm.verification.hardware,revision.verification.hardware)
  assert.equal(dfm.verification.manufacturing.status,'passed')
  assert.deepEqual(JSON.parse(fs.readFileSync(proofFile,'utf8')).verification,dfm.verification)
  const pack=await post(endpoint+'export',{includeNativeGerber:false,includeStep3D:false})
  assert.equal(pack.verification.manufacturing.packId,pack.packId)
  assert.equal(pack.verification.manufacturing.nativeGerber,false)
  assert.equal(pack.verification.manufacturing.step3D,false)
  const reportUrl=url+'/api/'+endpoint+'revisions/'+revision.revisionId+'/report'
  const bound=await (await fetch(reportUrl)).json()
  assert.equal(bound.valid,true)
  assert.deepEqual(bound.verification,pack.verification)
  fs.appendFileSync(revision.artifact.file,'\n')
  const modifiedHash=sha256(fs.readFileSync(revision.artifact.file))
  assert.throws(()=>recordManufacturingCheck(base.workspaceDir,revision.revision,modifiedHash,{passed:true,score:100}),/SHA-256/)
  const invalidated=await (await fetch(reportUrl)).json()
  assert.equal(invalidated.status,'invalidated')
  assert.equal(invalidated.verification.native.status,'invalidated')
  assert.equal(invalidated.verification.manufacturing.status,'invalidated')
  assert.equal(invalidated.verification.hardware.status,'not_run')

  const narrow=await post('boards/open',{name:'narrow.kicad_pcb',text:boardText(.1)})
  const fail=await post('projects/'+narrow.projectId+'/dfm')
  assert.equal(fail.verification.manufacturing.status,'failed')
  assert.equal(fail.verification.native.status,'not_run')
  assert.equal(fail.verification.hardware.status,'not_run')
})

test('P3 a failed confirmation leaves the source intact and a stale preview needs renewed approval',async t=>{
  const dir=tempDir(t)
  let passed=false
  const {server,url}=await startServer({dataDir:dir,projectsRoot:path.join(dir,'projects'),headless:true,
    verifyNative:async()=>({passed,erc:'passed',drcCount:passed?0:1,ratlineCount:0,edaVersion:'4.1.126'})})
  t.after(()=>{server.closeAllConnections();server.close()})
  const post=(route,body)=>fetch(url+'/api/'+route,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)})
  const source=boardText()
  const base=await (await post('boards/open',{name:'retry.kicad_pcb',text:source})).json()
  const file=path.join(base.workspaceDir,'board','source.kicad_pcb')
  const endpoint='projects/'+base.projectId+'/local-edit/'
  const plan=[{op:'move_component',ref:'C4',dxMm:.5,dyMm:0,rotateDeg:0}]
  const preview=async()=>(await post(endpoint+'preview',{plan})).json()
  const confirm=async({approvalToken})=>post(endpoint+'confirm',{approvalToken})
  const rejected=await confirm(await preview())
  assert.equal(rejected.status,422)
  const failure=await rejected.json()
  assert.equal(failure.accepted,false)
  assert.ok(fs.existsSync(path.join(failure.failedArchiveDir,'failure-report.json')))
  assert.equal(fs.readFileSync(file,'utf8'),source)
  const stale=await preview()
  passed=true
  const accepted=await confirm(await preview())
  assert.equal(accepted.status,200)
  assert.equal((await accepted.json()).revisionId,'rev-002')
  const staleResult=await confirm(stale)
  assert.equal(staleResult.status,409)
  assert.equal((await staleResult.json()).code,'SOURCE_CHANGED_REPREVIEW_REQUIRED')
})

test('P3 cloud catalog preserves independent photo, 3D model and footprint evidence',async()=>{
  const device={uuid:'device',name:'Capacitor',libraryUuid:'library',symbolUuid:'symbol',footprintUuid:'footprint',
    footprint:{model3dUuid:'model'},thumb:'thumb.jpg',
    otherProperty:{'Supplier Part':'C123','Manufacturer Part':'ABC-123',Supplier:'LCSC',Image:'part.jpg'}}
  const eda={lib_Device:{getByLcscIds:async()=>device},
    lib_Symbol:{getGeometry:async()=>({pins:[{pinNumber:'1'}],fullBBox:{}})}}
  const [item]=await readCloudDevices(eda,['C123'])
  assert.equal(item.photoUrl,'part.jpg')
  assert.equal(item.model3dUuid,'model')
  assert.equal(item.source,'LCSC / JLCEDA Cloud')
  const [evidence]=partEvidence([item])
  assert.deepEqual(evidence.visualBinding,{
    photo:{linked:true,source:'part.jpg'},model3d:{linked:true,source:'model'},
    projectBinding:{bound:true,footprintUuid:'footprint'}
  })
  assert.deepEqual(evidence.identity.sources,[{kind:'catalog',name:'LCSC / JLCEDA Cloud'}])
})

test('P3 schematic ERC counts verbose violations and tolerates unavailable schematic APIs',async()=>{
  const eda={
    dmt_Schematic:{getAllSchematicsInfo:async()=>[{page:[]},{page:[{uuid:'page1'},{uuid:'page2'}]}]},
    dmt_EditorControl:{
      openDocument:async uuid=>{assert.equal(uuid,'page1');return 'tab'},
      waitForDocumentReady:async(tab,timeout)=>{assert.equal(tab,'tab');assert.equal(timeout,20000);return true}
    },
    sch_Drc:{check:async(...args)=>{
      assert.deepEqual(args,[true,false,true])
      return [{type:'warning'},{type:'error'},{type:'fatalError'}]
    }}
  }
  assert.deepEqual(await readNativeSchematicErc(eda),{erc:'failed',ercPassed:false,ercErrorCount:2,ercWarningCount:1})
  eda.sch_Drc.check=async()=>[{type:'warning'}]
  assert.deepEqual(await readNativeSchematicErc(eda),{erc:'passed',ercPassed:true,ercErrorCount:0,ercWarningCount:1})
  eda.sch_Drc.check=async()=>{throw Error('unavailable')}
  const unavailable={erc:'not_run',ercPassed:null,ercErrorCount:null,ercWarningCount:null}
  assert.deepEqual(await readNativeSchematicErc(eda),unavailable)
  assert.deepEqual(await readNativeSchematicErc({}),unavailable)
})
