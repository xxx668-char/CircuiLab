import test from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import fs from 'node:fs'
import {deflateSync} from 'node:zlib'
import {extractPdfSummary,parseBomAttachment,inspectImageAttachment} from '../core/ecosystem/datasheet-parser.js'
import {createSkillRegistry} from '../core/ecosystem/skills.js'
import {guidanceFor} from '../core/ecosystem/pcb-knowledge.js'
import {createMcpRegistry} from '../core/ecosystem/mcp-registry.js'
import {runReActAgent} from '../core/agent/react-loop.js'
import {ask} from '../core/llm/client.js'
import {startServer} from '../server/index.js'
import {attachments} from '../server/attachments.js'

fs.mkdirSync('tmp/verify-v03',{recursive:true})
const temp=()=>fs.mkdtempSync(path.resolve('tmp/verify-v03/eco-'))
const secret='private-value-739'
const config={id:'mock',name:'Mock',command:process.execPath,args:[path.resolve('test/fixtures/mock-mcp-server.mjs')],
  env:{MOCK_KEY:secret},enabled:true,allowWrite:false}
const args={currentA:1,tempRiseC:10,oz:1}
const custom={id:'lab-rtc',title:'RTC review',description:'Timekeeping',triggers:['RTC'],tags:['clock'],content:'检查 LSE 负载'}
test('all five relevant checks survive ranking, custom entries fit or are accounted for',()=>{
  const dataDir=temp(),registry=createSkillRegistry({builtinDir:path.resolve('skills'),projectsRoot:dataDir,dataDir})
  registry.create(custom)
  for(const prompt of ['STM32F103 USB-C 模拟采集 RS-485 制造 RTC','RTC 制造 RS-485 模拟采集 USB-C STM32F103']){
    const {knowledge,matchedSkills}=registry.match({prompt})
    assert.equal(matchedSkills.length,3)
    for(const stage of ['selection','wiring','inspect','edit','manufacture']){
      const result=guidanceFor(knowledge,stage),sent=result.lines.join('\n')
      assert.ok(sent.length<=1800)
      for(const id of ['MCU','USBC','AFE','BUS','DFM','FLOW-'+stage])assert.equal(sent.split('['+id+'@').length,2)
      assert.match(sent,/LSE 负载/)
      assert.doesNotMatch(sent,/DRIVE@/)
      assert.ok(guidanceFor(knowledge,stage,80).omitted.includes('BUS'))
    }
  }
  registry.toggle('power-tree-usbc',false)
  assert.doesNotMatch(JSON.stringify(registry.match({prompt:'USB-C'}).knowledge),/USBC@|power-tree-usbc/)
})
test('model actually receives matched knowledge, never the disabled topic',async()=>{
  const dataDir=temp(),skillRegistry=createSkillRegistry({builtinDir:path.resolve('skills'),projectsRoot:dataDir,dataDir})
  skillRegistry.toggle('analog-opamp-adc',false)
  let sent
  await runReActAgent({skillRegistry,prompt:'STM32F103 USB-C 模拟采集 RS-485 制造',client:({prompt})=>{
    sent=prompt
    return {summary:'read'}
  }})
  for(const id of ['MCU','USBC','BUS','DFM'])assert.ok(sent.includes('['+id+'@'))
  assert.ok(!sent.includes('[AFE@')&&Buffer.byteLength(sent)<=12288)
})
const png=Buffer.from('89504e470d0a1a0a0000000d4948445200000140000000f0','hex')

test('PDF FlateDecode, literal escapes, TJ arrays, encryption and inflate limits',()=>{
  function pdf(source){
    const stream=deflateSync(source)
    return Buffer.concat([Buffer.from('%PDF-1.4\n1 0 obj\n<< /Length '+stream.length+' /Filter /FlateDecode >>\nstream\n'),
      stream,Buffer.from('\nendstream\nendobj\n%%EOF')])
  }
  const buf=pdf('BT [(STM32) -15 (F103C8T6)] TJ (LQFP-48 \\(3.3 V\\)) Tj ET')
  const r=extractPdfSummary(buf)
  assert.equal(r.textExtracted,true)
  assert.deepEqual(r.detectedParts,['STM32F103C8T6'])
  assert.deepEqual(r.packages,['LQFP-48'])
  assert.deepEqual(r.voltages,['3.3V'])
  assert.match(r.excerpt,/\(3.3 V\)/)
  assert.equal(extractPdfSummary(Buffer.from('<<>>\nstream\n(ESP32 5V) Tj\nendstream')).excerpt,'ESP32 5V')
  for(const input of [Buffer.concat([buf,Buffer.from('/Encrypt')]),pdf('x'.repeat(2**21)),buf.subarray(0,70)]){
    const empty=extractPdfSummary(input)
    assert.equal(empty.textExtracted,false)
    assert.match(empty.warning,/扫描版或加密/)
  }
})

