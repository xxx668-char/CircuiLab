// Host-only integration check. Deliberately outside test/*.test.js.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import {randomUUID} from 'node:crypto'
import {createWorkspace} from '../core/runtime/project-store.js'
import {edaStatus,lookupCatalog} from '../core/eda/jlc-bridge.js'
import {designBoardOnJlc} from '../core/eda/auto-board/index.js'
import {runSchematicErc} from '../core/eda/auto-board/erc.js'
import {parseBoardText} from '../core/eda/board-loader.js'

const root=path.resolve('tmp/verify-v03')
fs.mkdirSync(root,{recursive:true})
const dataDir=fs.mkdtempSync(path.join(root,'live-'))
for(const key of ['TEMP','TMP','TMPDIR'])process.env[key]=dataDir
const workspace=createWorkspace(path.join(dataDir,'projects'),'STM32 USB-C',randomUUID())
const options={dataDir,signal:AbortSignal.timeout(1200000),withEdaLock:fn=>fn()}
assert.ok(edaStatus().available,'需要嘉立创专业版 CLI')
console.log(workspace)
const catalog=await lookupCatalog(['C8734','C165948','C6186','C13738','C1653','C14663','C15850',
  'C269716','C25804','C21190','C965799','8MHz 3225','8MHz 晶振','8MHz SMD','22pF 0603',
  '100nF 0603','10uF 0805','5.1K 0603','10K 0603','1K 0603','LED 0603 RED','1x4 2.54mm 排针'],options)
const label=c=>[c.value,c.name,c.manufacturerPart,c.footprint].join(' ')
const verified=c=>c.manufacturerPart&&c.pins?.length&&c.symbolUuid&&c.footprintUuid
const exact=id=>catalog.find(c=>verified(c)&&c.part===id)
const two=(value,size='0603')=>catalog.find(c=>verified(c)&&c.pins.length===2&&
  c.footprint.includes(size)&&value.test(label(c)))
const mcu=exact('C8734'),usb=exact('C165948'),ldo=exact('C6186')
assert.match(mcu?.manufacturerPart??'',/STM32F103C8T6/i)
assert.equal(mcu.pins.length,48)
assert.ok(usb?.pins.some(p=>p.pinName==='CC1'))
assert.match(label(ldo),/AMS1117[- ]?3\.3/i)
const crystal=catalog.find(c=>verified(c)&&[2,4].includes(c.pins.length)&&
  /(?:^|[^\d.])8(?:\.0+)?\s*MHz/i.test(label(c))&&/晶振|谐振器|CRYSTAL|XTAL|X[FL]|3225|HC-?49/i.test(label(c))&&
  !/有源|OSCILLATOR|THROUGH|[-_]TH(?:\b|_)/i.test(label(c))&&!c.previewPads?.some(p=>p.drill>0)&&
  !c.pins.some(p=>/VDD|VCC|ENAB/i.test(p.pinName)))
assert.ok(crystal,'找不到已核验的 8 MHz 无源贴片晶振')
const load=two(/(?:^|\D)22\s*pF/i),bypass=two(/(?:^|\D)(?:100\s*n|0\.1\s*[uµμ])F/i)
const bulk=two(/(?:^|\D)10\s*[uµμ]F/i,'0805')
const cc=two(/(?:^|\D)(?:5\.1k|5k1|5100Ω)/i),pull=two(/(?:^|[^\d.])(?:10k|10000Ω)/i)
const limit=two(/(?:^|[^\d.])(?:1k(?:Ω|\b)|1000Ω)/i)
const led=exact('C965799')??two(/LED|发光二极管/i)
const parts=[]
function add(ref,item,x,y,role,map,extra={}){
  assert.ok(item&&verified(item),ref+' 缺少已核验器件 '+role)
  const pins=Object.fromEntries(item.pins.map((p,i)=>[p.pinNumber,map(String(p.pinName??'').toUpperCase().trim(),String(p.pinNumber),i)]))
  parts.push({ref,part:item.part,x,y,role,pins,group:'MCU',...extra})
  console.log(ref,item.part,item.manufacturerPart,item.footprint,JSON.stringify(pins))
  return pins
}
const pair=(a,b)=>(_name,_num,i)=>i?b:a
const debug=catalog.find(c=>verified(c)&&c.pins.length===4&&/排针|PINHD|PIN HEADER/i.test(label(c))&&
  /1[X*]0?4/i.test(label(c))&&c.pins.every(p=>/^[1-4]$/.test(p.pinNumber)))
