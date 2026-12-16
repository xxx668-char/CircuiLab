// Explicit invocation only. The normal Node and browser suites never contact JLC.
import assert from 'node:assert/strict'
import path from 'node:path'
import fs from 'node:fs'
import {randomUUID} from 'node:crypto'
import {createWorkspace} from '../core/runtime/project-store.js'
import {edaStatus,lookupCatalog,formatValidate} from '../core/eda/jlc-bridge.js'
import {makeBlank} from '../core/eda/auto-board/blank.js'
import {designBoardOnJlc} from '../core/eda/auto-board/index.js'
import {parseBoardText} from '../core/eda/board-loader.js'

const root=path.resolve('tmp/verify-v02')
fs.mkdirSync(root,{recursive:true})
const dataDir=fs.mkdtempSync(path.join(root,'live-'))
const projectsRoot=path.join(dataDir,'projects')
const workspace=createWorkspace(projectsRoot,'USB-C regulator',randomUUID())
for(const k of ['TEMP','TMP','TMPDIR'])process.env[k]=dataDir
const signal=AbortSignal.timeout(900000)
const options={dataDir,signal,withEdaLock:fn=>fn()}
assert.equal(edaStatus().available,true)
console.log(edaStatus(),workspace)
const blank=path.join(dataDir,'blank')
makeBlank(blank)
for(const member of ['pcb/PCB1.epcb2','sch/Schematic1/P1.esch2']){
  const result=await formatValidate(path.join(blank,member),options)
  console.log(member,result.summary)
  assert.ok(result.valueOk&&result.summary.error===0&&result.summary.warning===0)
}
const catalog=await lookupCatalog(['C8734','C165948','C6186','C358687'],options)
for(const id of ['C8734','C165948','C6186']){
  const item=catalog.find(c=>c.part===id)
  assert.ok(item?.manufacturerPart&&item.pins.length&&item.symbolUuid&&item.footprintUuid,id)
}
assert.ok(!catalog.some(c=>c.part==='C358687'))
catalog.push(...await lookupCatalog(['C6186','C165948','C8734','C19666','C21190','C15850','C2286','C965799',
  'AMS1117-3.3','TYPE-C-16P','LED 0603 RED','0603 5.1K','0603 1K','10uF 0805'],options))
const choose=(re,n)=>catalog.find(c=>(!n||c.pins.length===n)&&re.test([c.manufacturerPart,c.value,c.name,c.footprint].join(' ')))
const usb=catalog.find(c=>c.pins.some(p=>p.pinName==='CC1')&&c.pins.some(p=>p.pinName==='CC2'))
const ldo=choose(/AMS1117[- ]?3\.3/i),led=choose(/LED|发光二极管/i,2)
const cap=choose(/10\s*[uμµ]F/i,2),cc=choose(/5(?:\.1[Kk]|[Kk]1)|5100/,2),limit=choose(/\b1[kK](?:Ω|\b)|1000Ω/,2)
const parts=[]
function add(ref,item,x,y,role,net,extra={}){
  assert.ok(item,'缺少核验器件 '+role)
  const pins=Object.fromEntries(item.pins.map((p,i)=>[p.pinNumber,net(p.pinName?.toUpperCase()||'',String(p.pinNumber),i)]))
  parts.push({ref,part:item.part,x,y,role,pins,...extra})
}
add('J1',usb,0,-10,'USB-C 5V',(name,num)=>/GND|SHIELD|SHELL|CASE/.test(name)||/^S|^MH/.test(num)?'GND':
  /VBUS|VCC/.test(name)?'VBUS':/^CC[12]$/.test(name)?name:'',{edge:'bottom'})
add('U1',ldo,0,3,'AMS1117-3.3',(name,num)=>/GND/.test(name)||num==='1'?'GND':/VIN|^IN$/.test(name)||num==='3'?'VBUS':'3V3')
const pair=(a,b)=>(name,num,i)=>i?b:a
add('R1',cc,-7,-6,'5.1k',pair('CC1','GND'))
add('R2',cc,7,-6,'5.1k',pair('CC2','GND'))
add('C1',cap,-6,4,'10uF',pair('VBUS','GND'),{near:'U1'})
add('C2',cap,6,4,'10uF',pair('3V3','GND'),{near:'U1'})
add('R3',limit,11,5,'1k',pair('3V3','LED_A'))
add('D1',led,11,1,'Power',(name,num)=>/^(A|ANODE|\+)$/.test(name)?'LED_A':/^(K|C|CATHODE|-)$/.test(name)?'GND':num==='2'?'LED_A':'GND')
const r=await designBoardOnJlc({...options,workspace,prompt:{name:'USB-C 3V3',width:34,height:26,parts},
  lookup:async ids=>catalog.filter(d=>ids.includes(d.part)),emit:(type,e)=>console.log(type,e.steps?.at(-1)?.label||e.plan?.summary)})
assert.equal(r.backend,'JLCEDA')
assert.equal(r.passed,true)
assert.equal(r.drcCount,0)
assert.equal(r.ratlineCount,0)
assert.equal(r.readback,true)
assert.ok(fs.existsSync(path.join(workspace,'agent/schematic-preview.svg')))
const pcb=parseBoardText(fs.readFileSync(r.artifact.file,'utf8'),'PCB1.epcb2')
assert.equal(pcb.components.length,parts.length)
assert.ok(pcb.pads.length&&pcb.tracks.length)
console.log(JSON.stringify(r.report))
