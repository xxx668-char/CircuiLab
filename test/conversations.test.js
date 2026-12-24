import test from 'node:test'
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import http from 'node:http'
import {startServer} from '../server/index.js'
import {createProjectStore,safeCleanup} from '../core/runtime/project-store.js'
import {createProviderStore} from '../core/llm/profile-store.js'
import {resolveTask,conflict,cleanText} from '../server/conversations.js'
import {effortFor} from '../core/llm/effort.js'
import {boundedHistory} from '../server/chat.js'
import {cliChatStream,buildCliArgs} from '../core/llm/cli-client.js'
import {continuation,linkedTask} from '../web/js/conversation-flow.js'
import {readCompletion} from '../core/llm/protocol.js'

async function isolated(t){
  fs.mkdirSync('tmp',{recursive:true})
  const dataDir=fs.mkdtempSync(path.resolve('tmp/dialog-')),projectsRoot=path.join(dataDir,'projects')
  let server,url
  function stop(){server?.closeAllConnections();server?.close()}
  t.after(()=>{stop();safeCleanup(dataDir)})
  async function restart(){
    stop()
    ;({server,url}=await startServer({dataDir,projectsRoot,headless:true}))
  }
  await restart()
  const raw=(name,body,method='POST')=>fetch(url+'/api/'+name,body===undefined?{}:
    {method,headers:{'content-type':'application/json'},body:JSON.stringify(body)})
  const api=async(...args)=>{
    const r=await raw(...args),out=await r.json()
    assert.ok(r.ok,out.error)
    return out
  }
  const chat=(id,prompt,settings={})=>raw('assistant/chat',{sessionId:id,turnId:randomUUID(),history:[],prompt,...settings})
  return {api,chat,raw,restart,dataDir}
}
const sessions='assistant/sessions'
test('pinned layer and pin decisions must agree with the current board',()=>{
  const board={layers:4,pins:new Map([['U1.8','VSS']])}
  assert.ok(conflict('改成两层板',board))
  assert.ok(conflict('U1.8 接 GND',board))
  assert.ok(conflict('U9.6=VSS',board))
  assert.equal(conflict('四层板，U1.8 接 VSS',board),'')
  assert.equal(cleanText('https://example.org/pcb'), 'https://example.org/pcb')
  assert.doesNotMatch(cleanText('file D:\\work\\my-name.txt'),/my-name/)
})
test('project memory follows verified revision, rejects stale decisions and never uses matching names',async t=>{
  const {api,raw,chat,restart}=await isolated(t)
  const text=fs.readFileSync('examples/circuilab-kicad-demo/circuilab-demo-ok.kicad_pcb','utf8')
  const load=s=>api('boards/open',{name:'same.kicad_pcb',text:s})
  const a=await load(text),b=await load(text+'\n')
  const create=projectId=>api(sessions,{projectId,title:'same'})
  const s=await create(a.projectId)
  assert.ok(s.memory.hash)
  const decision={action:'confirm',hash:s.memory.hash,revision:0,text:'保留 SWD 接口'}
  await api(sessions+'/'+s.id,decision,'PUT')
  assert.equal((await create(b.projectId)).memory.accepted.length,0)
  const second=await create(a.projectId)
  assert.equal(second.memory.accepted[0].text,decision.text)
  const q='USB-C 如何去耦？'
  const answer=await chat(s.id,q+' C:\\private\\myfile.key')
  assert.match(await answer.text(),/"done":true/)
  await api(sessions+'/'+s.id,{action:'rename',title:'电源选型'},'PUT')
  await restart()
  assert.equal((await api(sessions+'?q='+encodeURIComponent('去耦')))[0].title,'电源选型')
  const saved=await api(sessions+'/'+s.id)
  assert.equal(saved.turns[0].state,'done')
  assert.ok(!saved.turns[0].prompt.includes('private'))
  const rev=path.join(a.workspaceDir,'revisions','rev-001')
  fs.mkdirSync(path.join(rev,'board'),{recursive:true})
  fs.writeFileSync(path.join(rev,'board','module.kicad_pcb'),text)
  const memory=(await api(sessions+'/'+second.id)).memory
  assert.equal(memory.accepted.length,0)
  assert.equal(memory.held[0].revision,0)
  assert.equal((await raw(sessions+'/'+second.id,decision,'PUT')).status,409)
  await api(sessions+'/'+s.id,{},'DELETE')
  assert.equal((await api(sessions+'/'+second.id)).memory.held.length,0)
  assert.equal((await raw(sessions+'/'+s.id)).status,404)
  assert.equal(fs.readFileSync(path.join(rev,'board','module.kicad_pcb'),'utf8'),text)
  assert.equal((await api(sessions+'?q='+encodeURIComponent('去耦'))).length,0)
  assert.equal((await raw(sessions,{projectId:'../../data'})).status,400)
})
test('outgoing request uses current evidence, separates unknowns and excludes other conversations and private data',async t=>{
  const {api,chat,dataDir}=await isolated(t)
  let payload=''
  const relay=http.createServer(async(req,res)=>{
    for await(const c of req)payload+=c
    res.writeHead(200,{'content-type':'text/event-stream'})
    res.end('data: {"choices":[{"delta":{"content":"received"}}]}\n\ndata: [DONE]\n\n')
  })
  await new Promise(resolve=>relay.listen(0,'127.0.0.1',resolve))
  t.after(()=>{relay.closeAllConnections();relay.close()})
  const token='temp-'+randomUUID()
  createProviderStore(dataDir).save({profiles:[{id:'relay',model:'test',provider:'custom',apiKey:token,baseUrl:'http://127.0.0.1:'+relay.address().port}]})
  const text=fs.readFileSync('examples/circuilab-kicad-demo/circuilab-demo-ok.kicad_pcb','utf8')
  const create=async src=>{
    const {projectId}=await api('boards/open',{name:'same.kicad_pcb',text:src})
    return api(sessions,{projectId,title:'same'})
  }
  const a=await create(text),b=await create(text+'\n')
  const pin=(s,text)=>api(sessions+'/'+s.id,{action:'confirm',text,revision:s.memory.revision,hash:s.memory.hash},'PUT')
  await pin(b,'other-board-only')
  await pin(a,'retain-test-point')
  await pin(a,'堵转电流未知')
  const saved=await pin(a,'8 层板 old-stackup')
  assert.equal(saved.memory.accepted.length,1)
  assert.equal(saved.memory.pending.length,1)
  assert.equal(saved.memory.held.length,1)
  await (await chat(a.id,'private-history-only')).text()
  const next=await api(sessions,{projectId:a.projectId,title:'next'})
  const response=await chat(next.id,'check '+token+' D:\\secret\\name',{profileId:'relay',history:[{role:'user',text:'untrusted-history'}]})
  assert.match(await response.text(),/"done":true/)
  assert.match(payload,/retain-test-point/)
  assert.match(payload,/堵转电流未知/)
  assert.doesNotMatch(payload,/old-stackup|other-board-only|private-history-only|untrusted-history|kicad_pcb|secret/)
  assert.ok(!payload.includes(token))
  assert.ok(!JSON.stringify(await api(sessions+'/'+next.id)).includes(token))
  await api(sessions+'/'+a.id,{action:'forget',id:saved.memory.accepted[0].id},'PUT')
  payload=''
  await (await chat(next.id,'new question',{profileId:'relay'})).text()
  assert.doesNotMatch(payload,/retain-test-point|received/)
  assert.match(payload,/堵转电流未知/)
})
test('temporary consultation, dangling task, replay and late response cannot resurrect a session',async t=>{
  const {api,chat,raw,dataDir}=await isolated(t)
  assert.match(await (await chat(undefined,'temporary',{temporary:true})).text(),/"done":true/)
  assert.deepEqual(await api(sessions),[])
  assert.equal((await raw(sessions,{taskId:'not-a-real-task'})).status,400)
  const {id}=await api(sessions,{title:'reply'})
  assert.equal((await chat(id,'temp',{temporary:true})).status,400)
  const relay=http.createServer((req,res)=>{
    res.writeHead(200,{'content-type':'text/event-stream'})
    res.write('data: {"choices":[{"delta":{"content":"early"}}]}\n\n')
  })
  await new Promise(resolve=>relay.listen(0,'127.0.0.1',resolve))
  t.after(()=>{relay.closeAllConnections();relay.close()})
  createProviderStore(dataDir).save({profiles:[{id:'slow',model:'test',provider:'custom',baseUrl:'http://127.0.0.1:'+relay.address().port}]})
  const r=await chat(id,'wait',{profileId:'slow'})
  assert.ok(r.ok)
  const stream=r.text()
  assert.equal((await chat(id,'again')).status,409)
  await api(sessions+'/'+id,{},'DELETE')
  await stream
  assert.deepEqual(await api(sessions),[])
  assert.equal((await chat(id,'deleted')).status,404)
  assert.equal(fs.existsSync(path.join(dataDir,'conversations',id+'.json')),false)
})
test('reopening follows a consumed checkpoint after a lost reply and keeps chat when both tasks age out',async t=>{
  const {api,chat,dataDir,restart}=await isolated(t)
  const store=createProjectStore(dataDir)
  const job={id:'origin-01',mode:'design',projectId:'project-01',revision:1,status:'failed',title:'Drive',steps:[],
    workspaceDir:path.join(dataDir,'projects','drive')}
  fs.mkdirSync(job.workspaceDir,{recursive:true})
  store.saveTask(job)
  await restart()
  const s=await api(sessions,{taskId:job.id})
  await (await chat(s.id,'继续了解选型')).text()
  // A completed server write survives a lost HTTP response. Do not submit the task again.
  const child={...job,id:'child-01',revision:2,status:'paused'}
  store.saveTask(child)
  store.saveTask({...job,checkpointConsumedBy:child.id})
  await restart()
  const view=()=>api(sessions+'/'+s.id)
  assert.equal((await view()).memory.taskId,child.id)
  assert.equal((await api('tasks')).length,2)
  for(let i=0;i<100;i++)store.saveTask({...job,id:'archived-'+i,projectId:'other-'+i})
  await restart()
  const old=await view()
  assert.equal(old.memory.stale,true)
  assert.equal(old.memory.taskId,undefined)
  assert.equal(old.turns[0].prompt,'继续了解选型')
  assert.equal((await api('tasks')).length,100)
})
test('continue stays local and follows the correct recovery chain or asks',()=>{
  const row={taskId:'a',projectId:'one',revision:1}
  const jobs=new Map([['a',{...row,id:'a',checkpointConsumedBy:'b'}],['b',{id:'b',revision:2,projectId:'one'}]])
  const lookup=()=>resolveTask(row,id=>jobs.get(id))
  assert.equal(lookup().id,'b')
  assert.equal(linkedTask(row,jobs).id,'b')
  for(const [last,choice] of [['canvas','canvas'],['chat','chat'],['','choose']])
    assert.equal(continuation('继续',{...row,hasChat:true,last,task:lookup()}),choice)
  assert.equal(continuation('继续布线',{...row,last:'chat'}),'canvas')
  assert.equal(continuation('继续',{task:lookup()}),'pick')
  assert.equal(continuation('继续',{...row,blocked:true}),'review')
  jobs.get('b').checkpointConsumedBy='a'
  assert.equal(lookup(),undefined)
  assert.equal(linkedTask(row,jobs),undefined)
  jobs.set('b',{id:'b',projectId:'two'})
  assert.equal(lookup(),undefined)
  assert.equal(linkedTask(row,jobs),undefined)
})
test('interactive chat preserves the selected named model, background wiring stays light',()=>{
  const profile={provider:'agy-cli',model:'gemini-4-neon-medium',reasoningEffort:'auto'}
  const chat=effortFor(profile,'chat')
  assert.equal(chat.model,profile.model)
  const args=buildCliArgs({...chat,id:profile.provider,chat:true})
  assert.ok(args.includes('--model='+profile.model))
  assert.ok(!args.some(a=>a.startsWith('--effort=')))
  assert.equal(effortFor(profile,'wiring').model,'gemini-4-neon-low')
})
test('CLI events forward public text only, split NDJSON, no duplicate final answer',()=>{
  for(const [id,events] of [
    ['agy-cli',[{event:'step_update',step_update:{step_type:'thinking',text_delta:'internal'}},{event:'step_update',step_update:{step_type:'agent_response',text_delta:'答复'}},{event:'result',result:{status:'SUCCESS',response:'答复'}}]],
    ['codex-cli',[{type:'item.completed',item:{type:'reasoning',text:'internal'}},{type:'item.completed',item:{type:'agent_message',text:'答复'}},{type:'turn.completed'}]],
    ['gemini-cli',[{type:'message',role:'user',content:'internal'},{type:'message',role:'assistant',content:'答复',delta:true},{type:'result',status:'success'}]]
  ]){
    let printed='',done=''
    const s=cliChatStream(id,x=>printed+=x,x=>done=x)
    for(const e of events)for(const char of JSON.stringify(e)+'\n')s.push(char)
    assert.equal(printed,'答复')
    assert.equal(s.finish(),printed)
    assert.equal(done,'答复')
    const args=buildCliArgs({id,model:'m',chat:true})
    assert.ok(args.some(s=>s?.includes('json')))
  }
  const broken=cliChatStream('agy-cli')
  broken.push('{"event":"init"}\n')
  assert.throws(()=>broken.finish(),/中断/)
})
test('slow SSE yields before EOF, ends on terminal event, bounded followup keeps recent text',{timeout:3000},async()=>{
  const rows=Array.from({length:8},(_,i)=>({role:i%2?'assistant':'user',text:String(i).repeat(1600)}))
  const kept=boundedHistory(rows)
  assert.ok(kept.map(x=>x.text).join('').length<=3200)
  assert.ok(kept.at(-1).text.endsWith('7'))
  const {promise,resolve}=Promise.withResolvers()
  let stream,printed=''
  const data=new ReadableStream({start(c){stream=c}})
  const encode=text=>stream.enqueue(new TextEncoder().encode(text))
  const finished=readCompletion(new Response(data,{headers:{'content-type':'text/event-stream'}}),s=>{printed+=s;resolve()},{chat:true})
  encode('data: {"choices":[{"delta":{"content":"首字"}}]}\r\n\r\n')
  await promise
  assert.equal(printed,'首字')
  encode('data: [DONE]\n\n')
  assert.equal(await finished,'首字')
})
