import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import {safeCleanup} from '../core/runtime/project-store.js'
import {sha256} from '../core/eda/modular-edit.js'
import * as revisions from '../core/eda/revision-proof.js'

const review=text=>({schema:'pcb.preflight.v1',nativeOk:true,pcbHash:sha256(text),schHash:sha256('sheet'),
  plan:{inputHash:'src',motor:true},size:[text==='L1'?53:66,52],work:{missing:[]}})
function fixture(t){
  fs.mkdirSync('tmp',{recursive:true})
  const root=fs.mkdtempSync(path.resolve('tmp/rc2-evidence-'))
  t.after(()=>safeCleanup(root))
  function save(n,text,options={}){
    const dir=revisions.revisionPath(root,n),file=path.join(dir,'revision.epcb2')
    fs.mkdirSync(path.join(dir,'agent'),{recursive:true})
    fs.writeFileSync(file,text)
    if(n===1){
      const project=path.join(dir,'board')
      fs.mkdirSync(path.join(project,'sch/Schematic1'),{recursive:true})
      fs.mkdirSync(path.join(project,'pcb'))
      fs.writeFileSync(path.join(project,'Circuit.eprj3'),'{}')
      fs.writeFileSync(path.join(project,'pcb/PCB1.epcb2'),text)
      fs.writeFileSync(path.join(project,'sch/Schematic1/P1.esch2'),'sheet')
      fs.writeFileSync(path.join(dir,'agent/pcb-preflight.json'),JSON.stringify(review(text)))
      options={design:true,project:path.relative(root,project)}
    }
    return {revision:n,proof:revisions.snapshot(root,dir,file,{...options,check:{passed:true,drcCount:0,ratlineCount:0}})}
  }
  function read(n){return JSON.parse(fs.readFileSync(path.join(revisions.revisionPath(root,n),'agent/pcb-preflight.json')))}
  return {save,read,root}
}
test('候选采纳后独立保存对应预审，回滚仍使用目标修订证据',t=>{
  const {save,read,root}=fixture(t)
  const parent=save(1,'L2')
  save(2,'L1',{parent,preflight:review('L1')})
  assert.deepEqual(read(2).size,[53,52])
  assert.equal(revisions.evidence(root,2,sha256('L1')).verified,true)
  save(3,'L2',{parent})
  assert.deepEqual(read(3),read(1))
  assert.throws(()=>save(4,'L1',{parent,preflight:review('L2')}))
})
test('手改后不沿用旧版预审，保留原版凭证',t=>{
  const {save,read}=fixture(t)
  const parent=save(1,'L2')
  const current=save(2,'manual',{parent})
  assert.ok(!current.proof.files['pcb-preflight.json'])
  assert.deepEqual(read(1).size,[66,52])
})

import {revisionReview,checkDelivery} from '../core/eda/revision-review.js'
import {verifyPhysicalPorts} from '../core/eda/auto-board/circuit-ir.js'
import {planPcb} from '../core/agent/pcb-planner.js'
test('预审与正式交付分离，资料缺失不影响旧工程的只读访问',t=>{
  const {save,root}=fixture(t)
  const parent=save(1,'L2')
  const motor=revisionReview(root,parent)
  assert.equal(motor.status,'preview')
  assert.throws(()=>checkDelivery(motor,{includeNativeGerber:true}),/电机/)
  checkDelivery(motor,{includeStep3D:true})
  const stale=revisionReview(root,save(2,'manual',{parent}))
  assert.equal(stale.status,'stale')
  assert.throws(()=>checkDelivery(stale,{includeStep3D:true}),/预审/)
  checkDelivery(stale,{})
  assert.equal(planPcb({parts:[{ref:'U1',device:'Op Amp',pins:{1:'OUT'},pinNames:{1:'OUT1'}}]},'input').motor,false)
})
test('SWD 别名、测试点、漏口、三针错网及实际焊盘错位',()=>{
  const mcu={ref:'U1',device:'STM32F103C8T6',pins:{34:'DIO',37:'DCLK',10:'SENSOR_SIG'}}
  const j={ref:'J1',footprint:'HDR-TH',pins:{1:'DIO',2:'DCLK',3:'GND'}}
  const s={ref:'J2',footprint:'HDR-TH',pins:{1:'3V3',2:'GND',3:'SENSOR_SIG'}}
  const check=(parts,prompt='保留 SWD 和三针传感器',board)=>verifyPhysicalPorts({parts:[mcu,...parts]},[],prompt,board)
  check([j,s])
  const larger={...mcu,device:'STM32F103RBT6'}
  assert.throws(()=>verifyPhysicalPorts({parts:[larger,j]},[],'SWD'),/SWD/)
  verifyPhysicalPorts({parts:[{...larger,pinNames:{46:'PA13',49:'PA14'},pins:{46:'DIO',49:'DCLK'}},j]},[],'SWD')
  assert.throws(()=>verifyPhysicalPorts({parts:[s]},[],'三针传感器'),/传感器/)
  check([],'不要 SWD')
  assert.throws(()=>check([s]),/SWD/)
  assert.throws(()=>check([j,{...s,pins:{1:'GND',2:'3V3',3:'DCLK'}}]),/传感器/)
  assert.throws(()=>check([j,s],undefined,{pads:[]}),/J1.1/)
  const points=['DIO','DCLK'].map((net,i)=>({ref:'TP'+i,footprint:'TEST-PAD',pins:{1:net}}))
  check(points,'SWD 使用测试点')
  assert.throws(()=>check(points,'SWD 独立排针'),/SWD/)
})
test('RC1 旧预审只允许从同源、同网表且摘要一致的候选恢复，不能写回旧版',t=>{
  const {save,root}=fixture(t)
  const original=save(1,'L2')
  const updated=save(2,'L1',{parent:original,preflight:review('L1')})
  const old=revisions.revisionPath(root,1),current=revisions.revisionPath(root,2)
  const write=(dir,name,value)=>{const bytes=JSON.stringify(value);fs.writeFileSync(path.join(dir,name),bytes);return sha256(bytes)}
  const row={id:'L1',inputHash:'src',passed:true,readback:true,sha:sha256('L1'),key:'layout',erc:0,drcCount:0,ratlineCount:0,opens:0,reviewHash:sha256(JSON.stringify(review('L1')))}
  const report={pcbHash:sha256('L2'),schHash:sha256('sheet'),comparison:{inputHash:'src',results:[row]}}
  original.proof.files['drc-report.json']=write(old,'agent/drc-report.json',report)
  write(old,'proof.json',original.proof)
  const alt=path.join(old,'candidates/L1/agent')
  fs.mkdirSync(alt,{recursive:true})
  write(alt,'drc-report.json',{preflight:review('L1'),candidate:row})
  updated.proof.files['pcb-preflight.json']=write(current,'agent/pcb-preflight.json',review('L2'))
  write(current,'proof.json',updated.proof)
  const load=()=>revisionReview(root,{revision:2,proof:revisions.evidence(root,2,sha256('L1'))})
  assert.deepEqual(load().size,[53,52])
  assert.equal(load().recovered,true)
  write(alt,'drc-report.json',{preflight:{...review('L1'),size:[1,1]},candidate:row})
  assert.equal(load().status,'stale')
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(current,'agent/pcb-preflight.json'))),review('L2'))
})

