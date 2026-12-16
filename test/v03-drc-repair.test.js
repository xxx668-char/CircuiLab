import test from 'node:test'
import assert from 'node:assert/strict'
import {parseDrcFeedback,buildRepairAttempt} from '../core/eda/auto-board/drc-repair.js'
import {routeBoard,LayoutConflict,addGndStitchingVias} from '../core/eda/auto-board/router.js'
import {placeBoard} from '../core/eda/auto-board/placement.js'
import {checkLayout} from '../core/eda/auto-board/measure.js'
import {localCatalog,synthesizeKicad} from '../core/eda/auto-board/kicad.js'
import {parseKicad} from '../core/eda/board-loader.js'
import {runSchematicErc} from '../core/eda/auto-board/erc.js'
import {sheetLayout,compareNetlist} from '../core/eda/auto-board/sheet.js'

const pad=(id,x,y,net,layer=1)=>({id,ref:id.split('.')[0],x,y,w:0.8,h:0.8,net,layer})
const layout=pads=>({width:30,height:22,pads,paths:[],vias:[],holes:[],labels:{}})

test('DRC mil conversion, pad/trace association, slot hints, late growth and internal errors',()=>{
  const m=layout([pad('U1.1',2.54,-1.27,'USB_DP'),pad('J1.1',-5.08,0,'GND')])
  m.paths.push({net:'USB_DM',a:[0,-1],b:[5,-1],width:0.18,layer:1})
  const feedback=parseDrcFeedback(new LayoutConflict('DRC',{drcCount:2,ratlineCount:0,
    groups:[{name:'safeClearance',count:1}],sampleViolations:[
      {rule:'safeClearance',position:{x:100,y:-50},minDistance:6,clearance:5,obj1Type:'Pad',obj2Type:'Line',layerIds:[1]},
      {obj1Type:'Slot Region',position:{x:-200,y:0},layerIds:[1,2]}
    ]}),m)
  assert.deepEqual(feedback.avoidZones.map(({x,y,layer})=>[x,y,layer]),[[2.54,-1.27,1],[-5.08,0,3]])
  assert.deepEqual(feedback.extraGapRefs,['U1','J1'])
  assert.ok(feedback.priorityNets.includes('USB_DP')&&feedback.priorityNets.includes('USB_DM'))
  assert.ok(feedback.clearanceBoostMm>=0.015&&feedback.clearanceBoostMm<=0.02)
  for(const i of [1,2,3]){
    const r=buildRepairAttempt(feedback,i)
    assert.deepEqual(r.repairAvoid,feedback.avoidZones)
    assert.equal(r.widenBoard,i>=3)
  }
  const conflict=new LayoutConflict('几何预检失败 '+JSON.stringify(checkLayout(m).errors))
  const local=parseDrcFeedback(conflict,m)
  assert.ok(local.extraGapRefs.includes('U1')&&local.priorityNets.includes('USB_DM')&&local.avoidZones.length)
  assert.ok(parseDrcFeedback({errors:[['open','CC1',[['J1.1']]]]},m).priorityNets.includes('CC1'))
})

test('differential routing order, pair recognition, top preference and measured length',async()=>{
  const nets=['USB_DP','USB_DM','CC1','OSC_IN','GND','D+']
  const m=layout(nets.flatMap((net,k)=>[-1,1].map(d=>pad('P'+d+'.'+k,d*8,k*3-8,net))))
  const order=[]
  m.priorityNets=['GND','CC1']
  await routeBoard(m,{onNet:({net})=>order.push(net)})
  assert.deepEqual(order,['OSC_IN','CC1','USB_DM','USB_DP','D+','GND'])
  assert.deepEqual(m.diffPairs,[{pos:'USB_DP',neg:'USB_DM'}])
  const pair=m.paths.filter(p=>p.net.startsWith('USB'))
  assert.ok(pair.length>=2&&pair.every(p=>p.layer===1&&p.width===0.18))
  const check=checkLayout(m)
  assert.deepEqual(check.errors,[])
  assert.deepEqual(check.diffPairs,[{pos:'USB_DP',neg:'USB_DM',lenPosMm:16,lenNegMm:16,deltaMm:0}])
  m.paths.push({net:'USB_DP',a:[8,-8],b:[9,-8],layer:1,width:0.18})
  assert.equal(checkLayout(m).diffPairs[0].deltaMm,1)
})

