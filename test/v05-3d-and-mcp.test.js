import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import http from 'node:http'
import JSZip from 'jszip'
import {parseKicad} from '../core/eda/board-loader.js'
import {estimateComponent3D,buildBoard3DScene,parseStl,parseStepShell,checkEnclosureFit} from '../core/eda/enclosure-3d.js'
import {readManufactureData,writeManufactureData} from '../core/eda/jlc-bridge.js'
import {safeCleanup} from '../core/runtime/project-store.js'
import {withMcpClient} from '../core/ecosystem/mcp-client.js'
import {createMcpRegistry} from '../core/ecosystem/mcp-registry.js'
import {runReActAgent} from '../core/agent/react-loop.js'
import {startServer} from '../server/index.js'

const pcb='(kicad_pcb (gr_rect (start 50 40)(end 80 60)(layer "Edge.Cuts"))'+
  '(footprint "PinHeader" (at 65 50)(layer "F.Cu")(property "Reference" "J1"))'+
  '(footprint "R_0603" (at 55 45)(layer "F.Cu")(property "Reference" "R1")))'
const board=parseKicad(pcb)
const step=[
  'ISO-10303-21;','HEADER;','ENDSEC;','DATA;',
  "#9=CIRCLE('rim', #4, 1.6);","#10=CYLINDRICAL_SURFACE('',#4,1.6);",
  "#11=CIRCLE('', #4, 6.2);","#12=CIRCLE('',#999,2.);",
  "#4=AXIS2_PLACEMENT_3D('', #3, #20, #21);",
  "#1=CARTESIAN_POINT('start',(10.,20.,-2.));","#2=CARTESIAN_POINT('',(5E1,50.,14.));",
  "#3=CARTESIAN_POINT('',(20., 30., 2.D+0));","#5=CARTESIAN_POINT('',(100,200));",
  "/* #6=CARTESIAN_POINT('',(1,1,1)); */",'ENDSEC;','END-ISO-10303-21;'
].join('\n')
const bounds={minX:10,maxX:50,minY:20,maxY:50,minZ:-2,maxZ:14,width:40,depth:30,height:16}
const corners=[[10,20],[50,20],[50,50],[10,50]]
const vertices=[-2,14].flatMap(z=>corners.map(p=>[...p,z]))
const faces=[[0,1,2,3],[4,5,6,7],[0,1,5,4],[1,2,6,5],[2,3,7,6],[3,0,4,7]]
  .flatMap(([a,b,c,d])=>[[a,b,c],[a,c,d]]).map(indices=>indices.flatMap(i=>vertices[i]))
function binary(tris=faces){
  const bytes=Buffer.alloc(84+50*tris.length)
  bytes.write('solid binary box')
  bytes.writeUInt32LE(tris.length,80)
  tris.forEach((t,i)=>t.forEach((v,j)=>bytes.writeFloatLE(v,96+i*50+j*4)))
  return bytes
}
const ascii=Buffer.from(['solid box',...faces.map(t=>['facet normal 0 0 1','outer loop',
  ...[0,3,6].map(i=>'vertex '+t.slice(i,i+3).join(' ')),'endloop','endfacet'].join('\n')),'endsolid box'].join('\n'))
const temp=t=>{
  fs.mkdirSync('tmp/verify-v05',{recursive:true})
  const dir=fs.mkdtempSync(path.resolve('tmp/verify-v05/unit-'))
  t.after(()=>safeCleanup(dir))
  return dir
}
const near=(a,b)=>assert.ok(Math.abs(a-b)<1e-8,a+' != '+b)

test('3D profiles prioritize explicit packages, connectors and passive heights',()=>{
  for(const [footprint,ref,kind,heightMm] of [
    ['TYPE_C','J1','usb-c',3.2],['USB-C','J2','usb-c',3.2],['SWD','P1','header',8.5],
    ['','H1','header',8.5],['LQFP-48','U1','qfp',1.6],['QFN','U2','qfn',.9],
    ['TO-252','U3','sot223',1.8],['SOT23','Q1','sot23',1.1],['HC-49','Y1','crystal',3.5],
    ['3225','X1','crystal',.8],['0603','D1','led',.8],['CD54','L1','inductor',2.7],
    ['ECAP','C1','ecap',6.5],['0805','C2','smd-passive',.85],['','U9','qfp',1.6]
  ]){
    const p=estimateComponent3D({footprint,ref,w:6,h:7})
    assert.equal(p.kind,kind,ref)
    near(p.heightMm,heightMm)
  }
  for(const [component,kind] of [
    [{ref:'J4',footprintLabel:'MICRO-USB-SMD_105017-0001'},'micro-b'],
    [{ref:'J3',manufacturerPart:'KH-2.54PH90-1X4P-L13.8'},'right-angle-header'],
    [{ref:'SW1',footprintLabel:'SW-SMD_L3.9-W3.0_TS-1088-AR02026'},'tactile-switch'],
    [{ref:'J1',footprintLabel:'HDR-TH_20P-P2.54-V-M-1'},'header']
  ])assert.equal(estimateComponent3D(component).kind,kind)
  assert.equal(estimateComponent3D({ref:'C2'}).color,'#B88958')
  assert.equal(estimateComponent3D({ref:'U1'}).kind,'ic')
})

