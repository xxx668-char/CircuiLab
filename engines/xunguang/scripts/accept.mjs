import {randomUUID} from 'node:crypto'
import {mkdirSync,mkdtempSync,readFileSync,appendFileSync} from 'node:fs'
import {join,resolve} from 'node:path'
import assert from 'node:assert/strict'
import {unzipSync} from 'fflate'
import {start} from '../server.js'
import {hash,version,write} from '../core/store.js'
import {check} from '../core/pipeline.js'

const dest=resolve('dist/Acceptance'),base=resolve('.local/accept')
for(const d of [dest,base])mkdirSync(d,{recursive:true})
const dir=mkdtempSync(join(base,'session-'))
let app=await start({dir}),p
async function send(data,route='command'){
 const r=await fetch(app.url+'/api/'+route,{method:'POST',headers:{'x-workshop':'local','content-type':'application/json'},body:JSON.stringify({key:randomUUID(),id:p?.id,head:p?.head,...data})})
 if(!r.ok)throw Error((await r.json()).error)
 if(route==='export')return Buffer.from(await r.arrayBuffer())
 const events=(await r.text()).trim().split('\n').map(line=>JSON.parse(line))
 for(const e of events){
  if(e.type==='error')throw Error(e.message)
  if(e.project)p=e.project
  if(e.type==='check')assert(e.report.ok,e.report.error||e.report.name)
 }
 return events
}
const phases=['cad','build','single','full','faults','wave','mcu','mcuFull','mcuFaults']
function review(){
 const {steps,spec}=version(p)
 const read=(key,filename='report.json')=>JSON.parse(readFileSync(app.store.folder(p,steps[key].path,filename)))
 for(const k of phases){
  assert.equal(steps[k].ok,true,k)
  assert(check(app.store,p,steps[k]))
  if(k!=='cad')assert.equal(steps[k].elf,steps.build.elf)
 }
 const cad=read('cad','checks.json'),wave=read('wave','waveforms.json')
 assert(cad.ok&&!cad.fabricationReady&&cad.checks.every(c=>c.ok))
 assert(wave.ok&&!wave.hardwareVerified&&wave.checks.length>=12&&wave.checks.every(c=>c.ok))
 const proof={spec,rev:p.head,elf:steps.build.elf,cad:cad.checks,wave:wave.checks.length,hardwareTested:false}
 const native=read('full'),mcu=read('mcuFull')
 for(const [name,rec] of Object.entries({native,mcu})){
  assert.equal(rec.rows.length,54)
  assert.equal(rec.baseline,9)
  assert.equal(rec.stress,45)
  assert.equal(rec.rulesHash,native.rulesHash)
  assert.equal(rec.buildHashes['follower.elf'],steps.build.elf)
  const worst=baseline=>Math.max(...rec.rows.filter(r=>(r.case.group==='baseline')===baseline).map(r=>r.p95Mm))
  proof[name]={baseline:rec.baseline,stress:rec.stress,groups:rec.groups,worstBaselineP95:worst(true),worstStressP95:worst(false),longestLossMs:Math.max(...rec.rows.map(r=>r.lostMs))}
 }
 proof.rules=native.rulesHash
 const a=read('single','trace.json').frames,b=read('mcu','trace.json').frames
 assert(a.length>0&&a.length===b.length)
 for(const [i,frame] of a.entries())for(const [k,value] of Object.entries(frame))assert.deepEqual(b[i][k],value,k)
 proof.commonFrames=a.length
 proof.commonFields=Object.keys(a[0]).length
 const select=x=>x.rows.map(r=>[r.case,r.traceHash,r.samples,r.code,r.p95Mm,r.ok])
 assert.deepEqual(select(native),select(mcu))
 proof.equalDigests=native.rows.length
 proof.totalSamples=native.rows.reduce((n,r)=>n+r.samples,0)
 const faults=read('faults')
 assert.deepEqual(select(faults),select(read('mcuFaults')))
 assert.deepEqual(faults.checks,{reverse:true,cut:true,white:true,control:true})
 assert.equal(faults.rows.filter(r=>r.case.fault!=='none'&&!r.ok).length,3)
 proof.faults=faults.checks
 return proof
}
try{
 const events=await send({action:'chat',text:'请从零设计一辆光电循迹小车，预算300元',provider:'local'})
 assert.deepEqual(events.filter(e=>e.type==='check').map(e=>e.report.name),phases)
 const result={first:review()}
 console.log('default',result.first.native)
 const paths=phases.map(k=>version(p).steps[k].path)
 await app.close()
 app=await start({dir})
 const resumed=await send({action:'chat',text:'继续',provider:'codex'})
 assert(!resumed.some(e=>e.type==='check'||e.type==='stage'&&e.title.includes('思考')))
 assert.deepEqual(phases.map(k=>version(p).steps[k].path),paths)
 result.restored=paths.length
 await send({action:'run',mode:'tune'})
 const {trials}=version(p).steps.tune
 assert(trials.length===4&&trials.every(r=>r.total===4))
 result.calibration=trials
 assert.equal(p.head,1)
 const zip=await send({},'export')
 const contents=unzipSync(zip)
 const files=JSON.parse(new TextDecoder().decode(contents['manifest.json'])).files
 assert.equal(files.length,Object.keys(contents).length-1)
 for(const {file,bytes,sha256} of files){
  assert.equal(contents[file].length,bytes)
  assert.equal(hash(contents[file]),sha256)
 }
 result.fileCount=files.length
 result.zipSha256=hash(zip)
 write(join(dest,'XunGuang-Follower.zip'),zip)
 for(const k of ['guide.pdf','guide.html','cad/review.step','cad/drawing.svg'])write(join(dest,k.split('/').pop()),Buffer.from(contents[k]))
 console.log('bundle',result.zipSha256)
 if(p.pending){
  await send({action:'approve',auto:true})
  assert.equal(p.head,2)
  assert.equal(version(p).steps.cad.path,paths[0])
  assert.notEqual(version(p).steps.build.elf,result.first.elf)
  result.tuned=review()
  assert.match(p.messages.at(-1).text,/与 V1 对比/)
  await send({action:'chat',text:'比较版本',provider:'codex'})
  assert.match(p.messages.at(-1).text,/V2 增益.*\nV1 增益/)
  result.versionComparison=p.messages.at(-1).text
  console.log('tuned',result.tuned.native)
  await send({action:'restore',rev:1})
  assert.equal(p.head,1)
 }
 const bin=app.store.folder(p,version(p).steps.build.path,'follower.bin')
 const original=readFileSync(bin)
 appendFileSync(bin,'fixture')
 const current=await (await fetch(app.url+'/api/project?id='+p.id)).json()
 assert.equal(current.status,'stale')
 await assert.rejects(send({action:'chat',text:'继续'}),/校验不符/)
 await assert.rejects(send({},'export'),/不符/)
 await send({action:'run',mode:'build',rebuild:true})
 assert.deepEqual(original,readFileSync(app.store.folder(p,version(p).steps.build.path,'follower.bin')))
 result.integrityRecovery=true
 write(join(dest,'metrics.json'),result)
 console.log('acceptance complete')
}finally{await app.close()}