import {archiveDraft} from '../core/runtime/draft-archive.js'
const busy=()=>{throw Object.assign(new Error('busy'),{code:'EPERM'})}
function draft(t){
  const {root}=fixture(t)
  for(const name of ['agent','board']){
    fs.mkdirSync(path.join(root,name))
    fs.writeFileSync(path.join(root,name,'content'),name)
  }
  return root
}
test('电气改版等待后台释放文件，归档后保留两份内容与恢复记录',async t=>{
  const root=draft(t),previous={revision:1}
  let attempts=0
  const folder=await archiveDraft(root,previous,{sleep:async()=>{},move(from,to){
    if(++attempts<=2)busy()
    fs.renameSync(from,to)
  }})
  assert.equal(attempts,4)
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(folder,'recovery.json'))),previous)
  for(const n of ['agent','board'])assert.equal(fs.readFileSync(path.join(folder,n,'content'),'utf8'),n)
})
test('电气改版第二步遇到持续文件锁或取消时，已移动的板图还原',async t=>{
  for(const cancel of [false,true]){
    const root=draft(t),controller=new AbortController()
    let attempts=0
    await assert.rejects(archiveDraft(root,{revision:1},{signal:controller.signal,
      sleep:async()=>{if(cancel)controller.abort()},
      move(from,to){
        if(path.basename(from)==='agent'){attempts++;busy()}
        fs.renameSync(from,to)
      }}),cancel?{name:'AbortError'}:/已保留原版/)
    assert.equal(attempts,cancel?1:8)
    assert.deepEqual(fs.readdirSync(root).sort(),['agent','board'])
    for(const n of ['agent','board'])assert.equal(fs.readFileSync(path.join(root,n,'content'),'utf8'),n)
  }
})
test('恢复失败时不清理唯一的归档原件',async t=>{
  const root=draft(t)
  await assert.rejects(archiveDraft(root,{revision:1},{sleep:async()=>{},move(from,to){
    if(from!==path.join(root,'board'))busy()
    fs.renameSync(from,to)
  }}),/已停止修改/)
  const folder=path.join(root,fs.readdirSync(root).find(n=>n.startsWith('draft-')))
  assert.equal(fs.readFileSync(path.join(folder,'board','content'),'utf8'),'board')
  assert.ok(fs.existsSync(path.join(folder,'recovery.json')))
})


test('Windows 保持工程目录句柄时逐项归档，目录留空，子文件被锁时回退',async t=>{
  for(const locked of [false,true]){
    const root=draft(t),board=path.join(root,'board')
    const nested=path.join(board,'sch')
    fs.mkdirSync(nested)
    fs.writeFileSync(path.join(nested,'sheet'),'verified')
    const work=archiveDraft(root,{revision:1},{sleep:async()=>{},move(from,to){
      if(from===board||from===nested||locked&&from===path.join(nested,'sheet'))busy()
      fs.renameSync(from,to)
    }})
    if(locked){
      await assert.rejects(work,/已保留原版/)
      assert.equal(fs.readFileSync(path.join(board,'content'),'utf8'),'board')
      assert.equal(fs.readFileSync(path.join(nested,'sheet'),'utf8'),'verified')
    }else{
      const to=await work
      assert.ok(fs.existsSync(board))
      assert.deepEqual(fs.readdirSync(nested),[])
      assert.equal(fs.readFileSync(path.join(to,'board','sch','sheet'),'utf8'),'verified')
    }
  }
})
