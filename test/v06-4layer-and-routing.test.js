import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import {prepareDesign} from '../core/eda/auto-board/index.js'
import {placeBoard} from '../core/eda/auto-board/placement.js'
import {routeBoard,addPowerAnchorVia} from '../core/eda/auto-board/router.js'
import {checkLayout} from '../core/eda/auto-board/measure.js'
import {rebuildPlanes,verifyPrimitives} from '../core/eda/auto-board/accept.js'
import {encodeBoard} from '../core/eda/auto-board/format.js'
import {parseEpcb2} from '../core/eda/board-loader.js'
import {runDfmCheck} from '../core/eda/manufacture.js'
import {readCloudDevices} from '../core/eda/jlc-bridge.js'
import {buildBoard3DScene,checkEnclosureFit} from '../core/eda/enclosure-3d.js'
import {createSkillRegistry} from '../core/ecosystem/skills.js'
import {createProviderStore} from '../core/llm/profile-store.js'
import {ask,collectSensitiveKeys,isFailoverEligible,resolveRoleOptions} from '../core/llm/client.js'
import {redact,safeCleanup} from '../core/runtime/project-store.js'
import {startServer} from '../server/index.js'
import {prepareEngineering} from '../server/engineering.js'

function temp(t){
  fs.mkdirSync('tmp/verify-v06',{recursive:true})
  const dir=fs.mkdtempSync(path.resolve('tmp/verify-v06/unit-'))
  t.after(()=>safeCleanup(dir))
  return dir
}
const parts=[-5,5].map((x,i)=>({ref:'C'+(i+1),part:'C123',x,y:0,rotation:0,pins:{1:'3V3',2:'GND'}}))
const raw={pads:Object.fromEntries(parts.map(({ref})=>[ref,[-40,40].map((centerX,i)=>({
  num:String(i+1),centerX,centerY:0,layerId:1,defaultPad:{padType:'RECT',width:36,height:36}
}))]))}
const design={width:32,height:24,parts}
const layout=overrides=>placeBoard(raw,{...design,layers:4,...overrides})

test('JLC design defaults to two layers and accepts four via request or design',async t=>{
  const workspace=temp(t),lookup=async()=>[{part:'C123',name:'Cap',pins:[{pinNumber:1},{pinNumber:2}]}]
  for(const [layers,input,expected] of [[undefined,undefined,2],[4,2,4],[2,4,4]]){
    const out=await prepareDesign({workspace,lookup,layers,prompt:{...design,layers:input}})
    assert.equal(out.design.layers,expected)
  }
  await assert.rejects(prepareDesign({workspace,lookup,prompt:{...design,layers:6}}),/板层数/)
  const prompts=[]
  const out=await prepareDesign({workspace,lookup,prompt:'电源',client:({prompt})=>{
    prompts.push(prompt)
    return prompts.length===1?{queries:['C123']}:{design:{...design,layers:4}}
  }})
  assert.match(prompts[1],/layers.*innerPowerNet/)
  assert.equal(out.design.layers,4)
})

test('inner rail selection, connected power anchor, GND stitches and clearance gate',async()=>{
  assert.equal(placeBoard(raw,design).layers,2)
  assert.equal(placeBoard(raw,design).innerPowerNet,undefined)
  assert.equal(layout({innerPowerNet:'GND'}).innerPowerNet,'GND')
  assert.equal(layout({parts:[parts[0]]}).innerPowerNet,'GND')
  assert.equal(layout({parts:[parts[0]],innerPowerNet:'3V3'}).innerPowerNet,'3V3')
  const m=layout({innerPowerNet:'missing'})
  assert.equal(m.layers,4)
  assert.equal(m.innerPowerNet,'3V3')
  await routeBoard(m)
  const anchors=m.vias.filter(v=>v.net==='3V3')
  assert.equal(anchors.length,1)
  const [v]=anchors
  assert.ok(v.stitch&&v.hole===.3&&v.diam===.65)
  assert.ok(m.paths.some(p=>p.net===v.net&&p.b[0]===v.x&&p.b[1]===v.y))
  assert.ok(m.vias.some(v=>v.stitch&&v.net==='GND'))
  assert.deepEqual(checkLayout(m).errors,[])
  addPowerAnchorVia(m)
  assert.equal(m.vias.filter(v=>v.net==='3V3').length,1)
  v.x=0;v.y=9
  assert.equal(checkLayout(m).opens,0)
  v.stitch=false
  assert.equal(checkLayout(m).opens,1)
  v.stitch=true
  Object.assign(v,{x:m.pads['C1.1'].x,y:m.pads['C1.1'].y})
  assert.ok(checkLayout(m).errors.some(row=>row.includes('via on pad')))
})

