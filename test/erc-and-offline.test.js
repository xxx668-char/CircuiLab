import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import {runSchematicErc} from '../core/eda/auto-board/erc.js'
import {prepareDesign} from '../core/eda/auto-board/index.js'
import {verifyRequest} from '../core/eda/auto-board/circuit-ir.js'
import {safeCleanup} from '../core/runtime/project-store.js'
import {startServer} from '../server/index.js'

test('a connector mentioning STM32 still leaves the real MCU boot bias checked',()=>{
  const symbol=(part,name,footprint,names)=>({part,name,footprint,
    pins:names.map((pinName,i)=>({pinNumber:String(i+1),pinName}))})
  const catalog=[
    symbol('cpu','STM32F103C8T6','LQFP-48',['VDD','VSS','NRST','BOOT0']),
    symbol('swd','STM32 SWD debug connector','HDR-TH-1X5',['VDD','GND','SWDIO','SWCLK','NRST']),
    symbol('cap','Capacitor','0603',['1','2']),
    symbol('res','Resistor','0603',['1','2'])
  ]
  const design={parts:[{ref:'U1',part:'cpu',nets:['3V3','GND','RESET','BOOT0']},
    {ref:'J1',part:'swd',nets:['3V3','GND','SWDIO','SWCLK','RESET']},
    {ref:'C1',part:'cap',nets:['3V3','GND']},{ref:'R1',part:'res',nets:['BOOT0','GND']}]}
  assert.deepEqual(runSchematicErc(design,catalog).errors,[])
  design.parts.pop()
  assert.deepEqual(runSchematicErc(design,catalog).errors,['U1 BOOT0 悬空，需要下拉电阻或跳线排针'])
  assert.throws(()=>verifyRequest({parts:[{ref:'J1',part:'swd',pins:{}}]},
    catalog.map(part=>part.part==='swd'?{...part,name:'STM32F103C8T6 SWD connector'}:part),
    {model:'STM32F103C8T6'}),/LQFP-48/)
})

test('explicit offline planning stops before model or cloud lookup, while a local plan remains usable',async t=>{
  fs.mkdirSync('tmp',{recursive:true})
  const workspace=fs.mkdtempSync(path.resolve('tmp/offline-plan-'))
  t.after(()=>safeCleanup(workspace))
  const noNetwork=()=>assert.fail('offline planning attempted a network call')
  const opts={workspace,lookup:noNetwork,client:noNetwork}
  const prompt='设计 STM32F103C8T6 最小系统。不联网画 DIP44 引脚'
  await assert.rejects(prepareDesign({...opts,prompt}),/要求不联网/)
  const componentPlan={parts:[
    {ref:'R1',footprint:'R_0603',pins:{1:'',2:'LINK'}},
    {ref:'R2',footprint:'R_0603',pins:{1:'LINK',2:''}}
  ]}
  const result=await prepareDesign({...opts,prompt:'用本地结构化方案。不联网',componentPlan})
  assert.equal(result.backend,'KiCad')
  const {url,server}=await startServer({dataDir:path.join(workspace,'service'),projectsRoot:path.join(workspace,'projects'),
    lookup:noNetwork,headless:true})
  t.after(()=>{server.closeAllConnections();server.close()})
  const response=await fetch(url+'/api/tasks',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({
    prompt,mode:'design',target:'auto',provider:'relay',baseUrl:'http://127.0.0.1:1/v1',model:'unused'
  })})
  assert.equal(response.status,400)
  assert.match((await response.json()).error,/要求不联网/)
  assert.deepEqual(await (await fetch(url+'/api/tasks')).json(),[])
})
