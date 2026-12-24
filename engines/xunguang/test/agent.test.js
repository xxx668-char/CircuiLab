import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync, mkdirSync,mkdtempSync,writeFileSync,appendFileSync} from 'node:fs'
import {resolve,join} from 'node:path'
import {randomUUID} from 'node:crypto'
import {Store,revise,guard,version,digest,catalog} from '../core/store.js'
import {defaults,interpret,validate,bill} from '../core/plan.js'
import {parseReply,clean,envForChild,providerFailure} from '../core/models.js'
import {resuming} from '../core/plan.js'
import {start} from '../server.js'
import {pipeline,check} from '../core/pipeline.js'
const folder=()=>{const base=resolve('.local/agent');mkdirSync(base,{recursive:true});return mkdtempSync(join(base,'db-'))}
const probe='从零设计一辆光电循迹小车，预算 300 元'
test('在线服务异常只展示可采取的操作，不回显凭据和原始错误',()=>{
 for(const [vendor,raw,code,expect] of [
  ['codex','model_not_found',1,/型号/],['agy','User location is not supported',3,/地区/],
  ['api','insufficient_user_quota',403,/额度不足/],['api','',401,/身份验证/],['api','',429,/频率/]
 ]){
  const message=providerFailure(vendor,raw+' private-info',code)
  assert.match(message,expect)
  assert.doesNotMatch(message,/private-info/)
 }
})
test('明确继续跳过模型，修改参数清除旧断点，避免误读相邻数值',()=>{
 assert(resuming(' 继续验证！'))
 assert(!resuming('继续把轮距改为 130 mm'))
 assert.deepEqual(interpret('保留探头 轮距改到 130 mm',defaults).changes,{trackMm:130})
 const db=new Store(folder())
 try{
  const p=db.create('小车',{})
  p.request={mode:'tune'}
  revise(p,{probeMm:55})
  assert.equal(p.request,null)
 }finally{db.close()}
})
test('咨询、创建、修改、继续均服从现有项目和用户原意',()=>{
 const results=[
  [probe,null,'create'],['请画一个差速小车',null,'create'],['我想做台寻迹车',null,'create'],
  ['降到150元会怎样',defaults,'ask'],['为什么是双轮',defaults,'ask'],['自动下单',defaults,'ask'],
  ['探头前移 10 mm',defaults,'edit'],['轮距改成 130 毫米',defaults,'edit'],['预算上限 200 元',defaults,'edit'],
  ['继续',defaults,'resume'],['恢复任务',defaults,'resume'],['继续验证',defaults,'resume'],
  ['做一台循线车，无需打印',null,'create'],['探头往后移 4 毫米',defaults,'edit'],['更换电机需要哪些步骤？',defaults,'ask']]
 for(const [t,s,expected] of results)assert.equal(interpret(t,s).intent,expected,t)
 const spec=validate(interpret(probe).changes)
 assert.equal(spec.budget,300)
 assert.equal(interpret('探头往后移 4 毫米',spec).changes.probeMm,46)
 assert.equal(interpret('总预算改为 200 元，家里没有 3D 打印机',spec).changes.noPrinter,true)
 assert.equal(interpret('如果探头前移 15 mm 会怎样',spec,{intent:'edit',changes:{probeMm:65},reply:'改'}).intent,'ask')
 assert.equal(interpret('继续',null).intent,'ask')
 assert.equal(bill(spec).unknown,1)
})
test('无效模型输出、越界与非数字参数全部拒绝',()=>{
 for(const x of [null,false,'',[],{probeMm:NaN},{probeMm:'50'},{noPrinter:0},{trackMm:105},{price:0},{wheelMm:90},JSON.parse('{"__proto__":123}')])assert.throws(()=>validate(x))
 for(const x of ['{}','{"intent":"ask","changes":[],"reply":"好"}','{"intent":"exec","changes":{},"reply":"OK"}','null'])assert.throws(()=>parseReply(x))
 const out=parseReply('{"intent":"edit","changes":{"probeMm":60},"reply":"建议前移"}')
 assert.equal(out.changes.probeMm,60)
 assert.equal(interpret('再往前调一点',defaults,out).confirm,true)
 assert.throws(()=>interpret('轮径 1000 mm',defaults))
})
test('凭据、路径和工具环境隔离',()=>{
 const secret='sk-'+'x'.repeat(20)
 assert.doesNotMatch(clean('密钥 '+secret+' 路径 D:\\private\\dir a Token = xyz'),/xxx|private|xyz/)
 assert.equal(Object.keys(envForChild()).some(k=>/secret|token|_key/i.test(k)),false)
 const d=folder()
 assert.throws(()=>guard(d,'..','v'))
 assert.throws(()=>guard(d,'name:stream'))
})
test('确认、版本继承和回退，改动影响按依赖区分',()=>{
 const dir=folder(),db=new Store(dir),p=db.create('小车',{})
 version(p).steps={cad:{ok:true},build:{ok:true},single:{ok:true},full:{ok:true}}
 revise(p,{budget:100});assert.equal(p.head,1);assert.equal(p.pending.base,1)
 revise(p,p.pending.changes,{accepted:true});assert.equal(p.head,2);assert(version(p).steps.full)
 revise(p,{budget:400,probeMm:60});assert.equal(p.head,3)
 assert.deepEqual(Object.keys(version(p).steps),['build'])
 p.head=1;revise(p,{speedMmS:270});assert.equal(p.head,4)
 assert.deepEqual(Object.keys(version(p).steps),['cad']);assert.equal(p.versions[1].spec.budget,100)
 p.status='running';db.save(p,'interrupt');db.close()
 const second=new Store(dir);assert.equal(second.get(p.id).status,'interrupted')
 second.db.prepare('UPDATE projects SET content=? WHERE id=?').run('{}',p.id)
 assert.throws(()=>second.get(p.id),/校验失败/);second.close()
})
test('API 防止重复提交、跨站调用、旧版本写入及任意路径读取',async()=>{
 const a=await start({dir:folder()})
 const post=(data,headers={})=>fetch(a.url+'/api/command',{method:'POST',headers:{'Content-Type':'application/json','x-workshop':'local',...headers},body:JSON.stringify({key:randomUUID(),...data})})
 try{
  assert.equal((await post({},{origin:'http://example.invalid'})).status,403)
  assert.equal((await fetch(a.url+'/core/store.js')).status,404)
  assert.equal((await fetch(a.url+'/.local/fw/arm')).status,404)
  const req={key:randomUUID(),action:'chat',text:probe,auto:false}
  const res=await post(req)
  const {project}=JSON.parse((await res.text()).trim())
  assert.equal((await post(req)).status,400)
  assert.equal((await post({id:project.id,head:2,action:'update',changes:{probeMm:60}})).status,400)
  const x=await post({id:project.id,head:1,action:'update',changes:{probeMm:60}})
  assert.equal(JSON.parse((await x.text()).trim()).project.head,2)
  assert.equal(a.store.list().length,1)
 }finally{await a.close()}
})
test('已完成的步骤不会重复运行，篡改后的断点必须停下',async()=>{
 const db=new Store(folder()),p=db.create('test',{})
 try{
  const run=(rebuild=false)=>pipeline(db,p,{mode:'build',rebuild},()=>{},new AbortController().signal)
  assert(await run())
  const step=version(p).steps.build
  assert(check(db,p,step))
  const bytes=readFileSync(db.folder(p,step.path,'follower.bin'))
  appendFileSync(db.folder(p,step.path,'follower.bin'),'test')
  assert(!check(db,p,step))
  await assert.rejects(run(),/校验不符/);assert.equal(p.status,'stale')
  assert(await run(true))
  assert.notEqual(version(p).steps.build.path,step.path)
  assert.deepEqual(bytes,readFileSync(db.folder(p,version(p).steps.build.path,'follower.bin')))
 }finally{db.close()}
})