test('BOM 中英文表头、转义引号、TSV、JSON 和 200 行截断',()=>{
  const csv='\uFEFF位号,LCSC,Comment,封装,数量\r\n"R1,R2",C21190,"1k ""1%""",0603,2\r\n'
  assert.deepEqual(parseBomAttachment(csv,'.csv').rows,[{ref:'R1,R2',part:'C21190',value:'1k "1%"',footprint:'0603',qty:'2'}])
  const tsv=parseBomAttachment('编号\tPackage\n'+'C1\t0603\n'.repeat(210),'.tsv')
  assert.equal(tsv.count,210)
  assert.equal(tsv.rows.length,200)
  assert.match(tsv.summaryText,/0603/)
  assert.deepEqual(parseBomAttachment('[{"Designator":"U1","Part":"C8734","Qty":1}]','.json').rows,[{ref:'U1',part:'C8734',qty:1}])
})

test('PNG/JPEG 尺寸与图片大小限制，原图不进入附件摘要',async()=>{
  const image=inspectImageAttachment(png,'.png')
  assert.deepEqual([image.width,image.height,image.visionReady],[320,240,true])
  assert.equal(inspectImageAttachment(Buffer.concat([png,Buffer.alloc(4194304)]),'.png').base64,undefined)
  const jpeg=Buffer.from('ffd8ffe000040000ffc2000b0800f0014001011100ffd9','hex')
  const j=inspectImageAttachment(jpeg,'.jpg')
  assert.deepEqual([j.width,j.height,j.mime],[320,240,'image/jpeg'])
  for(let n=0;n<14;n++)assert.equal(inspectImageAttachment(jpeg.subarray(0,n),'.jpeg').visionReady,false)
  const [file]=await attachments([{name:'pcb.png',base64:image.base64}])
  assert.equal(file.info.base64,undefined)
  assert.equal(file.visionInputs[0].base64,image.base64)
})

test('ask sends image blocks to both HTTP protocols',async t=>{
  const payloads=[]
  t.mock.method(globalThis,'fetch',async (url,opts)=>{
    payloads.push(JSON.parse(opts.body).messages[0].content)
    return Response.json({summary:'done'})
  })
  const images=[{mime:'image/png',base64:png.toString('base64')}]
  for(const provider of ['openai','anthropic'])await ask({provider},{prompt:'test',images})
  assert.equal(payloads[0][1].image_url.url,'data:image/png;base64,'+images[0].base64)
  assert.deepEqual(payloads[1][1].source,{type:'base64',media_type:'image/png',data:images[0].base64})
})

test('技能检索、持久启停、动态根目录和链接越界',()=>{
  const dataDir=temp()
  let root=temp()
  const make=()=>createSkillRegistry({builtinDir:path.resolve('skills'),dataDir,projectsRoot:()=>root})
  const s=make()
  assert.deepEqual(s.list().map(v=>v.id).sort(),['analog-opamp-adc','bus-can-rs485','contest-review-checklist',
    'jlc-smt-dfm','motor-driver-hbridge','pcb-layout-review','power-tree-usbc','stm32-minsys'])
  assert.ok(s.list().every(v=>v.builtin))
  const match=()=>make().match({prompt:'STM32F103 最小系统'})
  assert.match(match().promptContext,/BOOT0/)
  s.toggle('stm32-minsys',false)
  assert.equal(match().matchedSkills.length,0)
  s.toggle('stm32-minsys',true)
  assert.equal(s.create(custom).builtin,false)
  assert.equal(make().get(custom.id).content,custom.content)
  const full=s.match({prompt:'电赛 DRC USB-C SMT STM32',explicitIds:[custom.id]})
  assert.equal(full.matchedSkills[0].id,custom.id)
  assert.equal(full.matchedSkills.length,3)
  assert.ok(full.promptContext.length<=4000)
  assert.throws(()=>s.remove('stm32-minsys'),/内置/)
  for(const id of ['../x','..\\y','CON','a/b'])assert.throws(()=>s.create({...custom,id}))
  s.remove(custom.id)
  assert.equal(s.list().length,8)
  root=temp()
  fs.symlinkSync(dataDir,path.join(root,'.circuilab'),'junction')
  assert.throws(()=>s.create(custom),/链接/)
})