test('3D scene preserves normalized XY and signs Z on each side',()=>{
  const input=structuredClone(board)
  input.components[1].layer='BOTTOM'
  const scene=buildBoard3DScene(input)
  assert.deepEqual(scene.center,[15,10])
  assert.equal(scene.originMode,'top-left')
  assert.equal(scene.thicknessMm,1.6)
  const [top,bottom]=scene.components
  assert.deepEqual([top.x,top.y,top.zBaseMm,top.zTopMm],[15,10,0,8.5])
  assert.deepEqual([bottom.x,bottom.y,bottom.zBaseMm],[5,5,-1.6])
  near(bottom.zTopMm,-2.15)
  assert.equal(input.components[1].heightMm,undefined)
  assert.deepEqual(buildBoard3DScene({outline:[[[-5,-5],[5,5]]]}).center,[0,0])
})

test('ASCII and binary STL retain all triangles and exact bounds with bounded previews',()=>{
  for(const data of [ascii,Buffer.from(ascii.toString().replaceAll('\n',' ')),binary()]){
    const mesh=parseStl(data)
    assert.deepEqual(mesh.bounds,bounds)
    assert.deepEqual(mesh.triangles,faces)
    assert.deepEqual(mesh.previewPositions,faces.flat())
    assert.equal(mesh.triangleCount,12)
  }
  const mesh=parseStl(binary(Array(24001).fill(faces[0])))
  assert.equal(mesh.triangles.length,24001)
  assert.equal(mesh.previewPositions.length,24000*9)
})
test('STL rejects truncation, empty solids, invalid numbers, oversized and corrupt input',()=>{
  const bad=binary(),excess=binary()
  bad.writeFloatLE(NaN,96)
  excess.writeUInt32LE(250001,80)
  for(const data of [bad,excess,binary([]),binary([Array(9).fill(0)]),binary().subarray(0,-1),Buffer.alloc(0),Buffer.alloc(20*1024*1024+1),
    Buffer.from('solid x\nendsolid x'),Buffer.from(ascii.toString().replace('vertex','bad')),ascii.subarray(0,-15)])
    assert.throws(()=>parseStl(data))
})
test('STEP resolves forward references and filters duplicate and oversized bosses',()=>{
  const shell=parseStepShell(step)
  assert.deepEqual(shell.bounds,bounds)
  assert.equal(shell.pointCount,3)
  assert.deepEqual(shell.bosses,[{x:20,y:30,r:1.6}])
  assert.throws(()=>parseStepShell(step.slice(10)),/STEP/)
  assert.throws(()=>parseStepShell('ISO-10303-21;\nDATA;'),/STEP/)
})

