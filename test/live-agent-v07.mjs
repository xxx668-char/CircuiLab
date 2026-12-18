// Explicit test only. This incurs real account usage, creates a fresh project and invokes headless JLCEDA.
import {startServer} from '../server/index.js'
import {providers} from '../core/llm/client.js'
import {safeCleanup,redact} from '../core/runtime/project-store.js'
import fs from 'node:fs'
import path from 'node:path'
import assert from 'node:assert/strict'
const provider=process.argv[2]
assert.ok(['codex-cli','agy-cli'].includes(provider))
const model=providers().find(p=>p.id===provider).model
const layers=provider==='codex-cli'?2:4
fs.mkdirSync('tmp',{recursive:true})
const dataDir=fs.mkdtempSync(path.resolve('tmp/real-agent-'))
const projectsRoot=path.resolve('D:/Antigravity/CircuiLab_Projects/v07-evaluation')
const {server,url}=await startServer({dataDir,projectsRoot,headless:true})
const api=async (path,body)=>{
  const r=await fetch(url+'/api/'+path,body?{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)}:{})
  if(!r.ok)throw Error('HTTP '+r.status)
  return r.json()
}
let id
try{
  const task=await api('tasks',{mode:'design',target:'jlc',requireApproval:false,layers,provider,model,
    prompt:'设计一块'+layers+'层的 USB Type-C 5V 受电板，CC1、CC2 各自下拉，AMS1117-3.3 稳压，输入输出电容、红色电源灯与限流电阻。贴片阻容，布局舒展，所有未用引脚明确留空。'})
  id=task.id
  console.log(provider,model,task.workspaceDir)
  const feed=await fetch(url+'/api/tasks/'+id+'/stream?live',{signal:AbortSignal.timeout(1200000)})
  const exercisePause=process.argv.includes('--pause')
  let buffer='',sheets=0,boards=0,resumed=false
  for await(const bytes of feed.body.pipeThrough(new TextDecoderStream())){
    buffer+=bytes
    const lines=buffer.split('\n')
    buffer=lines.pop()
    for(const row of lines)if(row.startsWith('data: ')){
      const e=JSON.parse(row.slice(6))
      if(e.type==='frame'){
        if(e.svg){
          if(!sheets)assert.match(await (await fetch(url+e.svg)).text(),/<svg/)
          sheets++
          if(exercisePause&&sheets===1)assert.ok((await api('tasks/'+id+'/pause',{})).ok)
        }
        if(e.geometry)boards++
      }
      if(e.type==='paused'){
        assert.ok(exercisePause)
        console.log('paused',e.task.checkpoint)
        assert.ok((await api('tasks/'+id+'/approve',{})).ok)
        resumed=true
      }
      if(e.type==='step')console.log(e.task.steps.at(-1)?.label)
    }
  }
  const done=await api('tasks/'+id)
  if(done.error)throw Error(redact(done.error))
  assert.equal(done.status,'completed')
  const {verified,report}=done.result
  assert.ok(verified&&report.readback&&sheets>0&&boards>0)
  if(exercisePause)assert.ok(resumed)
  assert.ok(report.geometry.review.nets.length)
  const board=await api('boards/open',{projectId:done.projectId})
  assert.ok(board.proof.verified&&board.proof.hash===report.pcbHash)
  assert.ok(board.components.length>=7)
  assert.equal(report.layers,layers)
  console.log(JSON.stringify({provider,model,sheets,boards,components:board.components.length,layers,drc:report.drcCount,
    resumed,tidy:report.geometry.review.tidy,rats:report.ratlineCount,readback:report.readback,verified,hash:report.pcbHash}))
}catch(e){
  if(id)await api('tasks/'+id+'/cancel',{}).catch(()=>{})
  console.error(redact(e.message).slice(0,400))
  process.exitCode=1
}finally{
  server.closeAllConnections()
  await new Promise(resolve=>server.close(resolve))
  safeCleanup(dataDir)
}
