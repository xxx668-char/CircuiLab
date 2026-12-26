import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import {verifyMentorNative} from '../core/eda/mentor-native.js'
import {safeCleanup} from '../core/runtime/project-store.js'
import {sha256} from '../core/eda/modular-edit.js'

// Deterministic adapter tests only. Real JLC acceptance lives in live-mentor-native.mjs.
const ok={passed:true,drcCount:0,ratlineCount:0}
const fake={
  kicadStatus:()=>({available:true}),edaStatus:()=>({available:true}),
  kicadVersion:async()=>'9.0.7',runKicadDrc:async()=>ok,
  runNativeJlcDrc:async()=>({...ok,edaVersion:'4.1.126'})
}
function fixture(t,kind='kicad'){
  fs.mkdirSync('tmp',{recursive:true})
  const root=fs.mkdtempSync(path.resolve('tmp/mentor-native-test-'))
  t.after(()=>safeCleanup(root))
  const file=path.join(root,kind==='kicad'?'source.kicad_pcb':'pcb/PCB1.epcb2')
  const rules=path.join(root,kind==='kicad'?'source.kicad_pro':'Circuit.eprj3')
  if(kind==='kicad'){
    fs.copyFileSync('examples/circuilab-kicad-demo/circuilab-demo-ok.kicad_pcb',file)
    fs.writeFileSync(rules,JSON.stringify({board:{design_settings:{rules:{min_clearance:.15,min_track_width:.15}}}}))
  }else{
    fs.mkdirSync(path.dirname(file))
    const pcb={uuid:'pcb1',title:'PCB1',board:'b1'}
    fs.writeFileSync(rules,JSON.stringify({profile:{pcbs:{pcb1:pcb},boards:{b1:{uuid:'b1'}}}}))
    fs.writeFileSync(file,[
      ['DOCHEAD',{docType:'PCB',uuid:pcb.uuid}],['META',{title:pcb.title,board:pcb.board}],
      ['LINE',{layerId:1,startX:0,startY:0,endX:100,endY:0,width:8,netName:'N'}]
    ].map(([type,d],i)=>JSON.stringify({type,id:String(i)})+'||'+JSON.stringify(d)+'|').join('\n'))
  }
  const check=async(overrides={},options={})=>{
    const r=await verifyMentorNative({file,projectRoot:root,...options},{...fake,...overrides})
    assert.ok(fs.readdirSync(root).every(name=>!name.startsWith('mentor-drc-')))
    return r
  }
  return {root,file,rules,check}
}