test('existing through hole avoids extra via and blocked candidates revert to ground',async()=>{
  const plated=layout()
  plated.pads['C1.1'].through=true
  await routeBoard(plated)
  assert.ok(!plated.vias.some(v=>v.net==='3V3'&&v.stitch))
  assert.equal(plated.innerPowerNet,'3V3')
  const m=layout()
  m.keepouts=[{x0:-16,x1:16,y0:-12,y1:12}]
  await routeBoard(m)
  assert.equal(m.innerPowerNet,'GND')
  assert.deepEqual(m.vias,[])
  assert.deepEqual(checkLayout(m).errors,[])
})

test('native layer creation precedes pours and rejects missing or failed stackup',async()=>{
  const events=[],empty={getAll:()=>[]}
  const eda={pcb_PrimitiveComponent:empty,pcb_PrimitiveLine:empty,pcb_PrimitiveVia:empty,
    pcb_Layer:{setTheNumberOfCopperLayers:n=>{events.push(n);return true},getAllLayers:()=>[{id:15},{id:16}]},
    pcb_MathPolygon:{createPolygon:p=>p},pcb_Document:{save:()=>true},
    pcb_PrimitivePour:{...empty,create:(net,layer,poly,type,flag,name)=>events.push([net,layer,name]),
      rebuildAllCopperRegions:()=>events.slice(1)}}
  const args={layers:4,plane:true,innerPowerNet:'3V3',count:0,lines:0,vias:0,boundary:[],exclusions:[]}
  assert.deepEqual(await rebuildPlanes(eda,args),{saved:true,count:4})
  assert.deepEqual(events,[4,['GND',1,'GND_L1'],['GND',2,'GND_L2'],['GND',15,'GND_L15'],['3V3',16,'3V3_L16']])
  eda.pcb_Layer.getAllLayers=()=>[{id:15}]
  await assert.rejects(rebuildPlanes(eda,args),/INNER_2/)
  eda.pcb_Layer.setTheNumberOfCopperLayers=()=>false
  await assert.rejects(rebuildPlanes(eda,args),/四层/)
})

test('saved native primitives enforce layer and net identity, fills, and DFM copper count',async()=>{
  const ids={pcb:'test'},original={head:[],rows:[[{type:'DOCHEAD'},{docType:'PCB',uuid:ids.pcb}]]}
  const m=await routeBoard(layout())
  const row=(type,data)=>JSON.stringify({type})+'||'+JSON.stringify(data)
  const text=[encodeBoard(original,m),...[1,2,15,16].flatMap(layerId=>[
    row('POUR',{layerId,netName:layerId===16?'3V3':'GND'}),row('POURED',{pourFill:[{}]})])].join('|\n')
  const check=text=>verifyPrimitives(text,m,original,ids)
  check(text)
  for(const bad of [text.replace('"layerId":16','"layerId":15'),text.replace('"layerId":16,"netName":"3V3"','"layerId":16,"netName":"GND"'),
    text.replace('"pourFill":[{}]','"pourFill":[]'),text.split('|\n').slice(0,-2).join('|\n')])
    assert.throws(()=>check(bad),/铺铜/)
  const board=parseEpcb2(text)
  assert.deepEqual(board.layers,['TOP','BOTTOM','INNER_1','INNER_2'])
  for(const data of [board,{...board,layers:['TOP','BOTTOM']},{...board,pours:[],layers:['INNER_1']}]){
    const report=runDfmCheck(data)
    assert.equal(report.summary.layers,4)
    assert.equal(report.checks.find(c=>c.id==='layers').value,4)
  }
})