test('crystal guard detours on the opposite layer, targeted zones leave pin escapes',async()=>{
  async function run(name,attempt=0,repairAvoid=[]){
    const m=layout([pad('J1.1',-10,0,'DATA',2),pad('J2.1',10,0,'DATA',2),
      pad('U1.1',-3,0,name),pad('Y1.1',3,0,name)])
    m.repairAvoid=repairAvoid
    await routeBoard(m,{attempt})
    assert.deepEqual(checkLayout(m).errors,[])
    return m.paths.filter(p=>p.net==='DATA').some(p=>p.a[1]||p.b[1])
  }
  assert.equal(await run('A'),false)
  assert.equal(await run('XTAL_IN'),true)
  for(const attempt of [1,2])assert.equal(await run('A',attempt,[{x:0,y:0,r:1.5,layer:2},{x:10,y:0}]),true)
  assert.equal(await run('A',2,[{x:0,y:0,r:1.5,layer:1}]),false)
})

test('stitching checks both layers, all copper, slots, mounts and board edge without masking opens',async()=>{
  const m=layout([pad('U1.1',-7.5,5.5,'GND'),pad('J1.1',7.5,5.5,'GND'),
    pad('U2.1',-10,0,'N'),pad('J2.1',10,0,'N')])
  m.plane=true
  m.holes=[[-10,-6]]
  m.footprintHoles=[{kind:'disc',x:7.5,y:-5.5,r:0.5},{kind:'box',x0:-1,x1:1,y0:-8,y1:-6}]
  await routeBoard(m)
  assert.equal(m.vias.length,0)
  const count=addGndStitchingVias(m)
  assert.ok(count>=4&&count<=12)
  const report=checkLayout(m)
  assert.equal(report.stitchVias,count)
  assert.deepEqual(report.errors,[])
  for(const {net,x,y,hole,diam} of m.vias){
    assert.deepEqual([net,hole,diam],['GND',0.3,0.65])
    assert.ok(Math.min(15-Math.abs(x),11-Math.abs(y))>=0.85)
    assert.ok(Math.hypot(x+10,y+6)>=3.8&&Math.hypot(x-7.5,y+5.5)>=1.205)
    assert.ok(Math.hypot(Math.max(0,Math.abs(x)-1),Math.max(0,Math.abs(y+7)-1))>=0.705)
    for(const p of m.pads)assert.ok(Math.hypot(Math.max(0,Math.abs(p.x-x)-0.4),Math.max(0,Math.abs(p.y-y)-0.4))>=0.705)
    for(const p of m.paths){
      const u=Math.min(Math.max(x,Math.min(p.a[0],p.b[0])),Math.max(p.a[0],p.b[0]))
      assert.ok(Math.hypot(x-u,y-p.a[1])>=0.705+p.width/2)
    }
  }
  assert.equal(checkLayout({...m,paths:[]}).opens,2)
  const small=layout([pad('U1.1',0,0,'GND')])
  small.plane=true
  small.stitchGnd=true
  await routeBoard(small)
  assert.ok(checkLayout(small).stitchVias>=4)
})

test('crystal capacitor follows Y1, local spacing, fixed size and fallback growth',()=>{
  const parts=['U1','C1','Y1'].map(ref=>({ref,x:0,y:0,rotation:0,pins:{1:'OSC_IN'}}))
  const raw={pads:Object.fromEntries(parts.map(({ref})=>[ref,[{num:'1',centerX:0,centerY:0,layerId:1,
    defaultPad:{padType:'RECT',width:40,height:40}}]]))}
  const design={parts,width:30,height:20}
  const m=placeBoard(raw,design)
  const distance=(model,a,b)=>Math.hypot(...model.pos[a].slice(0,2).map((v,i)=>v-model.pos[b][i]))
  assert.ok(distance(m,'C1','Y1')<distance(m,'C1','U1'))
  const spaced=placeBoard(raw,design,1,{extraGapRefs:new Set(['Y1']),widenBoard:false})
  assert.equal(spaced.width,30)
  assert.ok(distance(spaced,'Y1','U1')>distance(m,'Y1','U1'))
  assert.equal(placeBoard(raw,design,1).width,34)
  assert.equal(placeBoard(raw,{...design,fixedSize:true},3).width,30)
})

