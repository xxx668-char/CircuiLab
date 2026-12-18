// Host-only. Explicit invocation requires the real catalog and headless JLCEDA Pro.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import {randomUUID} from 'node:crypto'
import {createWorkspace,safeCleanup} from '../core/runtime/project-store.js'
import {lookupCatalog} from '../core/eda/jlc-bridge.js'
import {designBoardOnJlc} from '../core/eda/auto-board/index.js'
import {records} from '../core/eda/board-loader.js'
import {sha256} from '../core/eda/modular-edit.js'

const root=path.resolve('tmp/verify-v06')
fs.mkdirSync(root,{recursive:true})
const dataDir=fs.mkdtempSync(path.join(root,'live-'))
try{
  for(const key of ['TEMP','TMP','TMPDIR'])process.env[key]=dataDir
  const workspace=createWorkspace(path.join(dataDir,'projects'),'4-layer LDO',randomUUID())
  const signal=AbortSignal.timeout(900000)
  const catalog=await lookupCatalog(['C6186','C19702','C15850','C25804','C2286','C965799'],{dataDir,signal})
  const pick=(ids,re,count,size='')=>catalog.find(c=>ids.includes(c.part)&&c.pins.length===count&&c.footprint.includes(size)&&
    re.test([c.name,c.manufacturerPart,c.value,c.footprint].join(' ')))
  const ldo=pick(['C6186'],/AMS1117[- ]?3\.3/i,4)
  const cap=pick(['C19702','C15850'],/10\s*[uµμ]F/i,2,'0805')
  const resistor=pick(['C25804'],/10\s*k|10000Ω/i,2)
  const led=pick(['C2286','C965799'],/LED|发光二极管/i,2,'0603')
  assert.ok(ldo&&cap&&resistor&&led,'缺少已核验的稳压器、0805 电容、电阻或 LED')
  const pins=(device,nets)=>Object.fromEntries(device.pins.map(p=>{
    const name=String(p.pinName??'').trim().toUpperCase()
    assert.ok(Object.hasOwn(nets,name),device.part+' 引脚定义无法核对 '+name)
    return [p.pinNumber,nets[name]]
  }))
  const parts=[
    {ref:'U1',part:ldo.part,x:-3,y:0,pins:pins(ldo,{GND:'GND',VIN:'5V',VOUT:'3V3'})},
    {ref:'C1',part:cap.part,x:-9,y:-3,nets:['5V','GND'],near:'U1'},
    {ref:'C2',part:cap.part,x:3,y:3,nets:['3V3','GND'],near:'U1'},
    {ref:'D1',part:led.part,x:9,y:3,pins:pins(led,{A:'3V3',K:'LED_K',C:'LED_K',ANODE:'3V3',CATHODE:'LED_K','+':'3V3','-':'LED_K'})},
    {ref:'R1',part:resistor.part,x:9,y:-3,nets:['LED_K','GND']}
  ]
  const prompt={name:'LDO 3V3',layers:4,innerPowerNet:'3V3',stitchGnd:true,width:32,height:24,parts}
  const result=await designBoardOnJlc({workspace,signal,prompt,lookup:async()=>catalog})
  assert.equal(result.backend,'JLCEDA')
  assert.equal(result.passed,true)
  assert.equal(result.drcCount,0)
  assert.equal(result.ratlineCount,0)
  assert.equal(result.readback,true)
  assert.equal(result.report.layers,4)
  assert.equal(result.report.innerPowerNet,'3V3')
  assert.equal(result.report.geometry.review.parts,parts.length)
  assert.ok(result.report.geometry.review.nets.some(n=>n.net==='3V3'))
  console.log('Routing',JSON.stringify(result.report.geometry.review))
  const file=path.join(workspace,'board','pcb','PCB1.epcb2')
  const bytes=fs.readFileSync(file)
  assert.equal(sha256(bytes),result.artifact.sha256)
  const all=records(bytes.toString('utf8'))
  const rows=all.slice(all.findLastIndex(r=>r.type==='DOCHEAD'&&r.data.docType==='PCB'))
  for(const [layerId,net] of [[15,'GND'],[16,'3V3']]){
    assert.ok(result.board.layers.includes('INNER_'+(layerId-14)))
    const pour=rows.find(r=>r.type==='POUR'&&r.data.layerId===layerId&&r.data.netName===net)
    assert.ok(pour,'missing '+net+' pour')
    assert.ok(rows.some(r=>r.type==='POURED'&&r.data.pourFill?.length&&
      (r.data.layerId===layerId||r.id===JSON.stringify(['POURED',pour.id]))),'missing fill on '+layerId)
  }
  console.log('Verified 4 layers, 0 DRC, 0 ratlines',result.artifact.sha256)
}finally{safeCleanup(dataDir)}
