import test from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import fs from 'node:fs'
import {prepareDesign} from '../core/eda/auto-board/index.js'
import {circuitGraph} from '../core/eda/auto-board/circuit-ir.js'
import {safeCleanup} from '../core/runtime/project-store.js'

// Minimal offline reproducer of the planning stage. No native drawing or model.
function scenario(t) {
  fs.mkdirSync('tmp',{recursive:true})
  const workspace=fs.mkdtempSync(path.resolve('tmp/hints-'))
  t.after(()=>safeCleanup(workspace))
  const parts=[], catalog=[]
  function add(ref,names,nets,near,nearPin,role) {
    const part='C'+(1000+parts.length)
    const pins=names.map((pinName,i)=>({pinName,pinNumber:String(i+1)}))
    catalog.push({part,name:ref,footprint:'test',pins})
    parts.push({ref,part,role,near,nearPin,pins:Object.fromEntries(nets.map((n,i)=>[i+1,n]))})
  }
  add('U1',['VDD','GND','OSC_IN','OSC_OUT','VDDA','IO','IO','IO'],
      ['3V3','GND','OSC_IN','OSC_OUT','AVCC','','',''])
  add('Y1',['1','2'],['OSC_IN','OSC_OUT'],'U1',3)
  add('FB1',['1','2'],['3V3','AVCC'],'U1',5)
  add('C1',['1','2'],['OSC_IN','GND'],'Y1',1)
  add('C2',['1','2'],['OSC_OUT','GND'],'Y1',2)
  add('C3',['1','2'],['3V3','GND'],'U1',1,'去耦')
  add('C4',['1','2'],['AVCC','GND'],'U1',' 5 ','bypass')
  const calls=[],steps=[],controller=new AbortController()
  const run=()=>prepareDesign({prompt:'画一块含晶振、磁珠和去耦的板',workspace,target:'jlc',
    lookup:async()=>catalog,signal:controller.signal,
    client:async({prompt})=>{
      calls.push(prompt)
      return calls.length===1?{queries:['MCU']}:{design:{parts:structuredClone(parts)}}
    },
    emit(kind,evt){if(kind==='step')steps.push(...evt.steps)}})
  return {parts,catalog,calls,run,steps,controller,workspace}
}

test('Y1 and FB1 pin preferences cannot burn electrical repair attempts or change connectivity',async t=>{
  const {parts,catalog,calls,run,steps}=scenario(t)
  const before=circuitGraph({parts,layers:2},catalog)
  const {design,plan}=await run()
  assert.equal(calls.length,2)
  assert.ok(!steps.some(s=>s.label.includes('修正选料')))
  assert.match(steps.at(-1).summary,/Y1、FB1/)
  assert.deepEqual(circuitGraph(design,catalog),before)
  assert.deepEqual(plan.placementNotes.map(n=>n.ref),['Y1','FB1','C1','C2'])
  for(const note of plan.placementNotes) {
    const p=design.parts.find(c=>c.ref===note.ref)
    assert.equal(p.near,note.ref.startsWith('C')?'Y1':'U1')
    assert.equal(Object.hasOwn(p,'nearPin'),false)
  }
  assert.equal(design.parts.find(c=>c.ref==='C3').nearPin,1)
  assert.equal(design.parts.find(c=>c.ref==='C4').nearPin,'5')
})

test('unusable soft target falls back to net placement without moving fixed coordinates',async t=>{
  const {parts,run}=scenario(t)
  Object.assign(parts[2],{near:'FB1',nearPin:'unknown',fixed:true,x:4,y:5,rotation:90})
  const {design}=await run()
  const fb=design.parts[2]
  assert.deepEqual([fb.near,fb.nearPin,fb.fixed,fb.x,fb.y,fb.rotation],[undefined,undefined,true,4,5,90])
})

test('bypass errors are reported together and identical invalid output stops early',async t=>{
  const {parts,calls,run}=scenario(t)
  parts[5].nearPin=2
  parts[6].nearPin=1
  await assert.rejects(run(),/重复返回.*C3、C4 的 nearPin/)
  assert.equal(calls.length,3)
  assert.match(calls[2],/C3、C4 的 nearPin/)
})

test('bad clock wiring and missing pin declarations remain hard failures',async t=>{
  const clock=scenario(t)
  clock.parts[1].pins[2]='OSC_IN'
  await assert.rejects(clock.run(),/ERC 未通过.*晶振两端/)
  const missing=scenario(t)
  delete missing.parts[2].pins[2]
  await assert.rejects(missing.run(),/FB1 引脚数量不匹配/)
})

test('a signal pin on a rail is not a bypass anchor and an incomplete pin map cannot hide behind nets',async t=>{
  const signal=scenario(t)
  signal.parts[0].pins[6]='3V3'
  signal.parts[5].nearPin=6
  await assert.rejects(signal.run(),/C3 的 nearPin/)
  const dual=scenario(t)
  delete dual.parts[1].pins[1]
  dual.parts[1].nets=['OSC_IN','OSC_OUT']
  await assert.rejects(dual.run(),/Y1 引脚数量不匹配/)
})

test('reordered JSON and changing prose do not consume a second identical retry',async t=>{
  const {parts,catalog,workspace}=scenario(t)
  parts[1].pins[2]='OSC_IN'
  let calls=0
  await assert.rejects(prepareDesign({workspace,prompt:'检查晶振',target:'jlc',lookup:async()=>catalog,
    client:async()=>++calls===1?{queries:['MCU']}:{design:{summary:'重试'+calls,
      parts:parts.map(c=>calls===2?c:Object.fromEntries(Object.entries(c).reverse()))}}}),/重复返回.*晶振两端/)
  assert.equal(calls,3)
})
