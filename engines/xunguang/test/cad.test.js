import {test} from 'node:test'
import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {mkdir, mkdtemp, readdir, readFile, rm, writeFile} from 'node:fs/promises'
import {join, resolve} from 'node:path'
import {design, defaults, limits} from '../cad/design.js'
import {exportCad} from '../cad/export.js'

const scratch = async t => {
  const parent = resolve(import.meta.dirname,'..','.local','cad','tests')
  await mkdir(parent,{recursive:true})
  const dir = await mkdtemp(join(parent,'case-'))
  t.after(()=>rm(dir,{recursive:true,force:true,maxRetries:4}))
  return dir
}
const find = (m,id)=> m.parts.find(p=>p.id===id)

test('CAD • wheel planes, manufacturer board outline and measurement array agree',()=>{
  const m=design()
  assert.ok(m.ok)
  assert.deepEqual(m.params,defaults)
  assert.equal(m.unit,'mm')
  assert.equal(m.fabricationReady,false)
  assert.equal(new Set(m.parts.map(p=>p.id)).size,m.parts.length)
  assert.deepEqual(find(m,'mcu').size.slice(0,2),[97,66])
  assert.deepEqual(m.metrics.overall,[167,144,61.3])
  assert.equal(m.metrics.totalG,420)
  assert.equal(m.metrics.centerOfMass[1],0)
  assert.ok(m.metrics.centerOfMass[0]<0 && m.metrics.centerOfMass[0]>-91)
  assert.equal(find(m,'left-wheel').center[1]-find(m,'right-wheel').center[1],120)
  assert.deepEqual(m.metrics.samples,[[50,20,5],[50,10,5],[50,0,5],[50,-10,5],[50,-20,5]])
  assert.equal(m.holes.filter(h=>h.part==='mcu').length,0)
  assert.ok(m.warnings.some(w=>w.code==='CAD_ENVELOPES'))
})

test('CAD • moving the array updates mounting holes and front edge without moving the controller',()=>{
  const a=design(), b=design({sensorOffset:60})
  for (const p of a.parts.filter(p=>p.group==='sensor')) {
    assert.equal(find(b,p.id).center[0]-p.center[0],10)
  }
  assert.deepEqual(find(a,'mcu'),find(b,'mcu'))
  assert.deepEqual(find(a,'left-wheel'),find(b,'left-wheel'))
  assert.equal(b.holes.filter(h=>h.x===60).length,7)
  assert.equal(b.holes.filter(h=>h.x===50).length,0)
  assert.equal(b.metrics.deckLength-a.metrics.deckLength,10)
  assert.equal(a.metrics.samples[0][0],50)
})

test('CAD • 10% wheel growth updates travel, chassis and post lengths, preserving probe height',()=>{
  const a=design(), b=design({wheelDiameter:66})
  assert.ok(Math.abs(b.metrics.travelPerTurn/a.metrics.travelPerTurn - 1.1)<1e-7)
  for(const k of ['deckHeight','sensorPostLength','casterPostLength'])
    assert.equal(b.metrics[k]-a.metrics[k],3)
  assert.deepEqual(a.metrics.samples,b.metrics.samples)
  assert.equal(find(b,'cast-wheel').center[2],8)
})

test('CAD • bounds protect approximated assembly family and reject malformed numeric inputs',()=>{
  for (const [key,[lo,hi]] of Object.entries(limits)) {
    for(const n of [lo-.01,hi+.01,NaN,Infinity,'60',true,null,{},[],undefined]) {
      const m=design({[key]:n})
      assert.equal(m.ok,false)
      assert.equal(m.errors[0].code,'CAD_RANGE')
      assert.equal(m.errors[0].target,key)
      assert.deepEqual(m.parts,[])
    }
    for(const n of [lo,hi]) assert.ok(design({[key]:n}).ok)
  }
  assert.equal(design(null).errors[0].code,'CAD_INVALID_INPUT')
  assert.equal(design(['60']).errors[0].code,'CAD_INVALID_INPUT')
  assert.deepEqual(design({credentials:'do-not-include'}),design())
})

test('CAD • rejects wrong scope, existing output and cancelled publication',async t=>{
  const dir=await scratch(t)
  const old=join(dir,'previous.txt')
  await writeFile(old,'old')
  assert.equal((await exportCad({},'relative')).code,'CAD_EXPECTED_ABSOLUTE')
  assert.equal((await exportCad({},dir)).code,'CAD_ALREADY_EXISTS')
  assert.equal((await exportCad({sensorOffset:0},join(dir,'bad'))).code,'CAD_RANGE')
  await assert.rejects(exportCad({},join(dir,'bad'),{signal:AbortSignal.abort()}),{name:'AbortError'})
  assert.deepEqual(await readdir(dir),['previous.txt'])
  assert.equal(await readFile(old,'utf8'),'old')
})

test('CAD • missing Python leaves no partial model',async t=>{
  const dir=await scratch(t)
  const previous=process.env.XG_CAD_PYTHON
  try {
    process.env.XG_CAD_PYTHON=join(dir,'missing-python')
    const result=await exportCad({},join(dir,'unwritten'))
    assert.equal(result.code,'CAD_MISSING_ENGINE')
    assert.equal(result.ok,false)
    assert.deepEqual(await readdir(dir),[])
  } finally {
    if (previous===undefined) delete process.env.XG_CAD_PYTHON
    else process.env.XG_CAD_PYTHON=previous
  }
})

test('CAD • native STEP reread, closed STL and full source bundle',async t=>{
  const dir=await scratch(t)
  const path=join(dir,'尺寸复核')
  const r=await exportCad({sensorOffset:60,wheelDiameter:66,other:'do-not-include'},path)
  if (r.code==='CAD_MISSING_ENGINE' && process.env.XG_TEST_CAD!=='1') {
    return t.skip('CadQuery 2.8.0 not installed')
  }
  assert.ok(r.ok,JSON.stringify(r))
  assert.equal(r.fabricationReady,false)
  assert.ok(r.kernel.startsWith('CadQuery '))
  const model=design(r.params)
  const step=r.checks.find(c=>c.id==='step')
  assert.equal(step.solids,model.parts.length)
  assert.equal(step.checkedHoles,model.holes.length)
  assert.ok(step.maxExtentErrorMm<.0001)
  assert.equal(r.checks.filter(c=>c.id==='stl'&&c.watertight).length,2)
  assert.equal(r.checks.find(c=>c.id==='interference').minWheelGapMm,5)
  for(const f of r.files){
    const buf=await readFile(join(path,f))
    assert.ok(!buf.includes('do-not-include'))
    if(f!=='checks.json') assert.equal(createHash('sha256').update(buf).digest('hex'),r.sha256[f])
  }
  assert.deepEqual(JSON.parse(await readFile(join(path,'checks.json'),'utf8')),r)
  assert.deepEqual(JSON.parse(await readFile(join(path,'geometry.json'),'utf8')),model)
})