test('cloud properties, rotated pad envelope and bbox survive BOM serialization',async t=>{
  const workspace=temp(t)
  const eda={lib_Device:{getByLcscIds:part=>({libraryUuid:'l',symbolUuid:'s',footprintUuid:part,name:'Cap',
    footprint:{model3dUuid:'3d'},otherProperty:{'Supplier Part':part,Supplier:'LCSC','Manufacturer Part':'cap',
      Height:'101mm','Height(Max)':'0 mm',封装高度:part==='C123'?'2.7 毫米':'3 in'}})},
    lib_Symbol:{getGeometry:()=>({pins:[{pinNumber:1},{pinNumber:2}],fullBBox:{}})},
    lib_Footprint:{getGeometry:id=>id==='C123'?{pads:[{x:0,y:0,width:100,height:50,rotation:90}]}:
      {bbox:{minX:10,maxX:110,minY:-10,maxY:10}}}}
  const catalog=await readCloudDevices(eda,['C123','C456'])
  assert.equal(catalog[1].heightMm,undefined)
  assert.equal(catalog[1].bodyWidthMm,2.54)
  await prepareDesign({workspace,prompt:design,lookup:async()=>catalog})
  const [item]=JSON.parse(fs.readFileSync(path.join(workspace,'agent','bom.json')))
  assert.ok(item.has3DModel)
  assert.equal(item.heightMm,2.7)
  assert.ok(Math.abs(item.bodyWidthMm-1.27)<1e-8&&Math.abs(item.bodyHeightMm-2.54)<1e-8)
})

test('scene and enclosure use component, cloud and estimated heights in order',()=>{
  const board={width:20,height:20,layers:['TOP','INNER_1'],components:[
    {ref:'U1',part:'c2'},{ref:'U2',part:'c2'},{ref:'U3',footprint:'qfn'},{ref:'R1'},{ref:'U4',heightMm:2}
  ].map((c,i)=>({...c,x:i*3+2,y:10}))}
  const bom=[{ref:'U1',heightMm:7,has3DModel:true},{part:'C2',heightMm:2.4},{footprint:'QFN',heightMm:1.3},{ref:'U4',heightMm:8}]
  const {layerCount,components}=buildBoard3DScene(board,bom)
  assert.equal(layerCount,4)
  assert.ok(components[0].has3DModel)
  assert.deepEqual(components.map(c=>c.heightMm),[7,2.4,1.3,.65,2])
  assert.deepEqual(components.map(c=>c.heightSource),['cloud','cloud','cloud','estimated','component'])
  const shell={bounds:{minX:0,minY:0,minZ:0,maxX:30,maxY:30,maxZ:10}}
  assert.equal(checkEnclosureFit(board,shell).passed,true)
  const fit=checkEnclosureFit(board,shell,{bom})
  assert.equal(fit.passed,false)
  assert.equal(fit.collisions[0].heightSource,'cloud')
  assert.equal(fit.maxComponentHeightMm,7)
})

test('all seven built-in hardware skills load and match their triggers',t=>{
  const dir=temp(t),registry=createSkillRegistry({builtinDir:path.resolve('skills'),projectsRoot:dir,dataDir:dir})
  assert.equal(registry.list().filter(s=>s.builtin).length,8)
  for(const [prompt,id] of [['DRV8833','motor-driver-hbridge'],['运放 ADC 采样','analog-opamp-adc'],['CAN 总线','bus-can-rs485']])
    assert.ok(registry.match({prompt}).matchedSkills.some(s=>s.id===id))
})

