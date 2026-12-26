// Offline only. These records exercise the exact editor save boundary without
// launching either EDA or certifying any geometry against native design rules.
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import {mergeJlcFills} from '../core/eda/mentor-native.js'
import {sha256} from '../core/eda/modular-edit.js'
import {safeCleanup} from '../core/runtime/project-store.js'
import {createMentor} from '../server/mentor.js'

const pour=(id,layerId)=>({type:'POUR',id,data:{
  partitionId:'',groupId:0,netName:'GND',layerId,width:.2,order:1,locked:false,
  path:[[0,0,'L',0,10,10,10,10,0,0,0]],keepIsland:false,pourType:{pourType:'SOLID',fineness:8}
}})
const filled=(id,x)=>({type:'POURED',id:JSON.stringify(['POURED',id]),data:{
  marker:'preserved',pourFill:[
    {id:1,strokeWidth:0,fill:true,path:[[x,1,'L',x,8,8,8,8,1,x,1]]},
    {id:2,strokeWidth:1,fill:false,path:[[5,3,'ARC',180,5,5,'ARC',180,5,3],[6,3,'L',6,5]]}
  ]
}})
function rows(){
  return [
    {type:'DOCHEAD',data:{docType:'FOOTPRINT',uuid:'symbol-a'}},
    {type:'DOCHEAD',data:{docType:'PCB',uuid:'pcb-a'}},
    {type:'META',data:{title:'PCB1'}},
    {type:'LINE',id:'trace',data:{layerId:1,startX:2,startY:4,endX:8,endY:4,netName:'A',width:4,locked:true}},
    pour('top',1),pour('bottom',2),filled('top',1),filled('bottom',2)
  ]
}
const encode=rs=>rs.map(({type,id,data},i)=>
  JSON.stringify({type,id,ticket:i+1})+'||'+JSON.stringify(data)+'|').join('\r\n')
