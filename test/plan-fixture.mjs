import fs from 'node:fs'
import path from 'node:path'
import http from 'node:http'
import assert from 'node:assert/strict'
import {safeCleanup} from '../core/runtime/project-store.js'
import {createProviderStore} from '../core/llm/profile-store.js'
const {startServer}=await import(process.env.CIRCUILAB_PACKED_WEB==='1'?
  '../dist/'+fs.readFileSync('dist/active.txt','utf8').trim()+'/resources/app/server/index.js':'../server/index.js')

export async function sandbox(t,hold){
  fs.mkdirSync('tmp',{recursive:true})
  const dataDir=fs.mkdtempSync(path.resolve('tmp','assistant-'))
  const projectsRoot=path.join(dataDir,'projects')
  const item={part:'C6186',name:'LED',manufacturerPart:'LED',footprint:'LED-0603',
    pins:[{pinNumber:'1',pinName:'A'},{pinNumber:'2',pinName:'K'}],
    previewPads:[{num:'1',x:-.8,y:0,w:.8,h:.9},{num:'2',x:.8,y:0,w:.8,h:.9}]}
  const header={...item,part:'C12345',name:'HDR',manufacturerPart:'HDR',footprint:'HDR-TH'}
  const calls=[]
  const relay=http.createServer(async(req,res)=>{
    let body=''
    for await(const c of req)body+=c
    calls.push(body)
    await hold?.(body)
    if(body.includes('等待断开'))return
    const content=JSON.stringify({summary:'指示灯',design:{name:'Lights',width:26,height:18,parts:[
      {ref:'J1',part:header.part,role:'外部限流输入接口',pins:{1:'LED',2:'GND'}},
      {ref:'D1',part:item.part,role:'指示灯',pins:{1:'LED',2:'GND'}}]}})
    res.setHeader('Content-Type','application/json')
    res.end(JSON.stringify({choices:[{message:{content}}]}))
  })
  await new Promise(r=>relay.listen(0,'127.0.0.1',r))
  createProviderStore(dataDir).save({profiles:[{id:'relay',active:true,model:'local',provider:'custom',
    baseUrl:'http://127.0.0.1:'+relay.address().port}]})
  let service
  function stop(){service?.server.closeAllConnections();service?.server.close()}
  async function restart(){
    stop()
    service=await startServer({dataDir,projectsRoot,headless:true,lookup:async()=>structuredClone([item,header])})
  }
  t.after(()=>{stop();relay.closeAllConnections();relay.close();safeCleanup(dataDir)})
  await restart()
  const raw=(key,b,method=b?'POST':'GET',signal)=>fetch(service.url+'/api/'+key,
    {method,headers:{'Content-Type':'application/json'},body:JSON.stringify(b),signal})
  const api=async(k,b)=>{
    const r=await raw(k,b)
    const s=await r.text()
    assert.ok(r.ok,s.slice(0,200))
    return JSON.parse(s.trim().split('\n').at(-1))
  }
  return {dataDir,projectsRoot,calls,get url(){return service.url},api,raw,restart}
}
