import assert from 'node:assert/strict'
import test from 'node:test'
import {placeDevice} from '../core/eda/auto-board/sheet.js'
import {dualRowPlan,verifyRows} from '../core/eda/auto-board/placement.js'
import {routeBoard} from '../core/eda/auto-board/router.js'
import {checkLayout} from '../core/eda/auto-board/measure.js'

const cell={ref:'FB1',part:'C42',x:10,y:50,name:'磁珠',libraryUuid:'lib',symbolUuid:'symbol',footprintUuid:'footprint'}
const ok=r=>{if(!r.ok)throw Error(r.error.code);return r.value}
function fixture({code='DEVICE_NOT_FOUND',...values}={}){
 const events=[]
 const eda={
  lib_Device:{getByLcscIds:async part=>({uuid:'device',...cell,otherProperty:{'Supplier Part':part},...values})},
  sch_SourcePrimitiveComponent:{
   add:async()=>code?{ok:false,error:{code}}:{ok:true,value:{primitiveId:'initial'}},
   update:async q=>{events.push(q.designator);return {ok:true}}
  },
  sch_PrimitiveComponent:{create:async d=>{events.push(d.uuid);return {getState_PrimitiveId:()=>12}}},
  sch_Document:{save:async()=>{events.push('save');return true}}
 }
 return {events,place:()=>placeDevice(eda,{},cell,ok,async()=>events.push('sync'))}
}
test('source library name miss retries once by exact device UUID and preserves designator',async()=>{
 const {events,place}=fixture()
 assert.deepEqual(await place(),{primitiveId:12,byUuid:true})
 assert.deepEqual(events,['device','save','sync','FB1'])
 const direct=fixture({code:null})
 assert.equal((await direct.place()).primitiveId,'initial')
 assert.equal(direct.events.length,0)
})
test('no fallback on uncertain writes or mismatched component identity',async()=>{
 for(const fields of [{code:'REQUEST_TIMEOUT'},{symbolUuid:'other'},{libraryUuid:'other'},{footprintUuid:'other'},{otherProperty:{'Supplier Part':'C13'}}]){
   const {events,place}=fixture(fields)
   await assert.rejects(place())
   assert.equal(events.length,0)
 }
})
test('DIP40 header pitch survives snap, wrong/mirrored pads fail closed',()=>{
 const parts=['J1','J2'].map(ref=>({ref,footprint:'HDR-TH',pins:Object.fromEntries(Array.from({length:20},(_,i)=>[i+1,'']))}))
 const d={name:'DIP40',width:54,height:19.05,parts}
 const layout=dualRowPlan(d)
 assert.deepEqual(layout.parts.map(p=>p.y),[-7.62,7.62])
 assert.equal(dualRowPlan({...d,name:'unrelated'}),null)
 assert.equal(parts[0].y,undefined)
 const pads=layout.parts.flatMap(({ref,y},k)=>Array.from({length:20},(_,i)=>({ref,y,x:(k?-1:1)*(i-9.5)*2.54,through:true,num:i+1})))
 verifyRows(layout.rows,pads)
 pads[0].y=-7.5
 assert.throws(()=>verifyRows(layout.rows,pads),/排距/)
})
test('multi-terminal routing keeps net names and reconnects every branch before publishing',async()=>{
 const pads=Object.fromEntries([[-7,0],[0,0],[7,0],[0,-4],[0,4]].map(([x,y],i)=>['p'+i,{id:'p'+i,ref:'R'+i,x,y,w:1,h:1,net:i<3?'A':'B',layer:1}]))
 const m={width:20,height:14,pads,paths:[],vias:[],dualRow:true}
 const progress=[],finished=[]
 await routeBoard(m,{onPreview:f=>progress.push(f.net),onNet:f=>finished.push(f.net)})
 assert.ok(progress.length>=3&&progress.every(n=>typeof n==='string'))
 assert.deepEqual(finished.sort(),['A','B'])
 assert.deepEqual([...new Set(progress)].sort(),finished)
 assert.deepEqual(checkLayout(m).errors,[])
})
