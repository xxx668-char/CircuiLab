import assert from 'node:assert/strict'
import test from 'node:test'
import fs from 'node:fs'
import path from 'node:path'
import {runReActAgent} from '../core/agent/react-loop.js'
import {applyComponentMove,applyScopedReroute,sha256} from '../core/eda/modular-edit.js'
import {parseBoardText,parseKicad} from '../core/eda/board-loader.js'
import {parseKicadFootprint} from '../core/eda/kicad-bridge.js'
import {runSchematicErc} from '../core/eda/auto-board/erc.js'
import {designBoardOnJlc} from '../core/eda/auto-board/index.js'
import {extents,placeBoard} from '../core/eda/auto-board/placement.js'
import {routeBoard} from '../core/eda/auto-board/router.js'
import {checkLayout} from '../core/eda/auto-board/measure.js'
import {startServer} from '../server/index.js'

fs.mkdirSync('tmp/verify-v02',{recursive:true})
const temp=()=>fs.mkdtempSync(path.resolve('tmp/verify-v02/job-'))
const chip=(ref,x,y,net)=>'(footprint "Test" (at '+x+' '+y+')(layer "F.Cu")(property "Reference" "'+ref+'")(pad "1" smd rect (at 0 0)(size 1 1)(layers "F.Cu")(net '+net+')))'
const text='(kicad_pcb (net 1 "N")(net 2 "GND")(gr_rect (start 0 0)(end 30 20)(layer "Edge.Cuts"))'+
  chip('R1',4,10,1)+chip('R2',26,10,1)+chip('C1',14,10,2)+
  '(segment (start 4 10)(end 26 10)(layer "F.Cu")(width 0.2)(net 1)))'