const roleRouting={plannerProfileId:'main',fastProfileId:'quick',fallbackProfileId:'spare'}
function payload(baseUrl='http://127.0.0.1:1'){
  return {roleRouting,profiles:['main','quick','spare'].map(id=>({id,provider:'custom',label:'模型 '+id,
    group:'relay',model:id,baseUrl,apiKey:'private-'+id,fetchedModels:[id],lastLatencyMs:null,active:id==='main'}))}
}
test('provider store round-trips atomically and rejects invalid changes without exposing credentials',t=>{
  const dir=temp(t),store=createProviderStore(dir)
  assert.deepEqual(store.load(),{profiles:[],roleRouting:{plannerProfileId:'',fastProfileId:'',fallbackProfileId:''},updatedAt:null})
  const data=payload(),saved=store.save(data)
  assert.ok(saved.persisted&&Date.parse(saved.updatedAt))
  assert.deepEqual({...createProviderStore(dir).load(),persisted:true},saved)
  const file=path.join(dir,'providers.json'),before=fs.readFileSync(file)
  for(const bad of [{id:''},{provider:false},{label:3},{model:null},{group:{}},{apiKey:5},{baseUrl:[]},
    {fetchedModels:[1]},{lastLatencyMs:-1},{active:'true'}]){
    const invalid=structuredClone(data)
    Object.assign(invalid.profiles[0],bad)
    assert.throws(()=>store.save(invalid),/配置/)
  }
  assert.throws(()=>store.save({...data,roleRouting:{fastProfileId:7}}),/路由/)
  assert.throws(()=>store.save({...data,profiles:[...data.profiles,data.profiles[0]]}),/重复/)
  assert.deepEqual(fs.readFileSync(file),before)
  assert.deepEqual(fs.readdirSync(dir),['providers.json'])
  const keys=collectSensitiveKeys({apiKey:'private-base',roleConfigs:{fast:{apiKey:'private-inline'}}},store)
  assert.equal(keys.length,5)
  assert.ok(!JSON.stringify(redact({data,text:keys.join(' ')},keys)).includes('private-'))
  fs.writeFileSync(file,'{"profiles":["private-main",invalid]}')
  assert.throws(()=>store.load(),e=>!e.message.includes('private-main'))
})

test('role resolution preserves base options and isolates endpoint credentials',t=>{
  const store=createProviderStore(temp(t))
  store.save(payload())
  const opts={provider:'custom',model:'base',baseUrl:'http://localhost:1',apiKey:'private-base',
    reasoningEffort:'high',signal:new AbortController().signal}
  assert.equal(resolveRoleOptions(opts).model,'base')
  assert.equal(resolveRoleOptions(opts,'fallback'),undefined)
  const planner=resolveRoleOptions(opts,'planner',{store})
  assert.equal(planner.model,'main')
  assert.equal(planner.reasoningEffort,'high')
  assert.equal(planner.signal,opts.signal)
  assert.equal(resolveRoleOptions(opts,'fast',{store}).model,'quick')
  const inline={...opts,roleConfigs:{fast:{model:'small'},fallback:{baseUrl:'http://localhost:2',model:'alternate'}}}
  assert.equal(resolveRoleOptions(inline,'fast').apiKey,opts.apiKey)
  assert.equal(resolveRoleOptions(inline,'fallback').apiKey,'')
  assert.equal(resolveRoleOptions({...opts,roleConfigs:{fallback:{model:'base'}}},'fallback'),undefined)
  assert.equal(resolveRoleOptions({...opts,roleRouting:{fallbackProfileId:'main'}},'fallback',{store}),undefined)
})

