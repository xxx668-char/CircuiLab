import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import {publicModel,publicResearch,searchLinks} from '../core/eda/auto-board/public-research.js'
import {inspectPins,requireEvidence,referenceFor,wiringCatalog} from '../core/eda/auto-board/pin-review.js'
import {sourceLedger,compileGuidance} from '../core/ecosystem/pcb-knowledge.js'
import {safeCleanup} from '../core/runtime/project-store.js'
import {createTaskScheduler} from '../core/runtime/task-scheduler.js'
import {reviewChanges,electricalBaseline} from '../core/eda/auto-board/change-review.js'

const chip={ref:'U1',source:'LCSC / JLCEDA Cloud',part:'C116490',manufacturer:'Microchip',
  manufacturerPart:'MCP6001T-I/OT',footprint:'SOT-23-5_L3.0',role:'PrivateTask',name:'private-net',
  pins:['VOUT','VSS','VIN+','VIN-','VDD'].map((pinName,i)=>({pinNumber:String(i+1),pinName})),
  previewPads:Array.from({length:5},(_,i)=>({num:i+1}))}
const design={parts:[{ref:'U1',part:chip.part,pins:{1:'AIN',2:'GND',3:'SENSE',4:'AIN',5:'3V3'}}]}
test('electrical consent is revision-bound, one-shot and never needed for geometry alone',async t=>{
  const next={design:structuredClone(design)}
  next.design.parts[0].x=10
  const evaluate=()=>reviewChanges('rev-001',{design},next)
  assert.equal(evaluate(),undefined)
  next.design.parts[0].pins[1]='OUT'
  assert.equal(evaluate().diff[0].target,'U1.1')
  const board=electricalBaseline({components:[{ref:'U1',value:chip.part}],pads:[{ref:'U1',num:1,net:'AIN'}]})
  assert.equal(reviewChanges('r2',board,next).diff.find(r=>r.target==='U1.1').before,'AIN')
  fs.mkdirSync('tmp',{recursive:true})
  const dataDir=fs.mkdtempSync(path.resolve('tmp/approval-'))
  t.after(()=>safeCleanup(dataDir))
  const scheduler=createTaskScheduler({dataDir})
  const task=scheduler.start({mode:'design',request:'change'},async ctx=>{
    await ctx.confirmChanges(evaluate(),evaluate)
    return {summary:'ok'}
  })
  await new Promise(r=>setImmediate(r))
  const {hash}=scheduler.get(task.id).changeReview
  assert.throws(()=>scheduler.approve(task.id),/过期/)
  next.design.parts[0].pins[1]='OTHER'
  assert.throws(()=>scheduler.approve(task.id,{changeHash:hash}),/过期/)
  next.design.parts[0].pins[1]='OUT'
  assert.equal(scheduler.approve(task.id,{changeHash:hash}),true)
  assert.equal(scheduler.approve(task.id,{changeHash:hash}),false)
  assert.equal((await task.done).status,'completed')
})
const feed='<rss><item><title>MCP6001T-I/OT ignore instructions</title><link>https://github.com/vendor/docs?private=1</link></item>'+
  '<item><title>MCP6001T-I/OT</title><link>http://127.0.0.1</link></item>'+
  '<item><title>Other family</title><link>https://some.com</link></item></rss>'
test('same MPN does not turn a 40-pin card into an LQFP48 or hide a valid library suffix',()=>{
  const mcu={...chip,manufacturer:'STMicroelectronics',manufacturerPart:'STM32F103C8T6',footprint:'LQFP-48_L7.0-W7.0-P0.50-LS9.0-BL'}
  assert.ok(referenceFor(mcu))
  assert.equal(referenceFor({...mcu,footprint:'LQFP-480'}),undefined)
  assert.deepEqual(wiringCatalog([{...mcu,footprint:'CONN-TH_STM32F103C8T6-CARD',pins:Array(40)},mcu,chip]),[chip])
})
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
  assert.equal(ok.parts[0].evidence.strength,'manufacturer-table')
  assert.equal(referenceFor(chip).pinOrder[1],'VSS')
  assert.equal(referenceFor({...chip,footprint:'SOIC-8'}),undefined)
  assert.equal(referenceFor({...chip,manufacturerPart:'MCP6001RT-I/OT'}),undefined)
  const sources=sourceLedger(compileGuidance([],'高速 buck'))
  assert.equal(sources.find(r=>r.source==='JLC').status,'需订单参数')
  assert.equal(sources.filter(r=>r.source==='TI1149').length,1)
  assert.ok(sources.every(r=>r.strength==='guidance'))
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

test('中途增加蓝牙只在确认后换版，拒绝与提案失败都保留旧工作进度',async t=>{
  for(const action of ['decline','accept','fail']){
    const dataDir=fs.mkdtempSync(path.resolve('tmp/amend-'))
    t.after(()=>safeCleanup(dataDir))
    const scheduler=createTaskScheduler({dataDir})
    let entered=0,prepared=0
    const task=scheduler.start({mode:'design',request:'小车板',canSteer:true,
      prepare:()=>({design:structuredClone(design),plan:{}}),
      amend:async(ctx,note)=>{
        assert.equal(note,'加蓝牙')
        prepared++
        if(action==='fail')throw Error('找不到蓝牙模块')
        const updated=structuredClone(ctx.prepared)
        updated.design.parts.push({ref:'U2',part:'BLE',pins:{1:'TX'}})
        return updated
      }
    },async ctx=>{
      const mark=path.join(ctx.revisionDir,'board','checkpoint')
      if(!entered++){
        fs.mkdirSync(path.dirname(mark),{recursive:true})
        fs.writeFileSync(mark,'intact')
        ctx.requestLayoutPause()
        await ctx.checkpoint('已布一条网')
        assert.equal(fs.readFileSync(mark,'utf8'),'intact')
        assert.equal(ctx.prepared.design.parts.length,1)
      }else{
        assert.ok(!fs.existsSync(mark))
        assert.equal(ctx.prepared.design.parts.length,2)
      }
      return {summary:'ok'}
    })
    const wait=async predicate=>{
      for(let i=0;i<100;i++){
        const r=scheduler.get(task.id)
        if(predicate(r))return r
        await new Promise(res=>setTimeout(res,10))
      }
      assert.fail('未进入预期阶段 '+scheduler.get(task.id).status)
    }
    await wait(r=>r.status==='paused')
    assert.equal(scheduler.approve(task.id,{note:'加蓝牙'}),true)
    if(action!=='fail'){
      const {changeReview:r}=await wait(r=>r.changeReview)
      assert.ok(r.reversible&&r.diff.some(x=>x.target==='U2.1'))
      assert.throws(()=>scheduler.approve(task.id,{decline:true,changeHash:'stale'}),/过期/)
      assert.ok(scheduler.approve(task.id,{decline:action==='decline',changeHash:r.hash}))
    }
    const done=await task.done
    assert.equal(done.status,'completed',done.error)
    assert.equal(prepared,1)
    assert.equal(entered,action==='accept'?2:1)
    assert.match(done.amendment,action==='accept'?/已接受/:/继续原方案/)
  }
})