test('ReAct 三层降级、真实工具观察、只读边界和轮数上限',async()=>{
  const tiers=[],source={text,name:'a.kicad_pcb',board:parseKicad(text)}
  const result=await runReActAgent({source,client:({tier,observations})=>{
    tiers.push(tier)
    if(tier!=='json')return 'invalid'
    if(!observations.length)return {summary:'检查',tool:'pcb_inspect'}
    if(observations.length===1)return {summary:'尝试写入',tool:'move_component_scoped',args:{ref:'R1',dxMm:2}}
    return {summary:'完成'}
  }})
  assert.equal(JSON.parse(result.observations[0].detail).schema,'pcb.task.v1')
  assert.match(result.observations[1].error,/授权/)
  assert.deepEqual(tiers.slice(0,3),['tools','content','json'])
  let n=0
  await assert.rejects(runReActAgent({source,maxTurns:12,client:()=>({summary:String(++n),tool:'pcb_inspect'})}),/上限/)
  assert.equal(n,8)
})
test('移动和旋转的哈希、范围、锁定与原子回滚',async()=>{
  const workspace=temp(),file=path.join(workspace,'original.kicad_pcb')
  fs.writeFileSync(file,text)
  const action={ref:'R1',dxMm:2,dyMm:-3,rotateDeg:90}
  const result=await applyComponentMove(file,action,{workspace,expectedHash:sha256(text)})
  assert.equal(result.file,path.join(workspace,'revisions','rev-001',path.basename(file)))
  const c=parseKicad(result.text).components[0]
  assert.deepEqual([c.x,c.y,c.angle],[6,7,-90])
  for(const opts of [{expectedHash:'bad'},{expectedAfterHash:'bad'},{postCheck:()=>false},{scope:{refs:['R2']}}])
    await assert.rejects(applyComponentMove(file,action,{workspace,...opts}))
  await assert.rejects(applyComponentMove(file,{ref:'R1',dxMm:10},{workspace}),/回滚/)
  await assert.rejects(applyComponentMove(text.replace('(at 4 10)','(locked yes)(at 4 10)'),action),/锁定/)
  assert.equal(sha256(fs.readFileSync(result.file)),result.after)
  assert.equal(fs.readFileSync(file,'utf8'),text)
  assert.equal(parseKicadFootprint(chip('R1',1,2,1)).pads.length,1)
})
test('局部 A* 避让障碍、拒绝越界和回读失败',async()=>{
  const workspace=temp(),action={net:'N',widthMm:.24,layer:'TOP'}
  const r=await applyScopedReroute(text,action,{workspace,scope:{bboxMm:{x1:2,y1:5,x2:28,y2:15}}})
  const b=parseKicad(r.text)
  assert.ok(b.tracks.length>1&&b.tracks.every(t=>t.width===.24&&t.net==='N'))
  assert.ok(b.tracks.some(t=>t.y1!==10))
  for(const opts of [{scope:{nets:['GND']}},{expectedHash:'invalid'},{postCheck:()=>false},{clearanceMm:8}])
    await assert.rejects(applyScopedReroute(text,action,{workspace,...opts}))
  assert.equal(sha256(fs.readFileSync(r.file)),r.after)
})
test('嘉立创嵌入封装、坐标变换与局部重新布线',async()=>{
  const rows=[]
  const add=(type,id,d)=>rows.push(JSON.stringify({type,id,ticket:rows.length+1})+'||'+JSON.stringify(d))
  add('DOCHEAD','f',{docType:'FOOTPRINT',uuid:'f'})
  add('PAD','pad',{num:'1',layerId:1,centerX:0,centerY:0,defaultPad:{width:30,height:30,padType:'RECT'}})
  add('DOCHEAD','b',{docType:'PCB'})
  add('POLY','outline',{layerId:11,path:[0,0,'L',1200,0,1200,-800,0,-800,0,0]})
  for(const [ref,x] of [['J1',200],['J2',1000]]){
    add('COMPONENT',ref,{x,y:-400,layerId:1})
    add('ATTR',ref+'a',{parentId:ref,key:'Footprint',value:'f'})
    add('PAD_NET',JSON.stringify(['PAD_NET',ref,'1']),{padNet:'A'})
  }
  rows.splice(3,0,'{"type":"NET","id":"unused"}||')
  const src=rows.join('|\n')
  const move=await applyComponentMove(src,{ref:'J1',dxMm:2})
  const route=await applyScopedReroute(move.text,{net:'A',widthMm:.25})
  assert.ok(route.text.includes('"unused"}|||'))
  const board=parseBoardText(route.text,'b.epcb2')
  assert.equal(board.pads.length,2)
  assert.ok(board.tracks.length&&board.tracks.every(t=>t.net==='A'))
})
test('同工程会话、修订与并行任务隔离，拒绝工程越界',async t=>{
  const dataDir=temp(),projectsRoot=path.join(dataDir,'projects')
  const {server,url}=await startServer({dataDir,projectsRoot,headless:true})
  t.after(()=>server.close())
  const api=async(route,body,code=200)=>{
    const res=await fetch(url+'/api/'+route,body?{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)}:{})
    const json=await res.json()
    assert.equal(res.status,code,json.error)
    return json
  }
  const b=await api('boards/open',{name:'test.kicad_pcb',text})
  async function job(props){
    const {id}=await api('tasks',{prompt:'查网络 sk-dummy',...props},202)
    await (await fetch(url+'/api/tasks/'+id+'/stream')).text()
    const result=await api('tasks/'+id)
    assert.equal(result.status,'completed',result.error)
    return result
  }
  const first=await job({boardId:b.id})
  const [second,other]=await Promise.all([job({continueInWorkspace:true,projectId:first.projectId}),job({boardId:b.id})])
  assert.equal(first.workspaceDir,second.workspaceDir)
  assert.notEqual(first.workspaceDir,other.workspaceDir)
  assert.equal(second.revision,2)
  for(const rev of ['rev-001','rev-002'])assert.ok(fs.existsSync(path.join(first.workspaceDir,'revisions',rev,'report.md')))
  const history=await api('projects/'+first.projectId+'/conversation')
  assert.equal(history.length,4)
  assert.doesNotMatch(JSON.stringify(history),/sk-dummy/)
  await api('tasks',{prompt:'越界',continueInWorkspace:true,workspaceDir:dataDir,projectId:first.projectId},400)
})
test('真实引脚约束在审批前检查，未确认不绘图',async()=>{
  const workspace=temp(),pins=[{pinNumber:'1',pinName:'1'},{pinNumber:'2',pinName:'2'}]
  const input={parts:[{part:'C1',ref:'C1',nets:['5V','GND']},{part:'C1',ref:'C2',nets:['5V','GND']}]}
  const lookup=async()=>[{part:'C1',name:'Cap',pins,footprint:'0603'}]
  await assert.rejects(designBoardOnJlc({workspace,prompt:input,lookup,requireApproval:true,waitApproval:p=>{
    assert.equal(p.catalogPreview.length,2)
    assert.ok(fs.existsSync(path.join(workspace,'agent','bom.json')))
    assert.ok(!fs.existsSync(path.join(workspace,'board')))
    return false
  }}),/取消/)
  const erc=runSchematicErc({parts:[{ref:'J1',part:'USB',nets:['CC','CC']},{ref:'U1',part:'LDO',nets:['VIN','3V3','GND']}]},
    [{part:'USB',pins:[{pinName:'CC1'},{pinName:'CC2'}]},{part:'LDO',pins:[{pinName:'IN'},{pinName:'OUT'},{pinName:'GND'}]}])
  assert.ok(!erc.ok&&erc.errors.length>=5)
})
test('封装绝对与局部多边形锚点，双层布线与独立连通检查',async()=>{
  for(const u of [0,100]){
    const p={num:'A1B12',layerId:1,centerX:100,centerY:0,defaultPad:{padType:'POLYGON',path:[u-10,-8,'L',u+10,-8,u+10,8,u-10,8]}}
    const {pins}=extents({pads:{J1:[p]}},{ref:'J1',pins:{A1B12:'GND'},rotation:0})
    assert.equal(pins[0].x,2.54)
  }
  const pads=[[-7,1],[7,2],[0,1]].map(([x,layer],i)=>({x,y:0,w:1,h:1,id:String(i),layer,net:'GND',through:i===2}))
  const m={width:22,height:14,pads,paths:[],holes:[],labels:{},vias:[],plane:true}
  await routeBoard(m)
  assert.deepEqual(checkLayout(m).errors,[])
  assert.deepEqual([...new Set(m.paths.map(t=>t.layer))].sort(),[1,2])
  assert.ok(checkLayout({...m,paths:[]}).opens>0)
})

