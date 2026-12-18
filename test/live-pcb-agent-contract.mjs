import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import {cases} from '../benchmarks/boards.mjs'
import {parseBoardText} from '../core/eda/board-loader.js'
import {createPcbTools} from '../core/agent/pcb-tools.js'
import {assertContract} from '../core/agent/contracts.js'
import {sha256} from '../core/eda/modular-edit.js'
import {safeCleanup} from '../core/runtime/project-store.js'

const bench=path.resolve('tmp/benchmarks')
const base=path.resolve(process.argv[2]||'')
assert.equal(path.relative(bench,path.dirname(base)),'','Pass a run directory produced by benchmarks/run.mjs')
assert.equal(path.relative(base,fs.realpathSync.native(base)),'','Use a local benchmark run without path links')
const scratch=fs.mkdtempSync(path.join(base,'contract-'))
for(const key of ['TEMP','TMP','TMPDIR'])process.env[key]=scratch
const rows=[]
try{
  for(const fixture of cases){
    const name='PCB1.epcb2',workspace=path.join(base,fixture.id),file=path.join(workspace,'board','pcb',name)
    const text=fs.readFileSync(file,'utf8'),board=parseBoardText(text,name),original=sha256(text)
    board.proof={project:'board'}
    const revisionDir=path.join(workspace,'revisions','rev-900')
    const pcb=createPcbTools({source:{text,name,board,file,sha256:original},workspace,revisionDir,mode:'edit',signal:AbortSignal.timeout(480000)})
    const observation=await pcb.call('pcb_inspect')
    assertContract(observation,'pcb.task.v1')
    const gate=await pcb.call('pcb_verify',{snapshot_ref:observation.snapshot_ref})
    assertContract(gate,'pcb.gate.v1')
    assert.equal(gate.passed,true,JSON.stringify(gate))
    console.log(fixture.id,JSON.stringify({gate:gate.passed,checks:gate.checks,violationTotal:gate.violation_total,
      decoupling:gate.violations.filter(v=>v.code==='DECOUPLING_DISTANCE')}))
    const row={id:fixture.id,gate}
    rows.push(row)
    if(fixture.id!=='stm32-minsys')continue
    assert.equal(gate.violations.find(v=>v.code==='DECOUPLING_DISTANCE'&&v.target==='U1.9').actual,5.314)
    const caps=await pcb.call('pcb_inspect',{kind:'component'})
    let pads=await pcb.call('pcb_inspect',{kind:'pad'}), found
    while(!(found=pads.targets.find(t=>t.label==='U1.9'))&&pads.next_offset!==undefined)
      pads=await pcb.call('pcb_inspect',{kind:'pad',offset:pads.next_offset})
    assert.ok(found,'U1.9 must be available as an opaque target')
    const pad=found.ref
    const cap=caps.targets.find(t=>t.label==='C4').ref
    const move={op:'move',target_ref:cap,toward_ref:pad,distance_mm:.10}
    const bad=await pcb.call('pcb_apply_plan',{snapshot_ref:observation.snapshot_ref,plan:[move,{...move,target_ref:'bad'}]})
    assert.equal(bad.gate.passed,false)
    assert.equal(bad.gate.snapshot_ref,observation.snapshot_ref)
    assert.equal(bad.diff.changed,0)
    assert.equal(sha256(fs.readFileSync(file)),original)
    const applied=await pcb.call('pcb_apply_plan',{snapshot_ref:observation.snapshot_ref,plan:[move]})
    console.log('repair',JSON.stringify(applied))
    row.repair=applied
    assert.equal(applied.gate.passed,true,JSON.stringify(applied))
    assert.deepEqual(applied.diff.decoupling.find(v=>v.pin==='U1.9'),{pin:'U1.9',before_mm:5.314,after_mm:5.214})
    const restored=await pcb.call('pcb_rollback',{snapshot_ref:observation.snapshot_ref,transaction_id:observation.transaction_id})
    assert.equal(restored.restored,true)
    assert.deepEqual(pcb.publish(),{})
    assert.equal(sha256(fs.readFileSync(file)),original)
  }
}finally{
  fs.writeFileSync(path.join(base,'agent-contract-acceptance.json'),JSON.stringify(rows,null,2))
  safeCleanup(scratch)
}