test('STL box and STEP agree on seat, clearance threshold, edge overflow and height clashes',()=>{
  for(const shell of [parseStepShell(step),parseStl(binary()),parseStl(ascii)]){
    const fit=checkEnclosureFit(board,shell)
    assert.equal(fit.passed,true)
    assert.deepEqual(fit.cavity,{minX:11.5,maxX:48.5,minY:21.5,maxY:48.5,floorZ:-.5,seatZ:-.5,boardTopZ:1.1,roofZ:12.5})
    assert.equal(fit.minEdgeMarginMm,3.5)
    assert.equal(fit.maxComponentHeightMm,8.5)
    assert.equal(checkEnclosureFit(board,shell,{offsetZ:2.4}).passed,true)
    const fail=checkEnclosureFit(board,shell,{offsetX:4,offsetY:-5,offsetZ:3})
    assert.equal(fail.passed,false)
    assert.deepEqual(fail.edgeViolations,[{side:'right',overflowMm:.5},{side:'top',overflowMm:1.5}])
    assert.equal(fail.minEdgeMarginMm,-1.5)
    assert.equal(fail.collisions[0].availableHeightMm,7.9)
    near(fail.collisions[0].excessMm,.6)
    assert.match(fail.aiPromptDraft,/右侧.*\n.*上侧.*\n.*J1.*顶盖/)
  }
})
test('interior STL slope clips against rotated component on the underside of the roof',()=>{
  const shell=parseStl(binary([...faces,[29,30,9,34,30,4,29,40,9]]))
  const b={...board,components:[{...board.components[0],angle:90,w:2,h:4}]}
  const result=checkEnclosureFit(b,shell)
  // z=38-x, lowest point in the rotated footprint at x=32.
  near(result.collisions[0].surfaceZ,6)
  near(result.collisions[0].availableHeightMm,4.4)
})
test('bottom clearance, substrate bounds and nearest mounting hole in shell coordinates',()=>{
  const shell=parseStepShell(step)
  const b={...board,components:[{...board.components[1],layer:'BOTTOM'}],holes:[{x:5,y:5}]}
  const fit=checkEnclosureFit(b,shell)
  near(fit.collisions[0].excessMm,1.05)
  assert.match(fit.aiPromptDraft,/R1.*底盖/)
  assert.equal(fit.holeChecks[0].distanceMm,0)
  assert.equal(checkEnclosureFit(b,shell,{offsetZ:1.05}).passed,true)
  const shifted=checkEnclosureFit(b,shell,{offsetZ:2,offsetX:1})
  assert.equal(shifted.passed,false)
  assert.match(shifted.aiPromptDraft,/安装孔.*偏差 1 mm/)
  assert.equal(checkEnclosureFit({...b,components:[]},shell,{offsetZ:-1}).passed,false)
  for(const options of [{wallMm:-1},{offsetX:'2'},{minClearanceMm:NaN}])assert.throws(()=>checkEnclosureFit(b,shell,options))
})

async function serverFor(t){
  const dataDir=temp(t)
  const {server,url}=await startServer({dataDir,projectsRoot:path.join(dataDir,'projects'),headless:true})
  t.after(()=>{server.closeAllConnections();server.close()})
  async function api(route,body,status=200){
    const res=await fetch(url+'/api/'+route,body?{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)}:{})
    const data=await res.json()
    assert.equal(res.status,status,data.error??route)
    return data
  }
  return {url,api}
}

test('scene3d resolves fixture and current project revision, fit persists, reuses and checks the uploaded shell',async t=>{
  const {api}=await serverFor(t)
  const fixture=await api('boards/scene3d',{boardId:'large-150'})
  assert.equal(fixture.components.length,150)
  assert.deepEqual(fixture.center,[70,47.5])
  const {projectId,id:boardId,workspaceDir}=await api('boards/open',{name:'demo.kicad_pcb',text:pcb})
  const route='projects/'+projectId+'/'
  assert.equal((await api('boards/scene3d',{boardId})).components[0].kind,'header')
  await api('boards/scene3d',{projectId,boardId:'unknown'},400)
  await api('boards/edit-component',{projectId,ref:'R1',dxMm:1})
  assert.equal((await api('boards/scene3d',{projectId,boardId})).components[1].x,6)
  const fit=(body,status)=>api(route+'enclosure-fit',body,status)
  const base64=binary().toString('base64')
  for(const name of ['../shell.stl','..\\test.stl','box.obj','/abs.stl'])await fit({name,base64},400)
  const name='box.stl',upload=path.join(workspaceDir,'uploads',name)
  await fit({name,base64:'???='},400)
  await fit({name,base64,wallMm:-1},400)
  assert.ok(!fs.existsSync(upload))
  const result=await fit({name,base64})
  assert.equal(result.fit.passed,true)
  assert.equal(result.shell.triangleCount,12)
  assert.equal(result.shell.triangles,undefined)
  assert.deepEqual(result.shell.previewPositions,faces.flat())
  assert.deepEqual(fs.readFileSync(upload),binary())
  const fail=await fit({reuseSaved:true,offsetZ:3})
  assert.equal(fail.fit.passed,false)
  const report=JSON.parse(fs.readFileSync(path.join(workspaceDir,'agent','enclosure-fit.json')))
  assert.deepEqual(report.fit,fail.fit)
  assert.ok(!JSON.stringify(report).includes(base64))
  fs.appendFileSync(upload,'changed')
  assert.match((await fit({reuseSaved:true,name},400)).error,/SHA-256/)
  for(const ext of ['stp','STEP']){
    const response=await fit({name:'box.'+ext,base64:Buffer.from(step).toString('base64')})
    assert.equal(response.shell.format,'step')
    assert.equal(response.shell.pointCount,3)
    assert.equal(response.fit.passed,true)
  }
  await api(route+'export',{includeStep3D:1},400)
  const pack=await api(route+'export',{includeStep3D:true,includeNativeGerber:false})
  assert.equal(pack.step3D,false)
  assert.equal(pack.nativeGerber,false)
  assert.match(pack.nativeNote,/嘉立创 PCB/)
})