const cpu=add('U1',mcu,3,3,'STM32F103C8T6',name=>{
  if(/^(VSS|VSSA|GND)/.test(name))return 'GND'
  if(/^(VDD|VDDA|VBAT)/.test(name))return '3V3'
  if(/NRST/.test(name))return 'NRST'
  if(/BOOT0/.test(name))return 'BOOT0'
  if(/^PD0(?!\d)|^OSC_IN/.test(name))return 'OSC_IN'
  if(/^PD1(?!\d)|^OSC_OUT/.test(name))return 'OSC_OUT'
  if(/^PA11/.test(name))return 'USB_DM'
  if(/^PA12/.test(name))return 'USB_DP'
  if(debug&&(/^PA13/.test(name)||name.includes('SWDIO')))return 'SWDIO'
  if(debug&&(/^PA14/.test(name)||name.includes('SWCLK')))return 'SWCLK'
  return ''
},{rotation:-90})
for(const [net,nums] of Object.entries({'3V3':[1,9,24,36,48],GND:[8,23,35,47],NRST:[7],BOOT0:[44],
  OSC_IN:[5],OSC_OUT:[6],USB_DM:[32],USB_DP:[33],...(debug?{SWDIO:[34],SWCLK:[37]}:{})}))
  for(const n of nums)assert.equal(cpu[n],net,'U1.'+n)
if(debug)add('J2',debug,16,12,'SWD',(_,n)=>['','3V3','SWDIO','GND','SWCLK'][n])
else console.log('未找到已核验的 SWD 排针，PA13 和 PA14 标记为 NC')
const port=add('J1',usb,3,-16,'USB-C 16P',(name,num)=>
  /GND|SHIELD|SHELL|CASE|^EH$/.test(name)||/^S|^MH/.test(num)?'GND':
  /VBUS|VCC/.test(name)?'VBUS':/^CC[12]$/.test(name)?name:
  /^D[P+][12]$/.test(name)?'USB_DP':/^D[NM-][12]$/.test(name)?'USB_DM':'',{edge:'bottom',group:'USB-C'})
for(const n of ['USB_DP','USB_DM'])assert.equal(Object.values(port).filter(net=>net===n).length,2)
add('U2',ldo,-13,-3,'AMS1117-3.3',(name,num)=>/GND/.test(name)||num==='1'?'GND':
  /VIN|^IN$/.test(name)||num==='3'?'VBUS':'3V3',{group:'Power'})
const sorted=crystal.pins.slice().sort((a,b)=>Number(a.pinNumber)-Number(b.pinNumber))
let active=sorted.filter(p=>!/GND|CASE|SHIELD|^NC|^VSS/i.test(p.pinName))
if(active.length===4&&sorted.every((p,i)=>Number(p.pinNumber)===i+1))active=[sorted[0],sorted[2]]
assert.equal(active.length,2,'晶振外壳脚定义不明确')
add('Y1',crystal,3,11,'HSE 8 MHz',(_,num)=>String(active[0].pinNumber)===num?'OSC_IN':
  String(active[1].pinNumber)===num?'OSC_OUT':'GND',{near:'U1',group:'HSE'})
for(const [i,net] of ['OSC_IN','OSC_OUT'].entries())add('C'+(i+1),load,1+i*4,12,'22pF',pair(net,'GND'),{near:'Y1',group:'HSE'})
for(const [i,[x,y,net]] of [[-2,0,'3V3'],[8,4,'3V3'],[0,8,'3V3'],[-11,-7,'VBUS']].entries())
  add('C'+(i+3),bypass,x,y,i===2?'VDDA 100nF':'100nF',pair(net,'GND'),{near:i===3?'U2':'U1',group:'Bypass'})
for(const [i,net] of ['VBUS','3V3'].entries())add('C'+(i+7),bulk,-16,-6+i*7,'10uF',pair(net,'GND'),{near:'U2',group:'Power'})
add('R1',cc,-5,-13,'5.1k',pair('CC1','GND'),{group:'USB-C'})
add('R2',cc,11,-13,'5.1k',pair('CC2','GND'),{group:'USB-C'})
add('R3',pull,9,10,'10k NRST',pair('3V3','NRST'))
add('R4',pull,-5,5,'10k BOOT0',pair('BOOT0','GND'))
add('R5',limit,16,-2,'1k',pair('3V3','LED_A'),{group:'Power'})
add('D1',led,16,-6,'Power LED',(name,num)=>/^(A|ANODE|\+)$/.test(name)?'LED_A':
  /^(K|C|CATHODE|-)$/.test(name)?'GND':num==='2'?'LED_A':'GND',{group:'Power'})
const design={name:'STM32F103 USB-C',width:54,height:42,parts,stitchGnd:true}
const erc=runSchematicErc(design,catalog)
assert.deepEqual(erc.errors,[])
const r=await designBoardOnJlc({...options,workspace,prompt:design,lookup:async ids=>catalog.filter(d=>ids.includes(d.part)),
  emit:(type,event)=>console.log(type,event.steps?.at(-1)?.label??event.plan?.summary)})
console.log(JSON.stringify(r.report,null,2))
assert.equal(r.backend,'JLCEDA')
assert.equal(r.passed,true)
assert.equal(r.drcCount,0)
assert.equal(r.ratlineCount,0)
assert.equal(r.readback,true)
assert.ok(r.diffPairs.some(p=>p.pos==='USB_DP'&&p.neg==='USB_DM'&&p.lenPosMm>0&&p.lenNegMm>0))
assert.ok(fs.existsSync(path.join(workspace,'agent/schematic-preview.svg')))
const pcb=parseBoardText(fs.readFileSync(r.artifact.file,'utf8'),'PCB1.epcb2')
assert.equal(pcb.components.length,parts.length)
assert.ok(pcb.components.length>=14)
