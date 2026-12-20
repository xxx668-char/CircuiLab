import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import {makeBlank} from '../core/eda/auto-board/blank.js'
import {digest,sheet} from '../core/eda/auto-board/native.js'
import {stageGuidedHandoff,readLayoutCheckpoint,sealLayoutCheckpoint} from '../core/eda/auto-board/transfer-checkpoint.js'
import {readRoutingCheckpoint} from '../core/eda/auto-board/routing-checkpoint.js'
import {planBranch,verifyGuides} from '../core/eda/auto-board/routing-guidance.js'
import {createTaskScheduler} from '../core/runtime/task-scheduler.js'
import {createWorkspace,safeCleanup} from '../core/runtime/project-store.js'
import {acceptsStrictOutput} from '../core/llm/cli-client.js'
import {schema} from '../core/llm/protocol.js'

test('a requested live resume publishes its first route to the canvas and can cancel before subscription',async t=>{
  fs.mkdirSync('tmp',{recursive:true})
  const dataDir=fs.mkdtempSync(path.resolve('tmp/live-recovery-'))
  t.after(()=>safeCleanup(dataDir))
  const s=createTaskScheduler({dataDir,projectsRoot:path.join(dataDir,'projects')})
  const meta={mode:'design',title:'resume',request:'resume',layoutRecovery:true,waitForCanvas:true}
  const start=()=>s.start(meta,async ctx=>{
    ctx.emit('frame',{caption:'first'})
    return {summary:'ok'}
  })
  const a=start()
  await new Promise(resolve=>setImmediate(resolve))
  const seen=[]
  const off=s.subscribe(a.id,e=>{if(e.type==='frame')seen.push(e.caption)},{live:true})
  assert.equal((await a.done).status,'completed')
  assert.deepEqual(seen,['first'])
  off()
  const b=start()
  await new Promise(resolve=>setImmediate(resolve))
  assert.ok(s.cancel(b.id))
  assert.equal((await b.done).status,'cancelled')
  assert.equal(s.frame(b.id),undefined)
  assert.equal((await start().done).status,'completed')
})

test('generic CLI design specification cannot be a closed required-only schema',()=>{
  assert.equal(acceptsStrictOutput(schema),false)
  const strict={type:'object',additionalProperties:false,required:['summary'],properties:{summary:{type:'string'}}}
  assert.ok(acceptsStrictOutput(strict))
  assert.equal(acceptsStrictOutput({...strict,properties:{summary:{type:'array',items:{type:'object'}}}}),false)
})

const sample=(x=0,y=0,u=4,v=0)=>({
  editor:{width:24,height:18,pads:{a:{id:'a',x,y,net:'A',layer:1,w:.6,h:.6},b:{id:'b',x:u,y:v,net:'A',layer:1,w:.6,h:.6}}},
  routedPaths:[],routedVias:[],routedNets:[],remainingNets:['A']
})
const guide={from:'a',to:'b',revision:'r',points:[[0,0,1],[1,0,1]]}
test('a manual tip never requests a phantom +Y pad extension, including off-grid pad centres',async()=>{
  for(const [x,y] of [[0,-1],[0,1],[1,0],[-1,0]]){
    for(const offset of [0,.0001]){
      const c=sample(offset,offset,x*4+offset,y*4+offset)
      const g={...guide,points:[[offset,offset,1],[x+offset,y+offset,1]]}
      const result=await planBranch(c,'r',g)
      assert.ok(result.preview.paths[0].manual)
      assert.deepEqual(result.preview.paths[1].a,g.points[1].slice(0,2))
    }
  }
})
test('a buried folded branch cannot pretend to pass a guide, and clock nets cannot switch layers',async()=>{
  const c=sample(-8,0,8,0)
  const points=[[-8,0,1],[0,0,1],[0,3,1],[.05,3,1],[.05,0,1],[8,0,1]]
  await assert.rejects(planBranch(c,'r',{...guide,points,zone:{x1:-1,x2:1,y1:2,y2:4}}),/折返/)
  for(const pad of Object.values(c.editor.pads))pad.net='LSE_IN'
  c.remainingNets=['LSE_IN']
  await assert.rejects(planBranch(c,'r',{...guide,points:[[-8,0,1],[0,0,1],[0,0,2]]}),/顶层/)
})
test('the child has both sealed snapshots before its worker starts, including a restart and hash mismatch',async t=>{
  fs.mkdirSync('tmp',{recursive:true})
  const dataDir=fs.mkdtempSync(path.resolve('tmp/guide-seed-')),projectsRoot=path.join(dataDir,'projects')
  t.after(()=>safeCleanup(dataDir))
  const workspace=createWorkspace(projectsRoot,'Guided','handoff01')
  const rev=path.join(workspace,'revisions','rev-001'),dir=path.join(rev,'board')
  fs.mkdirSync(dir,{recursive:true})
  const ids=makeBlank(dir),schHash=digest(fs.readFileSync(path.join(dir,sheet)))
  const prepared={backend:'JLCEDA',design:{layers:2,parts:[{}]},plan:{},catalog:[],catalogPreview:[]}
  const source={workspace,revisionDir:rev,identity:{taskId:'handoff01',projectId:'handoff01',revision:1}}
  const sealHash=sealLayoutCheckpoint({...source,dir,ids,schHash,prepared,svg:'<svg/>'})
  const transfer=readLayoutCheckpoint({...source,sealHash})
  const {next}=await planBranch(sample(),'r',guide)
  const scheduler=createTaskScheduler({dataDir,projectsRoot})
  let dest
  const job=scheduler.start({mode:'design',title:'handoff',request:'resume',layoutRecovery:true,
    seedRecovery:target=>{dest=target;return stageGuidedHandoff(target,transfer,next)}
  },async()=>{throw Error('中途退出')})
  const parked=createTaskScheduler({dataDir,projectsRoot}).get(job.id)
  assert.equal(parked.status,'failed')
  assert.equal(parked.guided,true)
  assert.equal(readLayoutCheckpoint({...dest,sealHash:parked.layoutSeal}).schHash,schHash)
  const saved=readRoutingCheckpoint({...dest,sealHash:parked.routingSeal})
  assert.ok(verifyGuides({paths:saved.checkpoint.routedPaths,vias:[]},saved.checkpoint.branches)[0].met)
  fs.appendFileSync(path.join(saved.folder,'checkpoint.json'),' ')
  assert.throws(()=>readRoutingCheckpoint({...dest,sealHash:parked.routingSeal}),/SHA-256/)
  await job.done
})
