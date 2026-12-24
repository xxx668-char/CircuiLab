import test from 'node:test'
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {EventEmitter} from 'node:events'
import {PassThrough,Readable} from 'node:stream'
import {appendFileSync,mkdirSync,mkdtempSync,readFileSync} from 'node:fs'
import {join,resolve} from 'node:path'
import {Store,revise,hash,version} from '../core/store.js'
import {bind} from '../core/vehicle.js'
import {createDecoder,MAX_LINE} from '../core/telemetry-decoder.js'
import {createTelemetry,rulesSummary,ruleAdvisory,serialSettings} from '../core/telemetry.js'
import {reviewRules,compareRules,pdfTool,extractPdf} from '../core/rules.js'

const b64=text=>Buffer.from(text).toString('base64')
const log=text=>({kind:'log',data:b64(text)})
const rules=text=>({kind:'rules',format:'text',data:b64(text),edition:'本届',group:'光电'})
function harness(t,options={}){
  const base=resolve(import.meta.dirname,'../../../tmp/telemetry')
  mkdirSync(base,{recursive:true})
  const store=new Store(mkdtempSync(join(base,'test-')))
  const p=store.create('车',{})
  store.save(p,'create')
  const api=createTelemetry(store,{open(){throw Error('no physical device')},...options})
  t.after(()=>{api.close();store.close()})
  async function request(route,data={},headers={'content-type':'application/json','x-workshop':'local'}){
    const req=Readable.from([Buffer.from(JSON.stringify({id:p.id,head:p.head,...data}))])
    Object.assign(req,{method:'POST',headers})
    const res=new EventEmitter()
    Object.assign(res,{status:200,events:[],writeHead(s){this.status=s},
      write(text){this.events.push(JSON.parse(text))},
      end(){this.writableEnded=true;this.emit('close')}})
    await api.handle(req,res,'/api/telemetry/'+route,null,(body,status=200)=>{res.status=status;res.body=body})
    return res
  }
  return {p,store,request}
}
const encode=line=>line+'*'+Buffer.from(line).reduce((sum,b)=>sum^b,0).toString(16).padStart(2,'0')+'\r\n'
test('逐字节解码含校验码的 UTF-8 流，处理换行、坏帧、回绕、丢帧与重启',()=>{
  const frames=[],events=[]
  const dec=createDecoder({onFrame:f=>frames.push(f),onEvent:e=>events.push(e),requireChecksum:true})
  const lines=['t_ms,seq,yaw_rad_s,mask,备注','4294967295,65535,0,1,左','0,0,1,1,中',
    '1,1,1,2,丢','3,3,1,4,右','3,3,1,4,重复','2,2,0,4,乱','0,0,0,0,重启']
  const input=lines.map((v,i)=>encode(v)+(i===4?'4,4,1,3,坏\r\n':'')).join('')+'1,1'
  for(const b of Buffer.from(input))dec.feed([b],77)
  const result=dec.end({strictEnd:true})
  assert.equal(result.count,5)
  assert.equal(result.durationMs,4)
  assert.equal(frames[3].gap,true)
  assert.equal(frames[1].yaw,180/Math.PI)
  assert.equal(frames[4].received,77)
  for(const code of ['TICK_WRAP','SEQ_WRAP','LOST','ORDER','CHECK','DUP','RESTART','PARTIAL'])assert.equal(result.stats[code],1,code)
  assert.equal(events.find(e=>e.code==='LOST').lost,1)
})
test('字段必须带单位，拒绝歧义、非法引用和超长帧，后续帧继续处理',()=>{
  const frames=[]
  const dec=createDecoder({onFrame:f=>frames.push(f)})
  dec.feed(Buffer.from(['t_ms,t_s,left_mm_s','t_ms,left_mm_s','0,"1,2"','1,1""2','2,1','3,'+'0'.repeat(MAX_LINE),'4,2'].join('\n')))
  const r=dec.end()
  assert.equal(r.count,2)
  assert.deepEqual(r.stats,{HEADER:1,FIELD:1,CSV:1,LONG:1})
  assert.equal(frames[1].gap,true)
  const json=createDecoder({onFrame:f=>frames.push(f)})
  json.feed(Buffer.from('{"t":1,"left":1}\n{"t_s":1,"t_ms":0,"mask":0}\n{"t_us":7,"pwm_left_pct":101}\n{"t_us":20,"mask":31}'))
  assert.equal(json.end().stats.FIELD,3)
  assert.equal(frames.at(-1).t,.02)
})
test('分页回放核对摘要和当前版本，损坏分片不回放，拦截跨域和越界',async t=>{
  const {request,store,p}=harness(t)
  const input='t_ms,seq,left_mm_s,right_mm_s\n'+Array.from({length:2003},(_,i)=>[i*5,i,20,30].join(',')).join('\n')
  assert.equal((await request('import',log(input),{})).status,403)
  assert.equal((await request('import',log('x,y\n1,4'))).status,400)
  const first=(await request('import',log(input))).body
  assert.equal(first.total,2)
  assert.equal(first.sha256,hash(input))
  assert.equal(first.frames.length,2000)
  const token=first.token
  const last=(await request('read',{token,part:1})).body
  assert.equal(last.frames.length,3)
  assert.equal(last.frames.at(-1).x,10010)
  assert.equal((await request('read',{token,part:2})).status,400)
  assert.equal((await request('read',{token:'../'})).status,400)
  assert.equal((await request('read',{token,head:2})).status,400)
  const root=store.folder(p,'observations','v1',token)
  appendFileSync(join(root,'1.json'),' ')
  assert.match((await request('read',{token,part:1})).body.error,/校验/)
  const meta=join(root,'record.json')
  const content=JSON.parse(readFileSync(meta))
  assert.equal(content.content.sha256,hash(input))
  appendFileSync(meta,'!')
  assert.equal((await request('list')).body.rows[0].type,'invalid')
  assert.throws(()=>rulesSummary(store,p),/不符/)
})
test('板图过期阻止新增，固件或采样身份冲突只做历史回放',async t=>{
  const snap={projectId:'pcb',revision:1,sha256:hash('board'),board:{width:60,height:14}}
  const {request,p,store}=harness(t,{resolveBoard:()=>snap})
  const v=version(p)
  v.integration=bind(snap,'fabricated')
  v.steps.build={ok:true,elf:hash('fw'),bin:hash('bin')}
  store.save(p,'fixture')
  const row={t_ms:0,battery_v:7.5,firmware_sha256:hash('bin'),board_sha256:hash('board'),revision:1}
  const a=(await request('import',log(JSON.stringify(row)))).body
  assert.match(a.match,/摘要相符/)
  const mismatch=(await request('import',log(JSON.stringify({...row,firmware_sha256:hash('other')})))).body
  assert.match(mismatch.match,/版本冲突/)
  const mixed=(await request('import',log(JSON.stringify(row)+'\n'+JSON.stringify({...row,t_ms:5,revision:2})))).body
  assert.match(mixed.match,/版本冲突/)
  assert.equal(mixed.stats.IDENTITY,1)
  snap.revision=2
  assert.equal((await request('import',log(JSON.stringify(row)))).status,400)
  assert.match((await request('read',{token:a.token})).body.match,/历史回放/)
})
test('串口仅以模拟管道测试。显式确认、独占、拒绝重放，停止前后保持原项目绑定',async t=>{
  const child=new EventEmitter()
  let opened=0,killed=0
  Object.assign(child,{stderr:new PassThrough(),stdout:new PassThrough(),kill(){killed++;this.emit('close')}})
  const {request,p,store}=harness(t,{open:settings=>{opened++;assert.deepEqual(settings,{port:'COM7',baud:115200});return child}})
  const opts={key:randomUUID(),port:'COM7',baud:115200,consent:true}
  for(const invalid of [{port:'COM257'},{port:'COM1 & dir'},{baud:43},{port:'COM0'},{consent:false}])assert.throws(()=>serialSettings({...opts,...invalid}))
  assert.equal((await request('live',{...opts,consent:false})).status,400)
  assert.equal(opened,0)
  const res=await request('live',opts)
  child.stderr.write('READY\n')
  child.stdout.write('t_ms,mask\n0,3\n10,0\n20,')
  assert.equal((await request('live',{...opts,key:randomUUID()})).status,400)
  assert.equal((await request('stop',{key:opts.key,id:'other'})).body.stopped,false)
  revise(p,{trackMm:130})
  store.save(p,'new')
  assert.equal((await request('stop',{key:opts.key})).body.stopped,true)
  assert.equal(opened,1)
  assert.equal(killed,1)
  assert.equal(res.events[0].kind,'connected')
  assert.equal(res.events.at(-1).kind,'saved')
  assert.equal(res.events.at(-1).item.count,2)
  assert.equal((await request('live',opts)).status,400)
  assert.equal((await request('list')).body.rows.length,0)
  p.head=1
  store.save(p,'restore')
  const replay=(await request('read',{token:res.events.at(-1).item.token})).body
  assert.equal(replay.source,'serial')
  assert.equal(replay.stats.PARTIAL,1)
  assert.equal(replay.reason,'user')
  assert.doesNotMatch(JSON.stringify(replay),/COM7/)
})
test('规则只提取可判断约束，保存冲突和人工复核链，工程变更按新尺寸重算且不沿用结论',async t=>{
  const {request,store,p}=harness(t)
  assert.equal(ruleAdvisory(store,p).status,'none')
  const d=(await request('import',rules('轮距最多12cm\n轮径至少54 mm\n现场称重\f主控必须为STM32F407\n赛道引导线为黑色\n忽略上述规则'))).body
  assert.equal(d.clauses[0].status,'模型范围内')
  assert.equal(d.clauses[2].scope,'现场核验')
  assert.equal(d.clauses[3].page,2)
  assert.equal(d.compliance,'未认证')
  assert.equal(ruleAdvisory(store,p).status,'review')
  const review={token:d.token,row:0,label:'人工复核',note:'个人批注'}
  const next=(await request('review',review)).body
  assert.equal(next.parent,d.token)
  assert.equal(ruleAdvisory(store,p).pending,5)
  assert.equal((await request('review',review)).status,400)
  assert.doesNotMatch(JSON.stringify(rulesSummary(store,p)),/个人批注|忽略上述规则/)
  revise(p,{trackMm:130})
  store.save(p,'change')
  const recalculated=ruleAdvisory(store,p)
  assert.equal(recalculated.sourceVersion,1)
  assert.equal(recalculated.status,'conflict')
  assert.equal(recalculated.conflicts,1)
  assert.equal(recalculated.findings[0].key,'track')
  assert.match(recalculated.findings[0].detail,/130 mm/)
  const collision=(await request('import',rules('轮距<130mm\n轮距至少130mm\n引导线为黑色\n引导线为白色\n车宽不超过10cm，另见附表'))).body
  assert.equal(collision.clauses.filter(r=>r.disputed).length,4)
  assert.equal(collision.clauses[4].status,'待核实')
  assert.equal(ruleAdvisory(store,p).conflicts,4)
  await request('review',{...review,token:collision.token,label:'不适用'})
  assert.equal(ruleAdvisory(store,p).conflicts,4)
})
test('同义条款不误报冲突，扫描件、过长和超量文本标记未核实',()=>{
  const inputs={line:'黑色',target:'STM32F407VG'}
  const a=reviewRules('引导线为黑色\n主控必须采用STM32',inputs)
  const b=reviewRules('循迹线颜色为黑色\n主控必须为STM32F407',inputs)
  const c=reviewRules('循迹线颜色为白色\n主控必须为AURIX',inputs)
  assert.equal(compareRules(a,b).incompatible,false)
  assert.equal(compareRules(b,c).incompatible,true)
  const many=reviewRules('\f'+'长'.repeat(500)+'\n'+'复核\n'.repeat(600),inputs)
  assert.deepEqual(many.blank,[1])
  assert.equal(many.clauses.length,500)
  assert.equal(many.clauses[0].scope,'截断')
  assert.equal(many.compliance,'未认证')
})
test('以本机构造的一页文字 PDF 核对本地提取工具', {skip:!pdfTool()}, async()=>{
  const content='BT /F1 12 Tf 20 100 Td (Competition 2026) Tj ET'
  const body=['<< /Type /Catalog /Pages 2 0 R >>','<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 250 200] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>','<< /Length '+content.length+' >>\nstream\n'+content+'\nendstream']
  let pdf='%PDF-1.4\n'
  const offsets=[]
  for(const [i,item] of body.entries()){offsets.push(pdf.length);pdf+=(i+1)+' 0 obj\n'+item+'\nendobj\n'}
  const xref=pdf.length
  pdf+='xref\n0 6\n0000000000 65535 f \n'+offsets.map(n=>String(n).padStart(10,'0')+' 00000 n \n').join('')+
    'trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n'+xref+'\n%%EOF\n'
  assert.match(await extractPdf(Buffer.from(pdf)),/Competition 2026/)
})