test('离线结构化 KiCad 合成后回读网络与封装',async()=>{
  const workspace=temp()
  const parts=[{ref:'R1',value:'1k',footprint:'R_0603',nets:['IN','OUT'],x:-5,y:0},
    {ref:'R2',value:'10k',footprint:'R_0603',nets:['OUT','IN'],x:5,y:0}]
  const result=await designBoardOnJlc({workspace,target:'kicad',prompt:{parts}})
  assert.equal(result.backend,'KiCad')
  assert.equal(result.board.pads.length,4)
  assert.ok(result.board.tracks.length>0)
  assert.ok(result.artifact.every(f=>fs.existsSync(f)))
  assert.ok(fs.readFileSync(path.join(workspace,'agent/schematic-preview.svg'),'utf8').includes('data-ref="R1"'))
})

test('同一修订内移动、重布、回读和模型修复使用上一步的板图',async()=>{
  const workspace=temp(),source={text,name:'a.kicad_pcb',board:parseKicad(text)}
  let turn=0
  const result=await runReActAgent({workspace,source,mode:'edit',prompt:'检查并调整 N 线宽',
    verifyNative:async()=>({passed:true,drcCount:0,ratlineCount:0}),
    client:({observations})=>{
      turn++
      if(turn===1)return {summary:'检查',tool:'pcb_inspect'}
      if(turn===2){
        const inspected=JSON.parse(observations[0].detail)
        return {summary:'调整线宽',tool:'pcb_apply_plan',args:{snapshot_ref:inspected.snapshot_ref,
          plan:[{op:'set_width',target_ref:inspected.targets.find(t=>t.label==='N').ref,width_mm:.18}]}}
      }
      if(turn===3){
        const applied=JSON.parse(observations.at(-1).detail)
        return {summary:'复核',tool:'pcb_verify',args:{snapshot_ref:applied.gate.snapshot_ref}}
      }
      return {summary:'完成'}
    }})
  assert.equal(JSON.parse(result.observations.at(-1).detail).passed,true)
  assert.equal(parseKicad(fs.readFileSync(result.artifact.file,'utf8')).tracks[0].width,.18)
  assert.equal(result.artifact.before,sha256(text))
  assert.equal(result.artifact.sha256,sha256(fs.readFileSync(result.artifact.file)))
})
test('ERC 覆盖 MCU、晶振负载和无源器件跨接电源轨',()=>{
  const symbol=(part,names)=>({part,name:part,pins:names.map((pinName,i)=>({pinNumber:String(i+1),pinName}))})
  const catalog=[symbol('STM32',['VDD','VSS','NRST','BOOT0']),symbol('XTAL',['1','2']),symbol('R',['1','2'])]
  const {errors}=runSchematicErc({parts:[
    {ref:'U1',part:'STM32',nets:['3V3','','','']},
    {ref:'Y1',part:'XTAL',nets:['OSC_IN','OSC_OUT']},
    {ref:'R1',part:'R',nets:['3V3','5V']}
  ]},catalog)
  for(const phrase of ['VDD','VSS','NRST','BOOT0','晶振负载','电源轨'])assert.ok(errors.some(s=>s.includes(phrase)))
})

