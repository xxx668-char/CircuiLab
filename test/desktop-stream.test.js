import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import {EventEmitter} from 'node:events'
import {PassThrough} from 'node:stream'
import {setTimeout as wait} from 'node:timers/promises'
import {desktopStream} from '../core/llm/desktop-stream.js'
import {safeCleanup} from '../core/runtime/project-store.js'

function stub(t,{unsafe=false}={}){
  fs.mkdirSync('tmp',{recursive:true})
  const dir=fs.mkdtempSync(path.resolve('tmp','codex-double-'))
  const sent=[]
  let starts=0,seq=0
  const pool=desktopStream(dir,{idle:35,detect:()=>({exe:'test',args:[]}),launch(){
    starts++
    const child=Object.assign(new EventEmitter(),{stdin:new PassThrough(),stdout:new PassThrough(),exitCode:null})
    const output=obj=>child.stdout.write(JSON.stringify(obj)+'\n')
    child.stdin.on('finish',()=>{child.exitCode=0;child.stdout.end();child.emit('close')})
    child.stdin.on('data',b=>{
      const {id,params:p,method}=JSON.parse(b)
      sent.push({p,method})
      if(!id)return
      const result=method==='config/read'?{config:{mcp_servers:{test:{}}}}:
        method==='thread/start'?{thread:{id:'x'+(++seq)},model:p.model,sandbox:{type:'readOnly'},approvalPolicy:'never'}:
        method==='mcpServerStatus/list'?{data:unsafe?[{name:'test',tools:{unsafe:{}}}]:[]}:{turn:{id:'t'}}
      output({id,result})
      if(method!=='turn/start')return
      const text=p.input[0].text
      const event=(method,extra)=>output({method,params:{threadId:p.threadId,...extra}})
      if(text==='disconnect'){queueMicrotask(()=>child.emit('close'));return}
      event('turn/started',result)
      event('item/started',{item:{type:'agentMessage',phase:'commentary',id:'a'}})
      event('item/agentMessage/delta',{itemId:'a',delta:'private'})
      event('item/started',{item:{type:'agentMessage',phase:'final_answer',id:'b'}})
      queueMicrotask(()=>{
        event('item/agentMessage/delta',{itemId:'b',delta:text})
        if(text==='abort')return
        event('item/completed',{item:{type:'agentMessage',id:'b',text:text+'!'}})
        event('turn/completed',{turn:{id:'t',status:'completed'}})
      })
    })
    return child
  }})
  t.after(()=>{pool.close();safeCleanup(dir)})
  return {sent,pool,get starts(){return starts},run:(prompt,extra)=>pool.run({prompt,model:'test',...extra})}
}
test('Codex · warm process, isolated threads and public deltas only',async t=>{
  const s=stub(t),chunks=[]
  assert.deepEqual(await Promise.all([s.run('A',{onDelta:c=>chunks.push(c)}),s.run('B')]),['A!','B!'])
  assert.deepEqual(chunks,['A','!'])
  assert.equal(s.starts,1)
  assert.equal(new Set(s.sent.filter(x=>x.method==='turn/start').map(x=>x.p.threadId)).size,2)
  for(const {p} of s.sent.filter(x=>x.method==='thread/start')){
    assert.ok(p.ephemeral&&p.config.mcp_servers.test.enabled===false)
    assert.equal(p.sandbox,'read-only')
  }
  await wait(80)
  assert.equal(s.pool.active,false)
  assert.equal(await s.run('new'),'new!')
  assert.equal(s.starts,2)
})
test('Codex · abort interrupts the turn, disconnect after send never silently retries',async t=>{
  const s=stub(t),c=new AbortController()
  await assert.rejects(s.run('abort',{signal:c.signal,onDelta:()=>c.abort()}),{name:'AbortError'})
  assert.ok(s.sent.some(x=>x.method==='turn/interrupt'))
  await assert.rejects(s.run('disconnect'),/未自动重发/)
  assert.equal(s.sent.filter(x=>x.method==='turn/start').length,2)
})
test('Codex · do not send prompt to a thread with live tools',async t=>{
  const s=stub(t,{unsafe:true})
  assert.equal(await s.run('unsafe'),null)
  assert.ok(!s.sent.some(x=>x.method==='turn/start'))
})