const original=encode(rows())
function rejectEither(edit,reason){
  const changed=rows()
  edit(changed)
  const source=encode(changed)
  assert.throws(()=>mergeJlcFills(source,original),reason+' (source)')
  assert.throws(()=>mergeJlcFills(original,source),reason+' (saved)')
}
test('repour · merge by copper ID and preserve original objects, locked geometry and metadata byte for byte',()=>{
  const edited=rows()
  edited[1].data.updateTime=123
  edited[2].data.title='Editor metadata'
  edited[3].data.startX=2.00001
  edited[3].data.locked=false
  edited.splice(6,2,filled('bottom',3),filled('top',4))
  edited[6].data.marker='ignore editor annotation'
  const expected=rows()
  expected.splice(6,2,filled('top',4),filled('bottom',3))
  assert.deepEqual(mergeJlcFills(original,encode(edited)),{count:2,text:encode(expected)})
  assert.deepEqual(mergeJlcFills(original,original),{count:2,text:original})
})
test('repour · require one matching PCB document and a one-to-one set of copper and fill IDs',()=>{
  rejectEither(rs=>rs.splice(1,1),'no PCB')
  rejectEither(rs=>rs.splice(1,0,{type:'DOCHEAD',data:{docType:'PCB',uuid:'extra'}}),'multiple PCBs')
  rejectEither(rs=>{rs[1].data.uuid='other'},'wrong document')
  rejectEither(rs=>rs.splice(4,4),'no pours')
  rejectEither(rs=>rs.pop(),'missing fill')
  rejectEither(rs=>rs.push(pour('top',1)),'duplicate copper')
  rejectEither(rs=>rs.push(filled('top',4)),'duplicate fill')
  rejectEither(rs=>{rs[6]=filled('other',1)},'orphan fill')
  rejectEither(rs=>{rs[6].id='["OTHER","top"]'},'wrong fill type')
  rejectEither(rs=>{rs[6].id='not json'},'malformed compound ID')
  rejectEither(rs=>{rs[4]=pour('new',1);rs[6]=filled('new',1)},'replaced copper ID')
})
test('repour · reject locked, grouped, switched or reshaped pours on either side',()=>{
  for(const [key,value] of Object.entries({
    locked:true,groupId:8,partitionId:'other',netName:'VDD',layerId:15,width:.25,order:3,
    path:[[0,0,'L',0,12,10,12,10,0,0,0]],keepIsland:true,pourType:{pourType:'SOLID',fineness:4}
  }))rejectEither(rs=>{rs[4].data[key]=value},key)
})
test('repour · identical incomplete boundaries do not constitute evidence of a matching pour',()=>{
  for(const key of ['netName','layerId','path','width']){
    const incomplete=rows()
    delete incomplete[4].data[key]
    const input=encode(incomplete)
    assert.throws(()=>mergeJlcFills(input,input),key)
  }
})
test('repour · reject malformed copper-fill fragments, including a broken inner path in a valid list',()=>{
  rejectEither(rs=>{rs[6].data.pourFill=[]},'no fragments')
  for(const [key,value] of [
    ['fill',0],['fill','false'],['strokeWidth',-1],['strokeWidth',null],['path',[]],
    ['path',[[]]],['path',[[1,2,'L',3,4],[]]],['path',[1,2,'L',3,4]],['path',[[1,2,'L',null,4]]]
  ])rejectEither(rs=>{rs[6].data.pourFill[1][key]=value},key+' '+JSON.stringify(value))
  assert.throws(()=>mergeJlcFills(original,original.replace('[5,3,"ARC"','[5,1e999,"ARC"')))
})
for(const format of ['KiCad','JLC locked zone'])test('repour · '+format+' rejected before any check or write',async t=>{
  fs.mkdirSync('tmp',{recursive:true})
  const workspace=fs.mkdtempSync(path.resolve('tmp/mentor-repour-'))
  t.after(()=>safeCleanup(workspace))
  const ki=format==='KiCad'
  const file=path.join(workspace,ki?'source.kicad_pcb':'input/pcb/PCB1.epcb2'),name=path.basename(file)
  const board=rows()
  board[3].data={layerId:1,netName:'A',startX:200,startY:-100,endX:600,endY:-100,width:4,locked:false}
  board[4].data.locked=true
  board.push({type:'POLY',id:'edge',data:{layerId:11,path:['R',0,0,1000,600]}})
  const text=ki?fs.readFileSync('examples/circuilab-kicad-demo/circuilab-demo-narrow.kicad_pcb','utf8'):encode(board)
  if(!ki){
    fs.mkdirSync(path.dirname(file),{recursive:true})
    fs.writeFileSync(path.join(workspace,'input','Circuit.eprj3'),'{}')
  }
  fs.writeFileSync(file,text)
  let calls=0
  const run=createMentor({
    project:()=>({workspace,row:{path:file}}),
    editable:()=>({file,name,text,sha256:sha256(text),board:{revision:0}}),
    revising:new Set(),withEdaLock:()=>{calls++;throw Error('Unexpected EDA lock')},
    verify:()=>{calls++;throw Error('Unexpected check')}
  })
  const mentor=(op,body)=>run(op,{projectId:'test',...body},new AbortController().signal)
  const scan=await mentor('inspect')
  const {previewId}=await mentor('preview',{sourceHash:scan.sourceHash,findingId:scan.findings.find(f=>f.kind==='width').id})
  const saved=await mentor('apply',{previewId})
  const before=fs.readFileSync(saved.file)
  assert.equal(saved.canRepour,false)
  const ref={revisionId:saved.revisionId}
  await assert.rejects(mentor('verify',{...ref,repour:true}),/重铺铜/)
  assert.equal(calls,0)
  assert.deepEqual(fs.readFileSync(saved.file),before)
  assert.equal(fs.readFileSync(file,'utf8'),text)
  const report=await mentor('report',ref)
  assert.equal(report.status,'pending')
  assert.deepEqual(report.checks,[])
})
