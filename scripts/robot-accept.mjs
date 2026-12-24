// Local qualification only. --native generates a new passive carrier via headless JLCEDA.
import {startServer} from '../server/index.js'
import fs from 'node:fs'
import path from 'node:path'
import assert from 'node:assert/strict'
import {randomUUID,createHash} from 'node:crypto'
import JSZip from 'jszip'

const temp=path.resolve('tmp')
fs.mkdirSync(temp,{recursive:true})
const dir=fs.mkdtempSync(path.join(temp,'vehicle-accept-'))
console.log(dir)
const native=process.argv.includes('--native')
const runtime=()=>startServer({dataDir:dir,smoke:true})
const headers={'content-type':'application/json','x-workshop':'local'}
let app=await runtime(),p,events=[]
const sha=b=>createHash('sha256').update(b).digest('hex')
const current=()=>p.versions[p.head-1]
const post=(url,data)=>fetch(app.url+url,{method:'POST',headers,body:JSON.stringify(data),signal:AbortSignal.timeout(2400000)})
async function command(action,fields={},interrupt){
 const key=randomUUID()
 const res=await post('/robot/api/command',{key,action,id:p?.id,head:p?.head,token:p?.plan.token,...fields})
 if(!res.ok)throw Error(await res.text())
 let buf=''
 for await(const chunk of res.body.pipeThrough(new TextDecoderStream())){
   const lines=(buf+chunk).split('\n')
   buf=lines.pop()
   for(const line of lines){
    const e=JSON.parse(line)
    if(e.project)p=e.project
    if(e.type==='stage')console.log(e.title)
    if(e.type==='check')console.log(e.report.name,e.report.ok,e.report.error||e.report.fault||'')
    if(e.type==='error'&&(!interrupt||!e.message.includes('停止')))throw Error(e.message)
    if(e.type==='check'&&e.report.name===interrupt)assert.equal((await (await post('/robot/api/stop',{key})).json()).stopped,true)
    events.push(e.type)
   }
 }
 assert.equal(buf,'')
}
async function stop(){
 await new Promise(r=>{app.server.close(r);app.server.closeIdleConnections()})
}
async function restart(){
 await stop()
 app=await runtime()
 p=await (await fetch(app.url+'/robot/api/project?id='+p.id)).json()
 assert.ok(p.plan)
 assert.ok(!p.boardStale)
}
async function exportPack(){
 const res=await post('/robot/api/export',{id:p.id,head:p.head,key:randomUUID(),token:p.plan.token})
 if(!res.ok)throw Error(await res.text())
 const data=Buffer.from(await res.arrayBuffer()),zip=await JSZip.loadAsync(data,{checkCRC32:true})
 const manifest=JSON.parse(await zip.file('manifest.json').async('string'))
 for(const row of manifest.files)assert.equal(sha(await zip.file(row.file).async('nodebuffer')),row.sha256)
 assert.equal(JSON.parse(await zip.file('mission.json').async('string')).count,288)
 if(native)assert.equal(sha(await zip.file('carrier/pcb/PCB1.epcb2').async('nodebuffer')),current().integration.board.sha256)
 const file=path.join(dir,'vehicle-V'+p.head+'.zip')
 fs.writeFileSync(file,data)
 console.log('Verified ZIP',file,manifest.files.length,sha(data))
}
try{
 await command('chat',{text:'设计一台五路光电循迹车，轮径 60 mm，轮距 120 mm，探头前伸 50 mm，速度 250 mm/s，预算 480 元',provider:'local',auto:false})
 assert.equal(p.head,1)
 assert.equal(p.plan.count,0)
 if(native){
   await command('carrier')
   assert.equal(p.pending.integration.mapping.ok,true)
   assert.equal(p.pending.integration.native.drc,0)
   await command('approve',{auto:false})
   const b=current().integration.board
   const source=await (await post('/api/boards/open',{projectId:b.projectId,vehicleSnapshot:b.sha256})).json()
   assert.equal(source.pads.length,14)
   assert.ok(current().integration.datum)
 }
 const original=p.head
 await command('run',{mode:'auto'},'build')
 assert.equal(p.status,'interrupted')
 assert.ok(current().steps.build?.ok)
 const build=current().steps.build.path
 await restart()
 await command('chat',{text:'继续',provider:'local'})
 assert.equal(current().steps.build.path,build)
 assert.equal(p.plan.count,288)
 assert.equal(p.plan.softwarePassed,true)
 if(native)assert.ok(current().steps.cad.carrier)
 console.log('STEP',current().steps.cad.readback)
 await exportPack()
 await command('chat',{text:'探头前移 10 mm',provider:'local',auto:false})
 assert.equal(current().spec.probeMm,60)
 assert.equal(current().steps.build.path,build)
 assert.equal(current().steps.cad,undefined)
 assert.equal(p.plan.count,0)
 assert.equal(current().integration?.board.sha256,p.versions[original-1].integration?.board.sha256)
 await command('run',{mode:'auto'})
 console.log('Moved probe',p.plan.count,p.status)
 await command('restore',{rev:original})
 await restart()
 assert.equal(p.plan.count,288)
 fs.writeFileSync(path.join(dir,'acceptance.json'),JSON.stringify({id:p.id,original,native,events:events.length,versions:p.versions.map(v=>({probe:v.spec.probeMm,board:v.integration?.board.sha256,training:v.steps.training?.training,steps:Object.values(v.steps).map(r=>[r.name,r.ok,r.rev])}))},null,2))
 console.log('OK',events.length)
}finally{await stop()}