test('vendor allows only the two Three.js build files, with CSP and traversal protection',async t=>{
  const {url}=await serverFor(t)
  for(const name of ['three.module.js','three.core.js']){
    const res=await fetch(url+'/vendor/three/'+name)
    assert.equal(res.status,200)
    assert.equal(res.headers.get('content-type'),'text/javascript; charset=utf-8')
    assert.match(res.headers.get('content-security-policy'),/default-src 'self'/)
    assert.deepEqual(Buffer.from(await res.arrayBuffer()),fs.readFileSync('node_modules/three/build/'+name))
  }
  for(const name of ['three.cjs','three.webgpu.js','three.module.min.js','%2e%2e%2fsecret.js','../../index.html','%2e%2e/%2e%2e/index.html']){
    const status=await new Promise((resolve,reject)=>{
      http.get(url,{path:'/vendor/three/'+name},res=>{res.resume();resolve(res.statusCode)}).on('error',reject)
    })
    assert.equal(status,404,name)
  }
})

test('offline JLC renderer exports chunked STEP alone or alongside Gerber and keeps valid files on model failure',async t=>{
  const payload=Buffer.from(step+' '.repeat(100001))
  const zip=await new JSZip().file('board.gtl','copper').generateAsync({type:'nodebuffer'})
  const calls=[]
  const eda={
    dmt_Board:{getAllBoardsInfo:async()=>[{pcb:{uuid:'pcb'}}]},
    dmt_EditorControl:{openDocument:async id=>id,waitForDocumentReady:async()=>true},
    pcb_ManufactureData:{
      get3DFile:async(...args)=>{
        calls.push('step')
        assert.deepEqual(args,['Board_3D','step',['Component Model','Via','Silkscreen','Wire In Signal Layer'],'Outfit',true])
        return new Blob([payload])
      },
      getGerberFile:async()=>{calls.push('gerber');return new Blob([zip])},
      getPickAndPlaceFile:async()=>{calls.push('cpl');return new Blob(['cpl'])},
      getBomFile:async()=>{calls.push('bom');return new Blob(['bom'])}
    }
  }
  for(const includeNativeGerber of [false,true]){
    const dir=path.join(temp(t),'exports','pack-test')
    const options={includeNativeGerber,includeStep3D:true}
    const result=await readManufactureData(eda,options)
    assert.deepEqual(calls.splice(0),includeNativeGerber?['gerber','cpl','bom','step']:['step'])
    assert.deepEqual(Buffer.from(result.stepBase64,'base64'),payload)
    const files=await writeManufactureData(result,dir,options)
    assert.deepEqual(fs.readFileSync(files.step3DFile),payload)
    assert.equal(fs.readdirSync(dir).length,includeNativeGerber?4:1)
    const bad={...result,stepBase64:Buffer.from('invalid').toString('base64')}
    const other=path.join(temp(t),'exports','pack-bad'),write=()=>writeManufactureData(bad,other,options)
    if(includeNativeGerber){
      const partial=await write()
      assert.deepEqual(fs.readFileSync(partial.gerberZip),zip)
      assert.equal(partial.step3DFile,undefined)
    }else await assert.rejects(write(),/STEP/)
    assert.ok(!fs.existsSync(path.join(other,'Board_3D.step')))
  }
})