async function peerFor(t){
  const calls=[],status=new Map()
  const peer=http.createServer(async(req,res)=>{
    let raw=''
    for await(const chunk of req)raw+=chunk
    const {model}=JSON.parse(raw)
    calls.push({model,auth:req.headers.authorization})
    res.writeHead(status.get(model)||200,{'Content-Type':'application/json'})
    res.end(JSON.stringify({choices:[{message:{content:JSON.stringify({summary:model+' completed'})}}]}))
  })
  await new Promise(resolve=>peer.listen(0,'127.0.0.1',resolve))
  t.after(()=>{peer.closeAllConnections();peer.close()})
  return {calls,status,data:payload('http://127.0.0.1:'+peer.address().port+'/v1')}
}
test('loopback HTTP routes by role and switches once on 408, 429 and 500 but never 401 or 403',async t=>{
  const {calls,status,data}=await peerFor(t)
  const store=createProviderStore(temp(t)),events=[]
  store.save(data)
  const ctx={providerStore:store,prompt:'检查',onFailover:e=>events.push(e)}
  assert.equal((await ask({roleRouting},ctx)).summary,'main completed')
  assert.equal((await ask({roleRouting},{...ctx,role:'fast'})).summary,'quick completed')
  for(const code of [408,429,500]){
    calls.length=0
    status.set('main',code)
    assert.equal((await ask({roleRouting},ctx)).summary,'spare completed')
    assert.deepEqual(calls,[{model:'main',auth:'Bearer private-main'},{model:'spare',auth:'Bearer private-spare'}])
    assert.deepEqual(events.at(-1).to,{model:'spare',provider:'custom',label:'模型 spare'})
    assert.ok(events.at(-1).reason.includes(String(code)))
  }
  for(const code of [401,403]){
    calls.length=0
    status.set('main',code)
    await assert.rejects(ask({roleRouting},ctx),{status:code})
    assert.equal(calls.length,1)
  }
  assert.equal(events.length,3)
  assert.ok(!JSON.stringify(events).includes('private-'))
})

test('injected transport respects cancellation, transient failures, validation and distinct fallback',async()=>{
  const [base,,backup]=payload().profiles
  const opts={...base,roleConfigs:{fallback:backup}}
  const events=[],ctx={prompt:'检查',onFailover:e=>events.push(e)}
  let calls=0
  const fetchImpl=async()=>{calls++;throw new DOMException('cancelled','AbortError')}
  await assert.rejects(ask(opts,{...ctx,fetchImpl}),{name:'AbortError'})
  await assert.rejects(ask(opts,{...ctx,fetchImpl,signal:AbortSignal.abort()}),{name:'AbortError'})
  await assert.rejects(ask({...opts,reasoningEffort:'bad'},{...ctx,fetchImpl}),/强度/)
  assert.equal(calls,1)
  assert.equal(events.length,0)
  for(const error of [Error('fetch failed'),new DOMException('private-main timed out','TimeoutError')]){
    const result=await ask(opts,{...ctx,fetchImpl:async(url,init)=>{
      if(JSON.parse(init.body).model==='main')throw error
      return Response.json({summary:'备用'})
    }})
    assert.equal(result.summary,'备用')
  }
  assert.equal(events.length,2)
  assert.ok(!JSON.stringify(events).includes('private-'))
  assert.equal(isFailoverEligible({code:'CLI_EXIT',exitCode:1}),true)
  assert.equal(isFailoverEligible({status:400}),false)
  assert.equal(isFailoverEligible({status:500},AbortSignal.abort()),false)
  await assert.rejects(ask({...base,roleConfigs:{fallback:base}},{...ctx,fetchImpl:async()=>new Response('',{status:429})}),{status:429})
  assert.equal(events.length,2)
})

test('streamed fragments cannot reconstruct primary or fallback credentials in task events',async()=>{
  const [base,,backup]=payload().profiles,output=[]
  const stream=['{"summary":"pri','vate-main and private-','spa','re"}']
    .map(content=>'data: '+JSON.stringify({choices:[{delta:{content}}]})+'\n\n').join('')
  const fetchImpl=async()=>new Response(stream,{headers:{'Content-Type':'text/event-stream'}})
  await ask({...base,roleConfigs:{fallback:backup}},{prompt:'检查',fetchImpl,onDelta:s=>output.push(s)})
  assert.equal(output.join(''),'{"summary":"[已隐藏] and [已隐藏]"}')
})