for(const kind of ['kicad','jlceda']){
  const fn=kind==='kicad'?'runKicadDrc':'runNativeJlcDrc'
  test('Mentor '+kind+' adapter · missing tool is pending, no fabricated counts',async t=>{
    const {check}=fixture(t,kind)
    const r=await check({[kind==='kicad'?'kicadStatus':'edaStatus']:()=>({available:false})})
    assert.equal(r.status,'pending')
    assert.equal(r.code,'TOOL_MISSING')
    assert.equal(r.drcCount,null)
    assert.equal(r.unconnected,null)
    assert.equal(r.readback,false)
  })
  test('Mentor '+kind+' adapter · missing rules or project never falls back to an unbound pass',async t=>{
    const {rules,check}=fixture(t,kind)
    fs.unlinkSync(rules)
    const r=await check()
    assert.equal(r.status,'pending')
    assert.equal(r.code,kind==='kicad'?'RULES_MISSING':'PROJECT_MISSING')
  })
  test('Mentor '+kind+' adapter · native count and version are mandatory',async t=>{
    const {check}=fixture(t,kind)
    for(const [values,code] of [
      [{drcCount:1},'CHECK_FAILED'],[{ratlineCount:2},'CHECK_FAILED'],[{passed:false},'CHECK_FAILED'],
      [{drcCount:'0'},'CHECK_INCOMPLETE'],[{ratlineCount:undefined},'CHECK_INCOMPLETE'],
      [{edaVersion:'unknown'},'VERSION_MISSING']
    ]){
      const r=await check({[fn]:async()=>({...ok,edaVersion:'4.1.126',...values}),kicadVersion:async()=>values.edaVersion??'9.0.7'})
      assert.equal(r.status,'failed')
      assert.equal(r.code,code)
    }
  })
  test('Mentor '+kind+' adapter · changed source or active rule file invalidates result',async t=>{
    for(const name of ['file','rules']){
      const ctx=fixture(t,kind)
      const r=await ctx.check({[fn]:async()=>{fs.appendFileSync(ctx[name],'\n');return {...ok,edaVersion:'4.1.126'}}})
      assert.equal(r.status,'failed')
      assert.equal(r.code,'INPUT_CHANGED')
      assert.equal(r.readback,false)
    }
  })
  test('Mentor '+kind+' adapter · exceptions do not leak native logs or look like absent tools',async t=>{
    const {check}=fixture(t,kind)
    const result=await check({[fn]:async()=>{throw Error('private-report-data')}})
    assert.equal(result.code,'CHECK_ERROR')
    assert.equal(result.status,'failed')
    assert.doesNotMatch(JSON.stringify(result),/private-report-data/)
  })
  test('Mentor '+kind+' adapter · valid response binds hash, tool version and file readback',async t=>{
    const {check,file}=fixture(t,kind)
    const r=await check()
    assert.equal(r.status,'passed')
    assert.equal(r.erc,'not_run')
    assert.equal(r.pcbHash,sha256(fs.readFileSync(file)))
    assert.match(r.rulesHash,/^[a-f0-9]{64}$/)
    assert.equal(r.toolVersion,kind==='kicad'?'9.0.7':'4.1.126')
    assert.equal(r.counts.tracks,1)
    assert.ok(r.readback)
  })
}

test('Mentor KiCad adapter · custom rule hash and abort during verification',async t=>{
  const {root,check}=fixture(t)
  const extra=path.join(root,'source.kicad_dru')
  const standard=await check()
  fs.writeFileSync(extra,'(version 1)')
  const custom=await check()
  assert.notEqual(custom.rulesHash,standard.rulesHash)
  assert.equal(custom.rules,'kicad_pro+kicad_dru')
  assert.equal((await check({runKicadDrc:async()=>{fs.appendFileSync(extra,'\n');return ok}})).code,'INPUT_CHANGED')
  const ctrl=new AbortController()
  await assert.rejects(check({runKicadDrc:async()=>{ctrl.abort();return ok}},{signal:ctrl.signal}),{name:'AbortError'})
  assert.ok(fs.readdirSync(root).every(name=>!name.startsWith('mentor-drc-')))
})
test('Mentor JLC adapter · wrong project and ambiguous PCB context are rejected before opening EDA',async t=>{
  const {file,rules,check}=fixture(t,'jlceda')
  const second=path.join(path.dirname(file),'PCB2.epcb2')
  fs.copyFileSync(file,second)
  assert.equal((await check()).code,'PROJECT_AMBIGUOUS')
  fs.unlinkSync(second)
  fs.writeFileSync(rules,fs.readFileSync(rules,'utf8').replace('PCB1','other'))
  assert.equal((await check()).code,'PROJECT_MISMATCH')
})
test('Mentor JLC adapter · ERC status is independent of PCB DRC and the lock is forwarded',async t=>{
  const {check}=fixture(t,'jlceda')
  const withEdaLock=()=>{}
  const r=await check({runNativeJlcDrc:async(_,opts)=>{
    assert.equal(opts.withEdaLock,withEdaLock)
    return {...ok,edaVersion:'4.1.126',erc:'failed',ercErrorCount:1,ercWarningCount:3}
  }},{withEdaLock})
  assert.equal(r.status,'passed')
  assert.equal(r.erc,'failed')
  assert.equal(r.ercErrorCount,1)
  assert.match(r.message,/ERC/)
})
