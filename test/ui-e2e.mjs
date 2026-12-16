import test from 'node:test'
import assert from 'node:assert/strict'
import {chromium} from 'playwright-core'
import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'
const {startServer}=await import(process.env.CIRCUILAB_PACKED_WEB==='1'?
  '../dist/'+fs.readFileSync('dist/active.txt','utf8').trim()+'/resources/app/server/index.js':'../server/index.js')

test('浏览器模块不依赖 Node 内置模块',()=>{
  const files=fs.readdirSync('web',{recursive:true}).filter(file=>file.endsWith('.js'))
  assert.ok(files.length)
  for(const file of files)assert.doesNotMatch(fs.readFileSync(path.join('web',file),'utf8'),/['"\x60]node:/,file)
})

test('真实 Chromium · 启动台、画布、双任务与取消隔离',{timeout:90000},async t=>{
  const dir=path.resolve('tmp/ui-screenshots')
  fs.mkdirSync(dir,{recursive:true})
  const temp=fs.mkdtempSync(path.resolve('tmp/ui-'))
  process.env.TMP=process.env.TEMP=process.env.TMPDIR=temp
  const projectsRoot=path.join(temp,'projects')
  const pins=[{pinNumber:'1',pinName:'A'},{pinNumber:'2',pinName:'K'}]
  const item={part:'C6186',name:'LED',manufacturerPart:'LED',footprint:'LED-0603',pins,
    previewPads:[{num:'1',x:-.8,y:0,w:.8,h:.9},{num:'2',x:.8,y:0,w:.8,h:.9}]}
  const {server,url}=await startServer({dataDir:temp,projectsRoot,headless:true,
    lookup:async queries=>queries.includes('C6186')?[item]:[]})
  // Local protocol peer keeps each real request in flight until the UI assertions finish.
  const waiting=[],requests=[],checks=[],modelQueries=[]
  const peer=http.createServer(async(req,res)=>{
    if(req.url==='/v1/models'){
      modelQueries.push(req.headers.authorization==='Bearer sk-integration')
      return res.end(JSON.stringify({data:[{id:'gpt-6.3-astra'},{id:'integration'},{id:'integration'}]}))
    }
    let data=''
    for await(const chunk of req)data+=chunk
    const {reasoning_effort,messages,model}=JSON.parse(data)
    if(messages[0].content.endsWith('仅回复连接成功')){
      checks.push({model,authorized:req.headers.authorization==='Bearer sk-integration'})
      res.setHeader('Content-Type','application/json')
      return res.end(JSON.stringify({choices:[{message:{content:'连接成功'}}]}))
    }
    requests.push(messages[0].content)
    if(requests.length>2){
      res.setHeader('Content-Type','application/json')
      return res.end(JSON.stringify({choices:[{message:{content:JSON.stringify({summary:'附件核对完成'})}}]}))
    }
    res.writeHead(200,{'Content-Type':'text/event-stream'})
    res.write('data: '+JSON.stringify({choices:[{delta:{content:'{"summary":"'}}]})+'\n\n')
    waiting.push({res,reasoning_effort})
  })
  await new Promise(resolve=>peer.listen(0,'127.0.0.1',resolve))
  t.after(()=>{for(const s of [peer,server]){s.closeAllConnections();s.close()}})
  const browser=await chromium.launch({channel:'chrome',headless:true,env:{...process.env,LOCALAPPDATA:temp,APPDATA:temp},args:['--disable-crash-reporter','--no-first-run']})
  t.after(()=>browser.close())
  const page=await browser.newPage({viewport:{width:1440,height:900},deviceScaleFactor:1})
  const pageErrors=[]
  page.on('pageerror',e=>{pageErrors.push(e.message);console.error(e)})
  page.setDefaultTimeout(7000)
  const $=s=>page.locator(s)
  const click=s=>$(s).click()
  const frame=()=>page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(()=>r()))))
  async function overflow(){
    const overflowPx=await page.evaluate(()=>Math.max(...[document.documentElement,document.body,document.querySelector('section:not([hidden])'),
      ...document.querySelectorAll('#edaSettings:not([hidden]),#edaSettings .panel,#edaSettings article,dialog[open]')].map(e=>e.scrollWidth-e.clientWidth)))
    assert.equal(overflowPx,0)
  }
  async function shot(name){
    await frame();await overflow()
    await page.screenshot({path:path.join(dir,name+'-1440.png'),animations:'disabled'})
  }
  const home=await page.goto(url)
  assert.equal(home.headers()['content-security-policy'],"default-src 'self'; style-src 'self' 'unsafe-inline'; object-src 'none'; frame-ancestors 'none'")
  await $('#runtime .row').first().waitFor()
  for(const width of [1600,1024,1440]){
    await page.setViewportSize({width,height:900});await frame();await overflow()
    assert.doesNotMatch(await $('body').innerText(),/示例|演示|电赛|Mod[e]x|吉祥物|内缩/)
  }
  assert.equal(await $('.brand small').innerText(),'v0.3.1')
  assert.equal(await $('.brand h1').innerText(),'CircuiLab v0.3.1')
  const skillStatus=$('#runtime .row').filter({hasText:'Hardware Skills'})
  const mcpStatus=$('#runtime .row').filter({hasText:'MCP 工具扩展'})
  assert.match(await skillStatus.innerText(),/已启用 4 \/ 4 项/)
  assert.match(await mcpStatus.innerText(),/已连接或配置 0 项/)
  await shot('launchpad-dark')
  const presets=await (await fetch(url+'/api/providers')).json()
  const seeded=presets.filter(p=>p.group==='cli-account'&&p.available)
  // Exercise both first-run branches regardless of which CLIs are installed here.
  for(const available of [false,true]){
    const fresh=await browser.newPage()
    fresh.on('pageerror',e=>pageErrors.push(e.message))
    fresh.setDefaultTimeout(7000)
    await fresh.route('**/api/providers',route=>route.fulfill({
      json:presets.map(p=>p.group==='cli-account'?{...p,available}:p)
    }))
    await fresh.goto(url)
    await fresh.locator('#launchComposer .manage-providers').click()
    const cards=fresh.locator('.provider-card')
    assert.equal(await cards.count(),available?2:0)
    assert.equal(await fresh.locator('.provider-card.is-active').count(),available?1:0)
    if(available){
      await cards.first().locator('[data-action=edit]').click()
      assert.ok(await fresh.locator('#profileKey').isHidden())
      assert.ok(await fresh.locator('#fetchModels').isHidden())
      await fresh.locator('#cancelProvider').click()
      fresh.on('dialog',dialog=>dialog.accept())
      for(let i=0;i<2;i++)await cards.first().locator('[data-action=delete]').click()
      await fresh.reload()
      await fresh.locator('#launchComposer .manage-providers').click()
    }
    await fresh.locator('#providers .empty').waitFor()
    assert.equal(await fresh.locator('#launchComposer .service option').count(),1)
    await fresh.close()
  }
  const providerTab='[aria-controls=providerSettings]'
  await click('#launchComposer .manage-providers')
  assert.equal(await $(providerTab).getAttribute('aria-selected'),'true')
  assert.equal(await $('.provider-card').count(),seeded.length)
  assert.equal(await $('#providers .row').count(),0)
  assert.equal(await $('.provider-card.is-active').count(),Math.min(1,seeded.length))
  if(!seeded.length)await $('#providers .empty').waitFor()
  await click('#rail [data-nav=launchpad]')
  await click('#fixture')
  const canvas=$('#pcbCanvas')
  await $('#metrics').filter({hasText:'150 器件'}).waitFor()
  await frame()
  assert.match(await $('#metrics').innerText(),/140 × 95 mm · 4L · 150 器件 · 60 网络/)
  const stats=await canvas.evaluate(c=>[c.width,c.height,new Set(new Uint32Array(c.getContext('2d').getImageData(0,0,c.width,c.height).data.buffer)).size])
  assert.ok(stats[0]>1300&&stats[1]>800&&stats[2]>100)
  await shot('large-board-dark')
  const measure=()=>canvas.evaluate(c=>[performance.now(),c.getFrameCount()])
  await page.mouse.move(700,410)
  await page.mouse.down({button:'middle'})
  const [start,from]=await measure()
  await page.mouse.move(760,485,{steps:75})
  await page.mouse.up({button:'middle'})
  await frame()
  const [end,to]=await measure()
  assert.ok(to>from)
  console.log('平移绘制 '+(to-from)+' 帧，用时 '+Math.round(end-start)+' ms，平均 '+((to-from)*1000/(end-start)).toFixed(1)+' fps')
  await page.keyboard.press('k')
  await page.mouse.move(746,454);await page.mouse.wheel(0,460);await frame()
  const level=()=>canvas.evaluate(c=>c.getLodLevel())
  assert.equal(await level(),'overview')
  await page.mouse.wheel(0,-1150);await frame();assert.equal(await level(),'detail')
  const before=await $('#position').innerText()
  await $('#minimapCanvas').click({position:{x:46,y:50}})
  await page.mouse.move(746,454);await frame()
  assert.notEqual(await $('#position').innerText(),before)
  await page.keyboard.press('k')
  const pixels=()=>canvas.evaluate(c=>{
    const px=c.getContext('2d').getImageData(0,0,c.width,c.height).data
    let n=0
    for(let i=0;i<px.length;i+=4)if(px[i]===192&&px[i+1]===82&&px[i+2]===65)n++
    return n
  })
  await frame()
  const full=await pixels()
  await $('#spotlightInput').fill('3V3');await frame()
  assert.equal(await canvas.getAttribute('data-spotlight'),'3V3')
  assert.ok(full>100&&await pixels()<full/2)
  await shot('large-board-spotlight')
  await $('#spotlightInput').fill('U12');assert.equal(await canvas.getAttribute('data-spotlight'),'U12')
  await $('#spotlightInput').fill('');await page.keyboard.press('Tab')
  await click('#layerBtn');assert.ok(await $('#layerDrawer').isVisible())
  await click('#single');await frame();assert.match(await $('#single').getAttribute('class'),/active/)
  await click('#single');await click('#layerBtn')
  await click('#themeToggle');assert.equal(await $('html').getAttribute('data-theme'),'light')
  await shot('large-board-light')
  await click('#themeToggle');await page.keyboard.press('m')
  await page.mouse.click(600,400);await page.mouse.click(700,500)
  await $('#telemetry').filter({hasText:'ΔX'}).waitFor()
  await page.keyboard.press('b')
  await page.mouse.move(530,290);await page.mouse.down();await page.mouse.move(870,590,{steps:8});await page.mouse.up()
  await $('#copilotComposer .scope').filter({hasText:/框选区 [1-9]/}).waitFor()
  await click('#copilotComposer .scope')
  await click('#copilotComposer .manage-providers')
  const relay='.provider-card[data-provider=relay]',deep='.provider-card[data-provider=deepseek]'
  const endpoint='http://127.0.0.1:'+peer.address().port+'/v1'
  await click('#addProvider')
  await $('#addProviderModal').waitFor()
  assert.equal(await $('#presetList button').count(),11)
  await click('[data-filter=relay]')
  await $('#presetSearch').fill('兼容中转站')
  assert.equal(await $('#presetList button').count(),1)
  await click('[data-preset=relay]')
  await $('#profileLabel').fill('主力中转站')
  await $('#profileUrl').fill(endpoint)
  await $('#profileKey').fill('sk-integration')
  await click('#fetchModels')
  await $('#providerFeedback').filter({hasText:'已载入 2 个模型'}).waitFor()
  assert.equal(await $('#profileModel option[value=integration]').count(),1)
  await shot('provider-editor')
  await click('#saveProvider')
  await $(relay).waitFor()
  const relayId=await $(relay).getAttribute('data-profile')
  await click('#addProvider')
  await $('#presetSearch').fill('API.DEEPSEEK.COM')
  await click('[data-preset=deepseek]')
  assert.equal(await $('#profileModel').inputValue(),'deepseek-v4-pro')
  await $('#profileLabel').fill('备用 DeepSeek')
  await $('#profileKey').fill('mock-backup')
  await click('#saveProvider')
  await click(deep+' [data-action=activate]')
  assert.match(await $(deep+' .profile-status').innerText(),/使用中/)
  await click(relay+' [data-action=activate]')
  await click(relay+' [data-action=copy]')
  assert.equal(await $(relay).count(),2)
  const copy=$(relay).filter({hasText:'副本'})
  assert.notEqual(await copy.getAttribute('data-profile'),relayId)
  await copy.locator('[data-action=edit]').click()
  await $('#profileUrl').fill('http://localhost:'+peer.address().port+'/v1')
  await $('#profileUrl').press('Tab')
  assert.equal(await $('#profileKey').inputValue(),'')
  await $('#profileKey').fill('mock-copy')
  await $('#profileModel').selectOption('')
  await $('#customModel').fill('other-model')
  await click('#saveProvider')
  assert.equal(await copy.locator('.model').inputValue(),'other-model')
  page.once('dialog',dialog=>dialog.accept())
  await copy.locator('[data-action=delete]').click()
  await copy.waitFor({state:'detached'})
  await click(relay+' [data-action=fetch]')
  await $('#toast').filter({hasText:'已载入 2 个模型'}).waitFor()
  assert.deepEqual(modelQueries,[true,true])
  await click(relay+' [data-action=test]')
  await $(relay+' .measured').filter({hasText:/\d+ ms/}).waitFor()
  assert.deepEqual(checks,[{model:'gpt-6.3-astra',authorized:true}])
  assert.doesNotMatch(await $('#providers').innerText(),/sk-integration|mock-backup/)
  assert.equal(await $('.provider-card').count(),seeded.length+2)
  for(const selector of ['#launchComposer .service','#copilotComposer .service']){
    assert.equal(await $(selector+' option').count(),seeded.length+3)
    assert.equal(await $(selector).inputValue(),relayId)
    assert.equal(await $(selector+' option:checked').textContent(),'主力中转站 · gpt-6.3-astra')
  }
  await click('[aria-controls=edaSettings]')
  await $('#edaTools').filter({hasText:'KiCad CLI'}).waitFor()
  assert.ok(await $('#providerSettings').isHidden())
  const builtin=['contest-review-checklist','jlc-smt-dfm','power-tree-usbc','stm32-minsys']
  assert.deepEqual((await $('#skillsPanel article').evaluateAll(rows=>rows.map(row=>row.dataset.skill))).sort(),builtin)
  assert.equal(await $('#skillsPanel article').filter({hasText:'内置'}).count(),4)
  assert.equal(await $('#skillsPanel [data-action=delete]').count(),0)
  const stm='[data-skill="stm32-minsys"]'
  await click(stm+' summary')
  await $(stm+' pre').filter({hasText:'VDDA'}).waitFor()
  await click(stm+' summary')
  async function toggle(row,enabled){
    await click(row+' [role=switch]')
    await $(row+' [role=switch][aria-checked="'+enabled+'"]').waitFor()
  }
  await toggle(stm,false)
  await skillStatus.filter({hasText:'已启用 3 / 4 项'}).waitFor({state:'attached'})
  await toggle(stm,true)
  await skillStatus.filter({hasText:'已启用 4 / 4 项'}).waitFor({state:'attached'})
  async function fillDialog(selector,values){
    await $(selector+'[open]').waitFor()
    for(const [key,value] of Object.entries(values))await $(selector+' [name="'+key+'"]').fill(value)
    await overflow()
    await click(selector+' [type=submit]')
    await $(selector).waitFor({state:'hidden'})
  }
  async function deleteRow(row){
    page.once('dialog',dialog=>dialog.accept())
    await click(row+' [data-action=delete]')
    await $(row).waitFor({state:'detached'})
  }
  await click('#addSkill')
  const custom='[data-skill="rtc-review"]'
  await fillDialog('#skillModal',{id:'rtc-review',title:'RTC 时钟检查',description:'核对负载电容',
    triggers:'RTC, LSE',content:'## RTC\n检查 <LSE> 电容'})
  await $(custom).filter({hasText:'RTC 时钟检查'}).waitFor()
  assert.match(await $(custom).innerText(),/自定义/)
  await click(custom+' summary')
  await $(custom+' pre').filter({hasText:'检查 <LSE> 电容'}).waitFor()
  await deleteRow(custom)
  assert.equal(await $('#skillsPanel article').count(),4)

  await click('#addMcp')
  const mock='[data-server="trace-tools"]'
  await fillDialog('#mcpModal',{id:'trace-tools',name:'走线计算',command:'node',
    args:'test/fixtures/mock-mcp-server.mjs',env:'MOCK_KEY=local-test-value'})
  await $(mock).filter({hasText:'只读'}).waitFor()
  assert.doesNotMatch(await $(mock).innerText(),/local-test-value/)
  await $(mock).getByRole('button',{name:'测试连接'}).click()
  await $(mock+' .tool-preview').filter({hasText:'calc_trace_width'}).waitFor()
  await $(mock+' .latency.measured').filter({hasText:/\d+ ms/}).waitFor()
  await toggle(mock,false)
  await mcpStatus.filter({hasText:'已连接或配置 0 项'}).waitFor({state:'attached'})
  await toggle(mock,true)
  await mcpStatus.filter({hasText:'已连接或配置 1 项'}).locator('.dot.ok').waitFor({state:'attached'})
  assert.match(await $(mock).innerText(),/calc_trace_width/)
  await $('#toast').waitFor({state:'hidden'})
  for(const theme of ['dark','light']){
    if(theme==='light')await click('#themeToggle')
    assert.equal(await $('html').getAttribute('data-theme'),theme)
    for(const width of [1600,1024,1440]){
      await page.setViewportSize({width,height:900});await frame();await overflow()
    }
    await $('[data-view=settings]').evaluate(el=>el.scrollTop=el.scrollHeight)
    await shot('ecosystem-'+theme)
  }
  await click('#themeToggle')
  await deleteRow(mock)
  await mcpStatus.filter({hasText:'已连接或配置 0 项'}).waitFor({state:'attached'})
  await click('[aria-controls=workspaceSettings]')
  assert.ok(await $('#projectsRoot').isVisible())
  await click('#rail [data-nav=workbench]')
  await click('#copilotComposer .manage-providers')
  for(const width of [1024,1440]){
    await page.setViewportSize({width,height:900});await frame();await overflow()
  }
  await shot('providers-ccswitch')
  await $(relay+' .model').selectOption('integration')
  assert.equal(await $(relay+' .latency').innerText(),'未测')
  assert.equal(await $('#copilotComposer .service option:checked').textContent(),'主力中转站 · integration')
  await click('#rail [data-nav=workbench]')
  await $('#copilotComposer .effort').selectOption('high')
  for(const title of ['电源网络分析','CAN 总线检查']){
    await $('#copilotInput').fill(title)
    await click('#copilotComposer .run')
    await $('#stream .step.active').filter({hasText:'分析工程请求'}).waitFor()
    if(title.startsWith('电源'))await click('#newTask')
  }
  await $('#badge').filter({hasText:'2'}).waitFor()
  await click('#rail [data-nav=launchpad]')
  await $('#dock .running .agent-work-card progress').nth(1).waitFor()
  assert.equal(await $('#dock .running').count(),2)
  await click('#rail [data-nav=tasks]')
  await $('#taskList .running .step.active').nth(1).waitFor()
  await shot('parallel-tasks')
  assert.equal(waiting.length,2);assert.ok(waiting.every(w=>w.reasoning_effort==='high'))
  await $('#taskList .task').filter({hasText:'电源网络分析'}).locator('[data-jump]').click()
  for(const label of ['CAN 总线检查','电源网络分析']){
    await $('#strip button').filter({hasText:label}).click()
    await $('#stream .running h3').filter({hasText:label}).waitFor()
  }
  await click('.stop');await $('#stream .cancelled').waitFor()
  await $('#strip button').filter({hasText:'CAN 总线检查'}).click()
  await $('#stream .running').waitFor()
  waiting[1].res.end('data: '+JSON.stringify({choices:[{delta:{content:'检查完成"}'}}]})+'\n\ndata: [DONE]\n\n')
  await $('#stream .completed').waitFor()
  assert.ok(await $('#badge').isHidden())
  const tasks=await (await fetch(url+'/api/tasks')).json()
  assert.deepEqual(tasks.map(t=>t.status),['completed','cancelled'])
  assert.ok(tasks[1].ended>tasks[0].started&&tasks[0].ended>tasks[1].started)
  assert.doesNotMatch(fs.readFileSync(path.join(temp,'tasks.json'),'utf8'),/sk-integration|apiKey/)
  await click('#rail [data-nav=launchpad]')
  assert.equal(await $('#recent .recent').count(),0)
  const boardText='(kicad_pcb (net 1 "VDD") (gr_rect (start 0 0)(end 25 15)(layer "Edge.Cuts")) (segment (start 1 1)(end 5 1)(width 0.2)(layer "F.Cu")(net 1)))'
  await $('#import').setInputFiles({name:'主控板.kicad_pcb',mimeType:'application/octet-stream',buffer:Buffer.from(boardText)})
  await $('#boardTitle').filter({hasText:'主控板.kicad_pcb'}).waitFor()
  await click('#themeToggle')
  await page.reload()
  await $('#recent .recent').filter({hasText:'主控板.kicad_pcb'}).click()
  assert.equal(await $('html').getAttribute('data-theme'),'light')
  await $('#metrics').filter({hasText:'25 × 15 mm'}).waitFor()
  await click('#aiBtn')
  assert.equal(await $('#copilotComposer .service').inputValue(),relayId)
  await $('#copilotComposer .service').selectOption({value:''})
  await $('#copilotInput').fill('全板检查')
  await click('#copilotComposer .run')
  await $('#stream .completed .answer').filter({hasText:'几何检查完成'}).waitFor()
  await overflow()
  await click('#rail [data-nav=settings]')
  await overflow()
  await shot('providers-light')
  await click('[aria-controls=workspaceSettings]')
  assert.equal(await $('#projectsRoot').inputValue(),projectsRoot)
  const newRoot=path.join(temp,'工程目录')
  await $('#projectsRoot').fill(newRoot)
  await click('#saveRoot')
  await $('#activeRoot').filter({hasText:newRoot}).waitFor()
  await click('#openRoot')
  await $('#toast').filter({hasText:newRoot}).waitFor()
  await click('#rail [data-nav=launchpad]')
  const file={name:'电源需求.md',mimeType:'text/markdown',buffer:Buffer.from('测量 VDD 的最小间距')}
  await $('#launchComposer .attachment-input').setInputFiles(file)
  const pill=$('#launchComposer .attachment-pill')
  assert.match(await pill.innerText(),/电源需求.md/)
  await pill.locator('button').click()
  assert.equal(await pill.count(),0)
  await $('#launchComposer').evaluate(el=>{
    const dataTransfer=new DataTransfer()
    dataTransfer.items.add(new File(['测量 VDD 的最小间距'],'电源需求.md',{type:'text/markdown'}))
    el.dispatchEvent(new DragEvent('drop',{bubbles:true,cancelable:true,dataTransfer}))
  })
  await pill.waitFor()
  await $('#launchComposer .service').selectOption(relayId)
  await $('#launchComposer .policy').selectOption({label:'先规划后确认'})
  await $('#launchInput').fill('按要求核对电源')
  await click('#launchComposer .run')
  const dock=$('#dock .plan-approval-card')
  await dock.waitFor()
  assert.equal(await dock.locator('li').count(),3)
  assert.ok((await dock.innerText()).includes(file.name))
  assert.equal(requests.length,2)
  await $('#dock .awaiting_approval [data-jump]').click()
  const plan=$('#stream .plan-approval-card')
  await plan.waitFor()
  const workspace=await plan.locator('[data-folder]').getAttribute('data-folder')
  assert.equal(path.dirname(workspace),newRoot)
  assert.ok((await plan.innerText()).includes(workspace))
  assert.ok(fs.existsSync(path.join(workspace,'agent/plan.md')))
  assert.ok(!fs.existsSync(path.join(workspace,'agent/report.md')))
  await plan.locator('input').fill('仅核对顶层')
  await shot('approval')
  await plan.getByRole('button',{name:'确认并开始执行'}).click()
  const complete=$('#stream .completed').filter({hasText:'附件核对完成'})
  await complete.waitFor()
  assert.ok((await complete.innerText()).includes(workspace))
  assert.ok(await complete.getByRole('button',{name:'打开目录'}).isVisible())
  assert.match(requests[2],/仅核对顶层/)
  assert.match(requests[2],/测量 VDD 的最小间距/)
  assert.deepEqual(fs.readFileSync(path.join(workspace,'uploads',file.name)),file.buffer)
  assert.equal(fs.readFileSync(path.join(workspace,'board/source.kicad_pcb'),'utf8'),boardText)
  for(const f of ['plan.md','trace.json','report.md','project.circuilab.json']){
    assert.ok(fs.statSync(path.join(workspace,'agent',f)).size)
  }
  await $('#copilotComposer .attachment-input').setInputFiles(file)
  await $('#copilotComposer .attachment-pill').waitFor()
  await $('#copilotComposer .policy').selectOption({label:'先规划后确认'})
  await $('#copilotInput').fill('取消附件任务')
  await click('#copilotComposer .run')
  await click('#stream .plan-approval-card [data-cancel]')
  await $('#stream .cancelled').waitFor()
  assert.equal(requests.length,3)
  // More waiting plans than Chromium's per-origin HTTP/1 connection limit.
  await click('#rail [data-nav=launchpad]')
  await $('#launchComposer .service').selectOption({value:''})
  for(let i=1;i<=7;i++){
    await $('#launchInput').fill('等待核对 '+i)
    await click('#launchComposer .run')
    await $('#dock .plan-approval-card').nth(i-1).waitFor()
  }
  await $('#launchComposer .policy').selectOption('auto')
  await $('#launchInput').fill('独立运行')
  await click('#launchComposer .run')
  await click('#rail [data-nav=tasks]')
  await $('#taskList .completed').filter({hasText:'独立运行'}).waitFor()
  assert.equal(await $('#taskList .plan-approval-card').count(),7)
  for(let i=0;i<7;i++){
    await $('#taskList .plan-approval-card [data-cancel]').first().click()
    await $('#taskList .plan-approval-card').nth(6-i).waitFor({state:'detached'})
  }
  await overflow()
  await click('#rail [data-nav=launchpad]')
  if(await $('html').getAttribute('data-theme')==='light')await click('#themeToggle')
  await click('#rail [data-nav=catalog]')
  await $('#catalogQuery').fill('C6186')
  await click('#catalogForm button')
  await $('#catalogItems .footprint').waitFor()
  assert.match(await $('#catalogItems').innerText(),/1 A/)
  await click('#catalogItems [data-use]')
  assert.match(await $('#launchInput').inputValue(),/C6186/)
  const submit=async data=>{
    const response=await fetch(url+'/api/tasks',{method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({mode:'design',requireApproval:true,...data})})
    assert.equal(response.status,202)
    const task=await response.json()
    await page.reload()
    await $('#dock [data-id="'+task.id+'"] [data-jump]').click()
    return task
  }
  await submit({prompt:'核对指示灯封装',componentPlan:{parts:[{ref:'D1',part:'C6186',nets:['LED','GND'],role:'状态指示灯'}]}})
  await plan.locator('.bom .footprint').waitFor()
  assert.match(await plan.innerText(),/BOM 与封装核对/)
  assert.match(await plan.innerText(),/C6186/)
  assert.equal(await plan.locator('svg.footprint rect').count(),2)
  await shot('plan-footprints')
  await plan.locator('[data-cancel]').click()
  await $('#stream .cancelled').waitFor()
  const design=await submit({prompt:'指示灯模块',target:'kicad',componentPlan:{
    schematic:'(kicad_sch (lib_symbols (symbol "LED")) (symbol (lib_id "LED")(property "Reference" "D1")))',
    pcb:'(kicad_pcb (gr_rect (start 0 0)(end 20 14)(layer "Edge.Cuts")) (footprint "LED-0603" (at 10 7)(layer "F.Cu")(property "Reference" "D1")(pad "1" smd rect (at -0.8 0)(size 0.8 0.9)(layers "F.Cu"))(pad "2" smd rect (at 0.8 0)(size 0.8 0.9)(layers "F.Cu"))))'}})
  await plan.locator('[data-approve]').click()
  await $('#schTab').waitFor()
  for(const width of [1600,1024,1440]){
    await page.setViewportSize({width,height:900});await frame();await overflow()
  }
  await click('#schTab')
  await $('#sheetPage [data-ref=D1]').waitFor()
  await $('#sheetPage img').evaluate(img=>img.decode())
  await click('#pcbTab')
  assert.ok(await $('#schematic').isHidden())
  await click('#schTab')
  await click('#sheetPage [data-ref=D1]')
  assert.equal(await canvas.getAttribute('data-spotlight'),'D1')
  assert.ok(await $('#schematic').isHidden())
  await $('#copilotComposer .service').selectOption({value:''})
  await $('#copilotInput').fill('继续检查指示灯')
  await click('#copilotComposer .run')
  await $('#continuity').filter({hasText:'rev-002'}).waitFor()
  await $('#stream .completed').waitFor()
  const turns=await (await fetch(url+'/api/projects/'+design.projectId+'/conversation')).json()
  assert.equal(turns.length,4)
  await click('#continuity')
  await $('#history p').filter({hasText:'继续检查指示灯'}).waitFor()
  await overflow()
  const files=[
    ['datasheet.pdf',Buffer.from('%PDF-1.4\n<<>>\nstream\n(STM32F103C8T6 LQFP-48 3.3V) Tj\nendstream\n%%EOF')],
    ['parts.csv',Buffer.from('Designator,Part,Qty\nU1,C8734,1')],
    ['board.png',Buffer.from('89504e470d0a1a0a0000000d4948445200000140000000f0','hex')]
  ]
  await submit({mode:'read',prompt:'STM32 最小系统附件核对',attachments:files.map(([name,b])=>({name,base64:b.toString('base64')}))})
  await $('#stream .task-skills').filter({hasText:'stm32-minsys'}).waitFor()
  for(const text of ['STM32F103C8T6 · LQFP-48','BOM 1 行','320 × 240 px']){
    await plan.locator('.plan-file small').filter({hasText:text}).waitFor()
  }
  await plan.locator('[data-approve]').click()
  await click('#stream .completed .plan-history summary')
  await $('#stream .plan-history .plan-file small').filter({hasText:'BOM 1 行'}).waitFor()
  await overflow()
  // Replay a completed layout locally. Native JLC signoff has its own live test.
  const report={diffPairs:[{pos:'USB_DP',neg:'USB_DM'}],geometry:{stitchVias:12},
    repairHistory:[{attempt:0,passed:false},{attempt:1,passed:true}]}
  await page.route('**/api/tasks',route=>route.fulfill({json:[{
    id:'layout-review',title:'USB-C 布局复核',status:'completed',progress:100,output:'',steps:[],
    created:1,ended:2,matchedSkills:[{id:'power-tree-usbc'}],result:{report}
  }]}),{times:1})
  await page.reload()
  await $('#dock .task-geometry').filter({hasText:'差分对 1 组 · 缝合过孔 12 颗 · DRC 自修复 1 次'}).waitFor()
  assert.match(await $('#dock .task-skills').innerText(),/power-tree-usbc/)
  await overflow()
  assert.deepEqual(pageErrors,[])
  assert.equal(pageErrors.length,0)
  console.log(JSON.stringify({overflowPx:0,widths:[1600,1440,1024],canvas:stats.slice(0,2),parallel:2,pageErrors}))
})
