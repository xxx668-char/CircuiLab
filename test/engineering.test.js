import test from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import fs from 'node:fs'
import path from 'node:path'
import {startServer} from '../server/index.js'
import {parseKicad} from '../core/eda/board-loader.js'
import {pcbTestReply} from './fixtures/pcb-agent-model.mjs'
const pcb='(kicad_pcb (layers (0 "F.Cu" signal) (31 "B.Cu" signal)) (net 1 "3V3") (gr_rect (start 0 0)(end 45 35)(layer "Edge.Cuts")) (footprint "R" (layer "F.Cu")(at 7 9)(property "Reference" "R1") (pad "1" smd rect (at 0 0)(size 1 1)(layers "F.Cu")(net 1 "3V3"))) (segment (start 7 9)(end 28 9)(width 0.2)(layer "F.Cu")(net 1)))'
test('回环服务集成 · 范围检查、模型修复、隔离改板与模块输出',async t=>{
  fs.mkdirSync('tmp/verify',{recursive:true})
  const dataDir=fs.mkdtempSync(path.resolve('tmp/verify/service-'))
  const projectsRoot=path.join(dataDir,'projects')
  const {server,url}=await startServer({dataDir,projectsRoot,headless:true,verifyNative:async()=>({passed:true,drcCount:0,ratlineCount:0})})
  const peer=http.createServer(async(req,res)=>{
    res.setHeader('Content-Type','application/json')
    if(req.url==='/v1/models')return res.end(JSON.stringify({data:[{id:'integration'}]}))
    const reply=await pcbTestReply(req,'3V3',.4,{summary:'输出模块',design:{parts:[
      {ref:'R1',footprint:'R_0603',pins:{1:'',2:'LINK'}},{ref:'R2',footprint:'R_0603',pins:{1:'LINK',2:''}}
    ]}},true)
    res.end(JSON.stringify({choices:[{message:{tool_calls:[{function:{arguments:JSON.stringify(reply)}}]}}]}))
  })
  await new Promise(resolve=>peer.listen(0,'127.0.0.1',resolve))
  t.after(()=>{peer.close();server.close()})
  async function api(route,data){
    const r=await fetch(url+'/api/'+route,data?{method:'POST',body:JSON.stringify(data),headers:{'Content-Type':'application/json'}}:{})
    const json=await r.json()
    assert.ok(r.ok,json.error)
    return json
  }
  const b=await api('boards/open',{text:pcb,name:'control.kicad_pcb'})
  assert.equal((await api('boards/inspect',{boardId:b.id,scope:{nets:['3V3']}})).trackCount,1)
  const options={provider:'relay',baseUrl:'http://127.0.0.1:'+peer.address().port+'/v1',model:'integration',apiKey:'sk-integration'}
  assert.deepEqual(await api('llm/models',options),['integration'])
  async function job(mode){
    const {id}=await api('tasks',{...options,prompt:'电源',mode,target:'kicad',boardId:b.id,scope:{nets:['3V3']}})
    const stream=await (await fetch(url+'/api/tasks/'+id+'/stream',{signal:AbortSignal.timeout(10000)})).text()
    assert.match(stream,/"type":"end"/)
    const task=await api('tasks/'+id)
    assert.equal(task.status,'completed',task.error)
    return task
  }
  const edit=await job('edit')
  assert.equal(edit.steps.filter(s=>s.label==='pcb_apply_plan').length,2)
  assert.equal(edit.result.observations.filter(o=>o.tool==='pcb_apply_plan').map(o=>JSON.parse(o.detail).gate.passed).join(','),'false,true')
  const copy=edit.result.artifact.file
  assert.equal(path.dirname(edit.workspaceDir),projectsRoot)
  assert.equal(path.dirname(copy),path.join(edit.workspaceDir,'revisions','rev-001'))
  assert.equal(parseKicad(fs.readFileSync(copy,'utf8')).tracks[0].width,.4)
  assert.equal(fs.readFileSync((await api('boards/recent'))[0].path,'utf8'),pcb)
  const design=await job('design')
  assert.equal(design.result.artifact.length,2)
  assert.ok(design.result.artifact.every(f=>fs.existsSync(f)))
  const check=await api('llm/test',options)
  assert.ok(check.ok&&check.latencyMs>=0)
  assert.equal(check.model,options.model)
})