test('planner failover emits a notice and the four-layer design is ready before approval',async t=>{
  const workspace=temp(t),notices=[],calls=[],routes=[]
  const providerStore=payload()
  t.mock.method(globalThis,'fetch',async(url,init)=>{
    assert.equal(new URL(url).hostname,'127.0.0.1')
    const {model}=JSON.parse(init.body)
    calls.push(model)
    if(model==='main')return new Response('',{status:500})
    const result=calls.length===2?{queries:['C123']}:{design}
    return Response.json({summary:'ok',...result})
  })
  const ctx={workspace,plan:{attachments:[]},clean:v=>redact(v),emit:(type,e)=>{if(type==="route")routes.push(e.modelRoute);else if(type==="step")notices.push(...e.steps)}}
  const lookup=async()=>[{part:'C123',name:'Cap',pins:[{pinNumber:1},{pinNumber:2}]}]
  const out=await prepareEngineering(ctx,{prompt:'测试',layers:4,provider:'custom',roleRouting},lookup,{providerStore})
  assert.deepEqual(calls,['main','spare','main','spare'])
  assert.deepEqual(routes,out.plan.routes)
  assert.ok(routes.length>0)
  assert.ok(notices.some(s=>s.label==='已自动切换至备选模型 · spare'&&s.status==='done'))
  assert.equal(out.design.layers,4)
  assert.equal(out.plan.layers,4)
  assert.equal(fs.existsSync(path.join(workspace,'board')),false)
})

async function service(t,dataDir=temp(t),lookup){
  const {server,url}=await startServer({dataDir,projectsRoot:path.join(dataDir,'projects'),headless:true,lookup})
  const close=()=>new Promise(resolve=>{server.close(resolve);server.closeAllConnections()})
  t.after(()=>server.listening&&close())
  async function api(route,body,method=body?'POST':'GET',status=200){
    const r=await fetch(url+'/api/'+route,{method,headers:{'Content-Type':'application/json'},body:JSON.stringify(body)})
    const result=await r.json()
    assert.equal(r.status,status,result.error||route)
    return result
  }
  return {api,close,url}
}
test('POST tasks propagates the stackup into the approval gate without executing the board',async t=>{
  const lookup=async()=>[{part:'C123',name:'Cap',pins:[{pinNumber:1},{pinNumber:2}]}]
  const {api,url}=await service(t,temp(t),lookup)
  const job=await api('tasks',{mode:'design',prompt:'电源',layers:4,componentPlan:design,requireApproval:true},'POST',202)
  const route='tasks/'+job.id
  const stream=await fetch(url+'/api/'+route+'/stream',{signal:AbortSignal.timeout(5000)})
  let text=''
  for await(const chunk of stream.body.pipeThrough(new TextDecoderStream())){
    text+=chunk
    if(text.includes('"type":"plan"'))break
  }
  const task=await api(route)
  assert.equal(task.status,'awaiting_approval')
  assert.equal(task.plan.layers,4)
  assert.ok(!fs.existsSync(path.join(task.workspaceDir,'board','Circuit.eprj3')))
  await api(route+'/cancel',{})
  await (await fetch(url+'/api/'+route+'/stream',{signal:AbortSignal.timeout(5000)})).text()
  assert.equal((await api(route)).status,'cancelled')
})
test('provider PUT survives restart and a routed read task redacts all profiles from events and traces',async t=>{
  const dir=temp(t),{data,calls,status}=await peerFor(t)
  const first=await service(t,dir),route='providers/store'
  assert.deepEqual((await first.api(route)).profiles,[])
  const saved=await first.api(route,data,'PUT')
  assert.equal(saved.persisted,true)
  assert.deepEqual(saved.profiles,data.profiles.map(p=>({...p,apiKey:'',hasKey:true})))
  if(process.platform==='win32')assert.doesNotMatch(fs.readFileSync(path.join(dir,'providers.json'),'utf8'),/private-main|private-quick/)
  await first.api(route,{profiles:'bad'},'PUT',400)
  await first.close()
  const {api,url}=await service(t,dir)
  assert.deepEqual(await api(route),saved)
  status.set('quick',429)
  const prompt=data.profiles.map(p=>p.apiKey).join(' ')
  const attachments=[{name:'input.txt',base64:Buffer.from(prompt).toString('base64')}]
  const job=await api('tasks',{activeProfileId:'main',prompt,attachments},'POST',202)
  const stream=await (await fetch(url+'/api/tasks/'+job.id+'/stream',{signal:AbortSignal.timeout(10000)})).text()
  const task=await api('tasks/'+job.id)
  assert.equal(task.status,'completed',task.error)
  assert.deepEqual(calls.map(c=>c.model),['quick','spare'])
  assert.ok(task.steps.some(s=>s.status==='done'&&s.label==='自动容灾切换 · spare'))
  assert.equal(task.result.modelRoutingSummary.role,'fast')
  assert.equal(task.result.modelRoutingSummary.model,'spare')
  for(const text of [stream,JSON.stringify(task),fs.readFileSync(path.join(dir,'tasks.json'),'utf8'),
    fs.readFileSync(path.join(task.workspaceDir,'agent','trace.json'),'utf8')])assert.ok(!text.includes('private-'))
})

