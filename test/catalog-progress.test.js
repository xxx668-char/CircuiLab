import assert from 'node:assert/strict'
import test from 'node:test'
import {prepareDesign} from '../core/eda/auto-board/index.js'
import {lookupCatalog} from '../core/eda/jlc-bridge.js'
import {mergeSteps} from '../core/runtime/task-scheduler.js'

test('catalog progress updates a single milestone with counts and never exposes the query', async()=>{
  const queries=Array.from({length:6},(_,i)=>'private-term-'+i)
  const updates=[]
  let rows=[]
  const stop=Error('end of offline lookup')
  await assert.rejects(prepareDesign({
    workspace:'tmp',target:'jlc',prompt:'查找器件',client:async()=>({queries}),
    lookup:async(terms,{onProgress})=>{
      assert.deepEqual(terms,queries)
      onProgress({completed:4,total:6,candidates:7,terms})
      onProgress({completed:6,total:6,candidates:8,terms})
      throw stop
    },
    emit(type,event){
      if(type!=='step')return
      rows=mergeSteps(rows,event.steps)
      const library=rows.filter(r=>r.node==='library')
      assert.equal(library.length,1)
      assert.ok(library[0].milestone)
      if(library[0].status==='active')updates.push([event.progress,library[0].label])
      assert.doesNotMatch(JSON.stringify(event),/private-term/)
    },
  }),stop)
  assert.deepEqual(updates.slice(-2),[[2,'云端查询 4/6 · 本轮有效候选 7 个'],[3,'云端查询 6/6 · 本轮有效候选 8 个']])
  assert.equal(rows.find(r=>r.node==='wiring').status,'pending')
})

test('skipped, rejected and interrupted catalog reads never report completed queries',async()=>{
  const reports=[]
  const stop=Error('lock cancelled')
  const options={onProgress:r=>reports.push(r),withEdaLock:()=>{throw stop}}
  assert.deepEqual(await lookupCatalog(['','  '],options),[])
  await assert.rejects(lookupCatalog(['x'.repeat(181)],options),/器件查询过长/)
  await assert.rejects(lookupCatalog(['C123'],options),stop)
  assert.deepEqual(reports,[])
})