test('stdio 发现、调用、凭据脱敏与 ReAct 模式授权',async()=>{
  const dataDir=temp(),mcpRegistry=createMcpRegistry({dataDir})
  assert.throws(()=>mcpRegistry.upsert({...config,args:'invalid'}))
  assert.throws(()=>mcpRegistry.upsert({...config,env:[]}))
  assert.ok(!JSON.stringify(mcpRegistry.upsert(config)).includes(secret))
  const info=await mcpRegistry.test('mock')
  assert.equal(info.tools[0].name,'calc_trace_width')
  assert.ok(info.latencyMs>=0)
  assert.ok(!JSON.stringify(createMcpRegistry({dataDir}).list()).includes(secret))
  const tool='mcp:mock:calc_trace_width'
  const skillRegistry=createSkillRegistry({dataDir,builtinDir:path.resolve('skills'),projectsRoot:temp()})
  const result=await runReActAgent({mcpRegistry,skillRegistry,prompt:'STM32',client:({prompt,observations})=>{
    assert.ok(!prompt.includes(tool))
    return observations.length?{summary:'完成'}:{summary:'计算',tool,args}
  }})
  assert.equal(JSON.parse(result.observations[0].detail).code,'TOOL_NOT_AUTHORIZED')
  assert.ok(!JSON.stringify(result).includes(secret))
  assert.equal(result.matchedSkills[0].id,'stm32-minsys')
  mcpRegistry.upsert({...config,allowWrite:true})
  assert.equal(mcpRegistry.listAvailableTools({allowWrite:true}).length,1)
  assert.equal(mcpRegistry.listAvailableTools({allowWrite:false}).length,0)
  const denied=await runReActAgent({mcpRegistry,client:({observations})=>observations.length?{summary:'停'}:{summary:'尝试',tool,args}})
  assert.match(denied.observations[0].error,/授权/)
  await assert.rejects(mcpRegistry.callTool('mock','calc_trace_width',args),/授权/)
  assert.ok((await mcpRegistry.callTool('mock','calc_trace_width',args,{allowWrite:true})).structuredContent.widthMm>0)
  mcpRegistry.remove('mock')
  assert.deepEqual(mcpRegistry.list(),[])
})

test('MCP handles split Content-Length frames, cancellation and deadlines',async()=>{
  const registry=createMcpRegistry({dataDir:temp()})
  await registry.test({...config,args:[...config.args,'--framed'],framing:'content-length'})
  assert.ok((await registry.callTool('mock','calc_trace_width',args)).structuredContent.widthMm>0)
  const wait={...config,args:[...config.args,'--wait']}
  await assert.rejects(registry.test({...wait,timeoutMs:80}),/超时/)
  const controller=new AbortController()
  const pending=registry.test(wait,{signal:controller.signal})
  controller.abort()
  await assert.rejects(pending,{name:'AbortError'})
})

test('REST skills, MCP discovery, plan metadata and attachment persistence',async t=>{
  const dataDir=temp()
  const {server,url}=await startServer({dataDir,projectsRoot:temp(),headless:true})
  t.after(()=>server.close())
  async function api(route,body,method=body?'POST':'GET'){
    const res=await fetch(url+'/api/'+route,{method,headers:{'Content-Type':'application/json'},body:JSON.stringify(body)})
    const data=await res.json()
    assert.ok(res.ok,data.error)
    assert.ok(!JSON.stringify(data).includes(secret))
    return data
  }
  assert.equal((await api('health')).version,'1.0.0-rc.2')
  assert.equal((await api('skills')).length,8)
  await api('skills',custom)
  assert.equal((await api('skills/toggle',{id:custom.id,enabled:false})).enabled,false)
  await api('skills/'+custom.id,undefined,'DELETE')
  await api('mcp/servers',config)
  assert.equal((await api('mcp/servers/mock/test',{})).tools.length,1)
  assert.equal((await api('mcp/servers'))[0].tools[0].name,'calc_trace_width')
  await api('mcp/servers/mock',undefined,'DELETE')
  const base64=png.toString('base64')
  const job=await api('tasks',{prompt:'STM32 最小系统',attachments:[{name:'board.png',base64}]})
  const stream=await (await fetch(url+'/api/tasks/'+job.id+'/stream')).text()
  assert.ok(!stream.includes(base64))
  const task=await api('tasks/'+job.id)
  assert.equal(task.status,'completed',task.error)
  assert.equal(task.plan.matchedSkills[0].id,'stm32-minsys')
  assert.equal(task.plan.attachments[0].width,320)
  assert.ok(!fs.readFileSync(path.join(dataDir,'tasks.json'),'utf8').includes(base64))
})
