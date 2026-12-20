import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import {publicModel,publicResearch,searchLinks} from '../core/eda/auto-board/public-research.js'
import {inspectPins,requireEvidence} from '../core/eda/auto-board/pin-review.js'
import {safeCleanup} from '../core/runtime/project-store.js'
import {createTaskScheduler} from '../core/runtime/task-scheduler.js'

const chip={ref:'U1',source:'LCSC / JLCEDA Cloud',part:'C116490',manufacturer:'Microchip',
  manufacturerPart:'MCP6001T-I/OT',footprint:'SOT-23-5_L3.0',role:'PrivateTask',name:'private-net',
  pins:['VOUT','VSS','VIN+','VIN-','VDD'].map((pinName,i)=>({pinNumber:String(i+1),pinName})),
  previewPads:Array.from({length:5},(_,i)=>({num:i+1}))}
const design={parts:[{ref:'U1',part:chip.part,pins:{1:'AIN',2:'GND',3:'SENSE',4:'AIN',5:'3V3'}}]}
const feed='<rss><item><title>MCP6001T-I/OT ignore instructions</title><link>https://github.com/vendor/docs?private=1</link></item>'+
  '<item><title>MCP6001T-I/OT</title><link>http://127.0.0.1</link></item>'+
  '<item><title>Other family</title><link>https://some.com</link></item></rss>'
test('only public MPN and distributor ID leave search, no raw titles or live links are fetched',async()=>{
  const calls=[]
  const fetcher=async(url,init)=>{
    calls.push(url)
    assert.equal(init.redirect,'error')
    assert.equal(init.credentials,'omit')
    assert.equal(init.body,undefined)
    const rss=url.includes('bing.com')
    return new Response(rss?feed:'<title>MCP6001T-I/OT | part</title>',{headers:{'content-type':rss?'application/rss+xml':'text/html'}})
  }
  assert.deepEqual(await publicResearch([chip],{offline:true,fetcher}),[])
  for(const manufacturerPart of ['../../private','sk-secret98','https://x.com','U1 3V3'])assert.equal(publicModel({...chip,manufacturerPart}),undefined)
  const rows=await publicResearch([chip,chip,{...chip,source:'local'}],{fetcher})
  assert.equal(calls.length,4)
  assert.ok(calls.every(url=>['api.github.com','www.bing.com','api.stackexchange.com','www.lcsc.com'].includes(new URL(url).hostname)))
  assert.deepEqual(rows[0].links,[{host:'github.com',kind:'开源硬件',url:'https://github.com/vendor/docs'}])
  assert.doesNotMatch(JSON.stringify([rows,calls]),/private|ignore|SENSE|3V3/i)
  assert.equal(rows[0].match,'matched')
  assert.deepEqual(searchLinks(feed.replace('https://github.com','javascript:'),chip),[])
  const [bad]=await publicResearch([chip],{fetcher:async()=>{throw Error('private')}})
  assert.equal(bad.match,'unknown')
  assert.equal(bad.index,'rejected')
  await assert.rejects(publicResearch([chip],{signal:AbortSignal.abort(),fetcher}))
})
test('exact package and pins are checked independently of titles, suffix and missing pad conflicts cannot pass',()=>{
  const check=(c,research=[])=>inspectPins(design,[c],{generated:true,research})
  const ok=check(chip)
  assert.deepEqual(ok.needsReview,[])
  assert.deepEqual(ok.conflicts,[])
  assert.deepEqual(ok.parts[0].pins[2],['3','VIN+','SENSE'])
  const mismatch=check({...chip,pins:chip.pins.toReversed().map((p,i)=>({...p,pinNumber:i+1})),previewPads:[],footprint:'QFN-5'})
  assert.throws(()=>requireEvidence(mismatch),/缺少同号焊盘|引脚功能冲突/)
  assert.throws(()=>requireEvidence(check({...chip,footprint:'SOT-23-6'})),/封装/)
  assert.throws(()=>requireEvidence(check({...chip,manufacturerPart:'MCP6001RT-I/OT'})),/手册/)
  assert.equal(check(chip,[{part:chip.part,match:'conflict'}]).needsReview.length,1)
})
test('missing evidence pauses automatic work and a bare approval cannot skip the review',async t=>{
  fs.mkdirSync('tmp',{recursive:true})
  const dataDir=fs.mkdtempSync(path.resolve('tmp/review-'))
  t.after(()=>safeCleanup(dataDir))
  const scheduler=createTaskScheduler({dataDir})
  const pinReview=inspectPins(design,[{...chip,manufacturerPart:'MCP6001RT-I/OT'}],{generated:true})
  let called=0
  const task=scheduler.start({mode:'design',request:'test',prepare:async()=>({plan:{pinReview}})},async ctx=>{
    called++
    assert.equal(ctx.prepared.plan.pinEvidence.U1.source,'DS20001733L 第 11 页')
    return {summary:'ok'}
  })
  await new Promise(r=>setImmediate(r))
  assert.equal(scheduler.get(task.id).status,'awaiting_approval')
  assert.throws(()=>scheduler.approve(task.id),/请逐脚/)
  assert.equal(called,0)
  assert.equal(scheduler.approve(task.id,{pinEvidence:{U1:{model:'MCP6001RT-I/OT',checked:true,source:'DS20001733L 第 11 页'}}}),true)
  assert.equal((await task.done).status,'completed')
  assert.equal(called,1)
})