test('KiCad default and optional GND/PWR stackup round-trip',async()=>{
  const parts=[-1,1].map((d,i)=>({part:'C',ref:'C'+(i+1),footprint:'C_0603',device:'100nF',
    pins:{1:'3V3',2:'GND'},pinNames:{},rotation:0,x:5*d,y:0}))
  for(const layers of [2,4]){
    const {pcb,geometry}=await synthesizeKicad({width:32,height:20,parts,layers},localCatalog(parts))
    assert.equal(parseKicad(pcb).layers.length,layers)
    assert.deepEqual(geometry.errors,[])
    if(layers===4){
      assert.match(pcb,/In1.Cu" power "GND"/)
      assert.match(pcb,/In2.Cu" power "PWR"/)
      assert.equal((pcb.match(/\(zone /g)??[]).length,2)
    }
  }
})

test('48-pin fine pitch breakout automatically stitches only a ground plane',async()=>{
  const pins=Array.from({length:48},(_,i)=>{
    const k=Math.floor(i/12),t=i%12*0.5-2.75
    const [x,y]=[[-4.4,-t],[t,-4.4],[4.4,t],[-t,4.4]][k]
    const net=({4:'OSC_IN',5:'OSC_OUT',7:'GND',31:'USB_DM',32:'USB_DP',34:'GND'})[i]??''
    return {...pad('U1.'+(i+1),x,y,net),w:k%2?0.3:1.5,h:k%2?1.5:0.3,center:[0,0],minPitchMm:0.5,fine:true}
  })
  const m=layout([...pins,pad('Y1.1',-8,1,'OSC_IN'),pad('Y1.2',-8,-1,'OSC_OUT'),
    pad('J1.1',10,1,'USB_DM'),pad('J1.2',10,3,'USB_DP')])
  m.plane=true
  await routeBoard(m)
  const summary=checkLayout(m)
  assert.deepEqual(summary.errors,[])
  assert.ok(summary.stitchVias>=4)
  assert.ok(m.paths.some(p=>p.net==='USB_DP'&&p.width===0.15))
  assert.ok(m.vias.filter(v=>v.stitch).every(v=>Math.max(Math.abs(v.x),Math.abs(v.y))>5.6))
  const bare={...m,paths:[],vias:[],plane:false,stitchGnd:true}
  await routeBoard(bare)
  assert.equal(checkLayout(bare).stitchVias,0)
  assert.ok(!bare.vias.some(v=>v.stitch))
})

test('48-pin sheet, numbered supplies and strict numeric netlist readback',()=>{
  const names=['VDD_1','VSS_1','VDDA','VSSA','VBAT','NRST','BOOT0','PA11','PA12','SWDIO','SWCLK','VDD_2','VSS_2','VDD_3','VSS_3']
  const nets=['3V3','GND','3V3','GND','3V3','NRST','GND','USB_DM','USB_DP','SWDIO','SWCLK','3V3','GND','3V3','GND']
  const pins=Array.from({length:48},(_,i)=>({pinName:names[i]??'IO'+i,pinNumber:i+1,x:i<24?-100:100,y:i%24*10-120,side:i<24?'LEFT':'RIGHT'}))
  const chip={ref:'U1',part:'C8734',role:'STM32',group:'Core',pins:Object.fromEntries(pins.map((p,i)=>[p.pinNumber,nets[i]??'']))}
  const catalog=[{part:chip.part,name:'STM32',pins,bounds:{minX:-100,minY:-130,maxX:100,maxY:130}},
    {part:'cap',pins:[{pinNumber:1},{pinNumber:2}]}]
  const plan={parts:[chip]}
  const cell=sheetLayout(plan,catalog).cells[0]
  assert.equal(cell.pins.length,48)
  assert.equal(cell.pins[0].side,'left')
  const row={props:{Designator:'U1','Supplier Part':chip.part},pinInfoMap:pins.map(p=>({number:p.pinNumber,net:chip.pins[p.pinNumber]}))}
  const read=()=>compareNetlist(JSON.stringify({components:{u:row}}),plan)
  read()
  row.pinInfoMap[47].net='GND'
  assert.throws(read,/U1.48/)
  plan.parts.push({ref:'C1',part:'cap',nets:['3V3','GND']})
  assert.deepEqual(runSchematicErc(plan,catalog).errors,[])
  chip.pins[2]='3V3'
  assert.match(runSchematicErc(plan,catalog).errors.join(' '),/VSS_1/)
})