test('scene and enclosure endpoints use the same saved BOM',async t=>{
  const {api}=await service(t)
  const text='(kicad_pcb (gr_rect (start 0 0)(end 20 20)(layer "Edge.Cuts"))'+
    '(footprint "R_0603" (at 5 5)(layer "F.Cu")(property "Reference" "R1")))'
  const {workspaceDir,projectId}=await api('boards/open',{text,name:'board.kicad_pcb'})
  fs.writeFileSync(path.join(workspaceDir,'agent','bom.json'),JSON.stringify([{ref:'R1',heightMm:9}]))
  const scene=await api('boards/scene3d',{projectId})
  assert.equal(scene.components[0].heightSource,'cloud')
  assert.equal(scene.components[0].heightMm,9)
  const step="ISO-10303-21;\nHEADER;\nENDSEC;\nDATA;\n#1=CARTESIAN_POINT('',(0.,0.,0.));\n#2=CARTESIAN_POINT('',(30.,30.,10.));\nENDSEC;\nEND-ISO-10303-21;"
  const {fit}=await api('projects/'+projectId+'/enclosure-fit',{name:'box.step',base64:Buffer.from(step).toString('base64')})
  assert.equal(fit.collisions[0].heightMm,9)
})

test('native footprint titles select USB-C and diode shapes without changing footprint identifiers',()=>{
  const record=(type,id,data)=>JSON.stringify({type,id})+'||'+JSON.stringify(data)
  const board=parseEpcb2([
    record('DOCHEAD','usb',{docType:'FOOTPRINT',uuid:'a7f'}),
    record('META','usb-meta',{title:' USB-C_SMD-TYPE-C-31-M-12 '}),
    record('DOCHEAD','diode',{docType:'FOOTPRINT',uuid:'d4e'}),
    record('META','diode-meta',{title:'SOD-123_L2.8-W1.8'}),
    record('DOCHEAD','board',{docType:'PCB',uuid:'pcb'}),
    record('COMPONENT','connector',{x:0,y:0,angle:0,layerId:1}),
    record('ATTR','conn-ref',{parentId:'connector',key:'Designator',value:'J1'}),
    record('ATTR','conn-footprint',{parentId:'connector',key:'Footprint',value:'a7f'}),
    record('COMPONENT','diode-part',{x:200,y:0,angle:0,layerId:1}),
    record('ATTR','diode-ref',{parentId:'diode-part',key:'Designator',value:'D1'}),
    record('ATTR','diode-footprint',{parentId:'diode-part',key:'Footprint',value:'d4e'}),
    record('COMPONENT','unknown',{x:400,y:0,angle:0,layerId:1,designator:'J2'}),
  ].join('\n'))
  assert.deepEqual(board.components.map(c=>c.footprint),['a7f','d4e',undefined])
  assert.equal(board.components[0].footprintLabel,'USB-C_SMD-TYPE-C-31-M-12')
  assert.deepEqual(buildBoard3DScene(board).components.map(c=>c.kind),['usb-c','sot23','header'])
})