test('云库接口丢弃旧属性和不匹配编号，焊盘由 mil 转换为 mm',async()=>{
  const {readCloudDevices,closeSession,invokeSession}=await import('../core/eda/jlc-bridge.js')
  const device={name:'chip',libraryUuid:'lib',footprintName:'QFN',symbolUuid:'s',footprintUuid:'f'}
  const item=(id,supplier,mpn)=>({...device,otherProperty:{'Supplier Part':id,Supplier:supplier,'Manufacturer Part':mpn}})
  const eda={
    lib_Device:{
      getByLcscIds:async id=>item(id,'LCSC',id==='C358687'?'':'part'),
      search:async(...args)=>{
        assert.deepEqual(args.slice(-2),[8,1])
        return [item('C2','','p'),item('C3','LCSC','p')]
      }},
    lib_Symbol:{getGeometry:async()=>({fullBBox:{minX:0},pins:[{pinNumber:'1',x:0,y:1}]})},
    lib_Footprint:{getGeometry:async()=>({pads:[{padNumber:'1',x:100,y:0,width:20,height:10,rotation:0}]})}}
  const items=await readCloudDevices(eda,['C8734','C358687','chip'])
  assert.deepEqual(items.map(v=>v.part),['C8734','C3'])
  assert.equal(items[0].previewPads[0].x,2.54)
  assert.equal(await closeSession('not-owned'),false)
  await assert.rejects(invokeSession('not-owned','return true'),/非本次/)
})

test('顶层阻挡时 A* 使用两个过孔和底层跨越',async()=>{
  const pads=[{id:'A',x:-9,y:0,w:1,h:1,net:'S'},{id:'B',x:9,y:0,w:1,h:1,net:'S'},
    {id:'C',x:0,y:0,w:1,h:13,net:''}]
  const layout={width:26,height:14,pads,paths:[],vias:[],holes:[],labels:{}}
  await routeBoard(layout)
  assert.equal(layout.vias.length,2)
  assert.ok(layout.paths.some(t=>t.layer===2))
  assert.deepEqual(checkLayout(layout).errors,[])
})

test('封装定位孔避让、禁跨检查与细间距安全净距 (>=0.155mm)',async()=>{
  const raw={
    foot:{J1:[
      [{type:'FILL'},{layerId:12,netName:'',path:[['CIRCLE',0,0,11.811]]}],
      [{type:'PAD'},{num:'1',layerId:1,centerX:-100,centerY:80,defaultPad:{padType:'RECT',width:11.811,height:40}}],
      [{type:'PAD'},{num:'2',layerId:1,centerX:100,centerY:80,defaultPad:{padType:'RECT',width:11.811,height:40}}]
    ]},
    pads:{J1:[
      {num:'1',layerId:1,centerX:-100,centerY:80,defaultPad:{padType:'RECT',width:11.811,height:40}},
      {num:'2',layerId:1,centerX:100,centerY:80,defaultPad:{padType:'RECT',width:11.811,height:40}}
    ]}
  }
  const ex=extents(raw,{ref:'J1',pins:{'1':'SIG','2':'GND'},rotation:0})
  assert.equal(ex.slots.length,1)
  assert.equal(ex.slots[0].kind,'disc')
  const placed=placeBoard(raw,{width:24,height:16,parts:[{ref:'J1',x:0,y:0,rotation:0,pins:{'1':'SIG','2':'GND'}}]})
  assert.equal(placed.footprintHoles.length,1)
  const [hx,hy]=[placed.footprintHoles[0].x,placed.footprintHoles[0].y]
  const m={
    width:24,height:16,holes:[],labels:{},paths:[],vias:[],
    footprintHoles:[{kind:'disc',ref:'J1',x:hx,y:hy,r:0.3}],
    pads:{
      'U1.1':{id:'U1.1',ref:'U1',x:hx-4,y:hy,w:0.3,h:1,layer:1,net:'SIG',fine:true,minPitchMm:0.5},
      'U1.2':{id:'U1.2',ref:'U1',x:hx-3.5,y:hy,w:0.3,h:1,layer:1,net:'GND',fine:true,minPitchMm:0.5},
      'U2.1':{id:'U2.1',ref:'U2',x:hx+4,y:hy,w:0.3,h:1,layer:1,net:'SIG',fine:true,minPitchMm:0.5}
    }
  }
  await routeBoard(m)
  const cleanRes=checkLayout(m)
  assert.deepEqual(cleanRes.errors,[])
  assert.ok(cleanRes.clearanceMm>=0.155,'实际净距应 >= 0.155mm: '+cleanRes.clearanceMm)
  assert.ok(checkLayout({...m,paths:[{net:'SIG',layer:1,width:0.2,a:[hx-4,hy],b:[hx+4,hy]}]}).errors.length>0)
})