const id='circuilab-ee-calc'
test('built-in tools calculate over both real stdio transports and reject invalid arguments',async t=>{
  const [preset]=createMcpRegistry({dataDir:temp(t)}).listPresets()
  for(const framing of ['ndjson','content-length']){
    await withMcpClient({...preset,framing},async client=>{
      const tools=await client.listTools()
      assert.equal(tools.length,6)
      async function call(name,args){
        const {content,structuredContent,isError}=await client.callTool(name,args)
        assert.ok(!isError,content[0].text)
        assert.deepEqual(JSON.parse(content[0].text),structuredContent)
        return structuredContent
      }
      const trace=await call('ipc2221_trace_width',{currentA:1})
      assert.ok(trace.widthMm>.29&&trace.widthMm<.31)
      near(trace.resistanceOhm*1000,trace.voltageDropMv)
      near(trace.powerLossMw,trace.voltageDropMv)
      assert.ok((await call('ipc2221_trace_width',{currentA:1,layer:'internal'})).widthMm>trace.widthMm)
      const imp=await call('diff_impedance',{})
      near(imp.zDiffOhms,90)
      assert.ok(imp.z0Ohms>60&&imp.gapMm>0)
      const div=await call('voltage_divider_e24',{vin:5,vout:2.5,maxCurrentMa:.25})
      near(div.actualVout,2.5)
      near(div.currentMa,.25)
      assert.deepEqual(div.parts,{top:'C25804',bottom:'C25804'})
      const rc=await call('rc_filter_calc',{rOhm:10000,delayMs:1})
      near(rc.cUf,.1)
      near(rc.cutoffHz,1000/(2*Math.PI))
      near((await call('rc_filter_calc',{cUf:.1,cutoffHz:rc.cutoffHz})).rOhm,10000)
      for(const [ambientC,status] of [[25,'safe'],[30,'warn'],[55,'overheat']]){
        const ldo=await call('ldo_thermal_check',{vin:5,vout:3,currentMa:500,ambientC})
        near(ldo.powerW,1)
        near(ldo.junctionTempC,60+ambientC)
        assert.equal(ldo.status,status)
      }
      for(const [query,part] of [['STM32F103C8T6','C8734'],['5.1kΩ 0603','C269716'],['0.1uF 0805','C49678'],
        ['1N5819','C110032'],['TYPE-C-16P','C165948'],['0603WAF1002T5E','C25804']]){
        const lookup=await call('jlc_basic_lookup',{query})
        assert.equal(lookup.matches[0].part,part)
      }
      assert.equal((await client.callTool('voltage_divider_e24',{vin:2,vout:5})).isError,true)
      assert.equal((await client.callTool('ipc2221_trace_width',{currentA:-1})).isError,true)
    })
  }
})

test('preset installation retains direct thermal checks outside the PCB tool interface',async t=>{
  const dataDir=temp(t),registry=createMcpRegistry({dataDir})
  const [preset]=registry.listPresets()
  assert.equal(preset.installed,false)
  for(const args of [['core/../escape.mjs'],['core/../../evil.js'],['-e','1'],[path.resolve('core/test.js')],['core/link.cmd']]){
    assert.throws(()=>registry.upsert({...preset,args}),/脚本/)
    await assert.rejects(withMcpClient({...preset,args},()=>{}),/脚本/)
  }
  assert.throws(()=>registry.upsert({...preset,env:{NODE_OPTIONS:'--help'}}),/环境/)
  const entry=await registry.installPreset(id)
  assert.ok(entry.builtin&&!entry.allowWrite&&entry.enabled)
  assert.equal(entry.tools.length,6)
  const mcpRegistry=createMcpRegistry({dataDir})
  assert.equal(mcpRegistry.listPresets()[0].installed,true)
  const tool='mcp:'+id+':ldo_thermal_check'
  const result=await runReActAgent({mcpRegistry,prompt:'检查温升',client:({prompt,observations})=>{
    assert.ok(!prompt.includes(tool))
    return observations.length?{summary:'完成'}:{tool,args:{vin:12,vout:3.3,currentMa:300},summary:'估算温升'}
  }})
  assert.equal(JSON.parse(result.observations[0].detail).code,'TOOL_NOT_AUTHORIZED')
  const direct=await mcpRegistry.callTool(id,'ldo_thermal_check',{vin:12,vout:3.3,currentMa:300})
  assert.equal(direct.structuredContent.status,'overheat')
})
test('MCP preset routes report installed state and return public discovery results',async t=>{
  const {api}=await serverFor(t)
  const route='mcp/presets'
  assert.equal((await api(route))[0].installed,false)
  await api(route+'/missing/install',{},400)
  const installed=await api(route+'/'+id+'/install',{})
  assert.equal(installed.tools.length,6)
  assert.deepEqual(installed.env,{})
  assert.equal(installed.command,'__builtin_node__')
  assert.equal((await api(route))[0].installed,true)
  assert.deepEqual(await api('mcp/servers'),[installed])
})
