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

test('P3 Chromium · 局部改板预览、验收报告和制造状态',{timeout:60000},async t=>{
  const dir=path.resolve('tmp/ui-screenshots')
  fs.mkdirSync(dir,{recursive:true})
  const temp=fs.mkdtempSync(path.resolve('tmp/ui-p3-'))
  const {server,url}=await startServer({dataDir:temp,projectsRoot:path.join(temp,'projects'),headless:true,
    verifyNative:async()=>({passed:true,erc:'passed',drcCount:0,ratlineCount:0,edaVersion:'4.1.126'})})
  t.after(()=>{server.closeAllConnections();server.close()})
  const browser=await chromium.launch({channel:'chrome',headless:true,env:{...process.env,LOCALAPPDATA:temp,APPDATA:temp,
    TMP:temp,TEMP:temp},args:['--disable-crash-reporter','--no-first-run']})
  t.after(()=>browser.close())
  const page=await browser.newPage({viewport:{width:1440,height:900},deviceScaleFactor:1})
  const errors=[]
  page.on('pageerror',e=>errors.push(e.message))
  const $=s=>page.locator(s)
  const response=(path,method='POST')=>page.waitForResponse(r=>r.url().endsWith(path)&&r.request().method()===method)
  const text=`(kicad_pcb (layers (0 "F.Cu" signal) (31 "B.Cu" signal))
    (net 1 "3V3") (gr_rect (start 0 0) (end 20 12) (layer "Edge.Cuts"))
    (footprint "C_0603" (layer "F.Cu") (at 6 6) (property "Reference" "C4")
      (pad "1" smd rect (at 0 0) (size .8 .8) (layers "F.Cu") (net 1)))
    (segment (start 6 6) (end 10 6) (width .25) (layer "F.Cu") (net 1)))`
  await page.goto(url)
  const opening=response('/boards/open')
  await $('#import').setInputFiles({name:'Local-Edit.kicad_pcb',mimeType:'application/octet-stream',buffer:Buffer.from(text)})
  const board=await (await opening).json()
  await $('#localEditBtn').click()
  const card=$('#localEditCard')
  assert.equal(await card.locator('[name=ref]').inputValue(),'C4')
  await card.locator('[name=dxMm]').fill('0.75')
  const previewing=response('/local-edit/preview')
  await $('#previewLocalEdit').click()
  const previewResponse=await previewing
  assert.ok(previewResponse.ok())
  assert.deepEqual(previewResponse.request().postDataJSON(),{plan:[{op:'move_component',ref:'C4',dxMm:.75,dyMm:0,rotateDeg:0,follow:true}]})
  await card.locator('#localEditPreview').waitFor()
  assert.match(await card.innerText(),/C4 · ΔX 0\.75 mm/)
  assert.match(await card.innerText(),/3V3/)
  assert.match(await card.innerText(),/锁定边界[\s\S]*完整网表[\s\S]*外部触点/)
  assert.match(await card.innerText(),/SHA-256 [a-f0-9]{12}/)
  for(const width of [1024,1600,1440]){
    await page.setViewportSize({width,height:900})
    await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve()))))
    const overflow=await page.evaluate(()=>Math.max(...[...document.querySelectorAll(
      'html,body,main,.hud,#copilotDrawer,#localEditPanels,#localEditCard'
    )].map(el=>el.scrollWidth-el.clientWidth)))
    assert.equal(overflow,0,'Viewport '+width)
  }
  assert.ok(await $('#pcbCanvas').isVisible())
  await page.screenshot({path:path.join(dir,'p3-local-edit-preview-1440.png'),animations:'disabled'})
  const confirming=response('/local-edit/confirm')
  await $('#confirmLocalEdit').click()
  const confirmResponse=await confirming
  assert.ok(confirmResponse.ok())
  const result=await confirmResponse.json()
  assert.equal(result.accepted,true)
  assert.equal(result.board.components.find(c=>c.ref==='C4').x,board.components.find(c=>c.ref==='C4').x+.75)
  await card.waitFor({state:'hidden'})
  await $('#localEditReport').filter({hasText:'原生检查：通过'}).waitFor()
  assert.equal(await $('#revSelect').inputValue(),result.revisionId)
  assert.match(await $('#localEditReport').innerText(),/制造检查：未运行[\s\S]*实物验证：未运行/)
  assert.ok(await $('#pcbCanvas').isVisible())

  // A finished task provides the navigation entry for the same real revision.
  await page.route('**/api/tasks',route=>route.fulfill({json:[{
    id:'p3-revision',projectId:board.projectId,revision:result.revision,title:'局部改板',
    status:'completed',progress:100,steps:[],created:1,ended:2,result:{verification:result.verification}
  }]}))
  await page.reload()
  await $('#rail [data-nav=tasks]').click()
  const reportRequest=response('/revisions/'+result.revisionId+'/report','GET')
  await $('#taskList [data-view-report=p3-revision]').click()
  assert.ok((await reportRequest).ok())
  const report=$('#localEditReport')
  await report.filter({hasText:'4.1.126'}).waitFor()
  assert.match(await report.innerText(),/报告绑定[\s\S]*有效[\s\S]*ERC[\s\S]*通过[\s\S]*DRC \/ 飞线[\s\S]*0 \/ 0/)
  const checking=response('/dfm')
  await $('#deliveryBtn').click()
  const dfm=await (await checking).json()
  assert.equal(dfm.verification.manufacturing.status,'passed')
  await $('#dfmReport .dfm-summary').waitFor()
  await $('#closeDelivery').click()
  await report.filter({hasText:'制造检查：通过'}).waitFor()
  await $('#rail [data-nav=tasks]').click()
  assert.match(await $('#taskList [data-id=p3-revision] .task-section-acceptance').innerText(),/制造检查：通过/)
  assert.deepEqual(errors,[])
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
  let catalogGate
  const {server,url}=await startServer({dataDir:temp,projectsRoot,headless:true,
    lookup:async queries=>{await catalogGate?.promise;return queries.includes('C6186')?[item]:[]}})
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
      ...document.querySelectorAll('#providerSettings,#providers,.composer .actions,#edaSettings:not([hidden]),#edaSettings .panel,#edaSettings article,dialog[open],.hud,#tools,.delivery-grid,.delivery-panel,.dfm-bom,.pack-files')].map(e=>e.scrollWidth-e.clientWidth)))
    assert.equal(overflowPx,0)
  }
  async function shot(name){
    await frame();await overflow()
    const filename=name+'-1440.png'
    await page.screenshot({path:path.join(dir,filename),animations:'disabled'})
    if(name.startsWith('v06-routing-')){
      fs.mkdirSync('artifacts',{recursive:true})
      fs.copyFileSync(path.join(dir,filename),path.join('artifacts',filename))
    }
  }
  const home=await page.goto(url)
  assert.equal(home.headers()['content-security-policy'],"default-src 'self'; style-src 'self' 'unsafe-inline'; object-src 'none'; frame-ancestors 'none'")
  await $('#runtime .row').first().waitFor({state:'attached'})
  for(const width of [760,1280,1600,1024,1440]){
    await page.setViewportSize({width,height:900});await frame();await overflow()
    assert.doesNotMatch(await $('body').innerText(),/示例|演示|电赛|Mod[e]x|吉祥物|内缩/)
  }
  assert.equal(await $('.brand small').innerText(),'v1.0.0-rc.2')
  assert.equal(await $('.brand h1').innerText(),'CircuiLab v1.0.0-rc.2')
  assert.deepEqual(await (await fetch(url+'/api/health')).json(),{ok:true,version:'1.0.0-rc.2'})
  assert.equal(await $('#launchComposer .effort').inputValue(),'auto')
  await $('#launchInput').fill('怎么选择电机驱动芯片？')
  await $('#launchInput').dispatchEvent('keydown',{key:'Enter',ctrlKey:true,isComposing:true})
  assert.equal(await $('#assistantThread').isVisible(),false)
  await $('#launchInput').fill('')
  await click('#homeMore > summary')
  await click('#lessons summary')
  await $('#lessons div').filter({hasText:'重新布线'}).waitFor()
  await click('#lessons summary')
  const skillStatus=$('#runtime .row').filter({hasText:'Hardware Skills'})
  const mcpStatus=$('#runtime .row').filter({hasText:'MCP 工具扩展'})
  assert.match(await skillStatus.innerText(),/已启用 8 \/ 8 项/)
  assert.match(await mcpStatus.innerText(),/已连接或配置 0 项/)
  await shot('launchpad-dark')
  async function checkLayers(name){
    const policy=$('#'+name+'Composer .layout-policy')
    assert.ok(await policy.isHidden())
    const mode=$('#'+name+'Composer .mode'),layers=$('#'+name+'BoardLayers'),target=$('#'+name+'Composer .target')
    assert.ok(await layers.isHidden()&&await target.isHidden())
    await mode.selectOption('design')
    assert.ok(await layers.isVisible()&&await target.isVisible())
    assert.equal(await policy.inputValue(),'balanced')
    await policy.selectOption('compare')
    await target.selectOption('kicad')
    assert.ok(await policy.isHidden())
    await target.selectOption('jlc')
    assert.ok(await policy.isVisible())
    assert.equal(await policy.inputValue(),'compare')
    await target.selectOption('auto')
    await policy.selectOption('balanced')
    assert.deepEqual(await layers.locator('option').evaluateAll(rows=>rows.map(row=>row.value)),['2','4'])
    assert.equal(await layers.inputValue(),'2')
    await layers.selectOption('4')
    for(const width of [1600,1024,1440]){
      await page.setViewportSize({width,height:900});await frame();await overflow()
    }
    await layers.selectOption('2')
    await mode.selectOption('read')
    assert.ok(await layers.isHidden()&&await target.isHidden())
  }
  await click('#launchComposer .advanced-toggle')
  await checkLayers('launch')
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
    let mem={profiles:[],roleRouting:{plannerProfileId:'',fastProfileId:'',fallbackProfileId:''},updatedAt:null}
    await fresh.route('**/api/providers/store',route=>{
      const req=route.request()
      if(req.method()==='PUT')mem={...req.postDataJSON(),updatedAt:new Date().toISOString()}
      return route.fulfill({json:mem})
    })
    await fresh.goto(url)
    await fresh.locator('#launchComposer .manage-providers').click()
    const cards=fresh.locator('.provider-card')
    const cliCount=presets.filter(p=>p.group==='cli-account').length
    assert.equal(await cards.count(),available?cliCount:0)
    assert.equal(await fresh.locator('.provider-card.is-active').count(),available?1:0)
    if(available){
      await fresh.locator('.provider-card[data-provider=agy-cli] [data-action=edit]').click()
      assert.ok(await fresh.locator('#profileKey').isHidden())
      assert.equal(await fresh.locator('#fetchModels').isHidden(),false)
      await fresh.locator('#cancelProvider').click()
      await fresh.locator('.provider-card[data-provider=codex-cli] [data-action=edit]').click()
      assert.ok(await fresh.locator('#profileKey').isHidden())
      assert.ok(await fresh.locator('#fetchModels').isHidden())
      await fresh.locator('#cancelProvider').click()
      fresh.on('dialog',dialog=>dialog.accept())
      const emptied=fresh.waitForResponse(r=>r.url().endsWith('/api/providers/store')&&
        r.request().method()==='PUT'&&r.request().postDataJSON().profiles.length===0)
      for(let i=0;i<cliCount;i++)await cards.first().locator('[data-action=delete]').click()
      assert.ok((await emptied).ok())
      await fresh.locator('#detectedCli [data-quick-add]').first().waitFor()
      await fresh.evaluate(()=>localStorage.clear())
      await fresh.reload()
      await fresh.locator('#launchComposer .manage-providers').click()
    }else assert.equal(mem.updatedAt,null)
    await fresh.locator('#providers .empty').waitFor()
    assert.equal(await fresh.locator('#launchComposer .service option').count(),1)
    if(!available){
      const legacy={id:'legacy',provider:'relay',label:'旧配置',group:'relay',model:'legacy-model',fetchedModels:[]}
      await fresh.evaluate(p=>localStorage.setItem('providerProfiles',JSON.stringify([p])),legacy)
      const migrated=fresh.waitForResponse(r=>r.url().endsWith('/api/providers/store')&&r.request().method()==='PUT')
      await fresh.reload()
      assert.ok((await migrated).ok())
      assert.equal(mem.profiles[0].provider,'custom')
      assert.equal(mem.profiles[0].group,'api')
      assert.equal(mem.profiles[0].label,legacy.label)
      assert.equal(mem.profiles[0].model,legacy.model)
      await fresh.locator('#runtime .row').first().waitFor({state:'attached'})
      await fresh.locator('#launchComposer .manage-providers').click()
      assert.equal(await fresh.locator('#roleRoutingCard').count(),0)
      await fresh.locator('#rail [data-nav=launchpad]').click()
      await fresh.locator('#launchComposer .service').selectOption(legacy.id)
      await fresh.locator('#launchComposer .advanced-toggle').click()
      await fresh.locator('#launchComposer .mode').selectOption('design')
      await fresh.locator('#launchBoardLayers').selectOption('4')
      await fresh.locator('#launchInput').fill('四层电源模块')
      // Inspect the design payload without starting a model or EDA worker.
      await fresh.route('**/api/assistant/plans',route=>route.fulfill({status:400,json:{error:'仅核对设计请求'}}))
      const designRequest=fresh.waitForRequest(r=>r.url().endsWith('/api/assistant/plans')&&r.method()==='POST')
      await fresh.locator('#launchComposer .run').click()
      const payload=(await designRequest).postDataJSON()
      assert.equal(payload.layers,4)
      assert.equal(payload.profileId,legacy.id)
      assert.equal(payload.apiKey,undefined)
      assert.equal(payload.roleRouting,undefined)
      assert.equal(payload.mode,'design')
      assert.equal(mem.roleRouting.fastProfileId,'')
    }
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
  if(!await $('#fixture').isVisible())await click('#homeMore > summary')
  await click('#fixture')
  const canvas=$('#pcbCanvas')
  await $('#metrics').filter({hasText:'150 器件'}).waitFor()
  await frame()
  assert.match(await $('#metrics').innerText(),/140 × 95 mm · 4L · 150 器件 · 60 网络/)
  const stats=await canvas.evaluate(c=>[c.width,c.height,new Set(new Uint32Array(c.getContext('2d').getImageData(0,0,c.width,c.height).data.buffer)).size])
  assert.ok(stats[0]>1300&&stats[1]>800&&stats[2]>100)
  await shot('large-board-dark')
  assert.ok(await $('#revBar').isHidden()&&await $('#rotateBtn').isDisabled())
  await click('#deliveryBtn')
  await $('#toast').filter({hasText:'请先打开真实本地工程'}).waitFor()
  assert.ok(await $('#deliveryModal').isHidden())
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
  await $('#contextChipBar .v1-ctx-chip').filter({hasText:/框选区 [1-9]/}).waitFor()
  await click('#contextChipBar .v1-ctx-chip')
  await checkLayers('copilot')
  await click('#copilotComposer .manage-providers')
  const relay='.provider-card[data-provider=custom]',deep='.provider-card[data-provider=deepseek]'
  const endpoint='http://127.0.0.1:'+peer.address().port+'/v1'
  await click('#addProvider')
  await $('#addProviderModal').waitFor()
  assert.equal(await $('#presetList button').count(),presets.length)
  assert.equal(await $('#presetFilters button').count(),3)
  await click('[data-filter=api]')
  await $('#presetSearch').fill('自定义 API')
  assert.equal(await $('#presetList button').count(),1)
  await click('[data-preset=custom]')
  await $('#profileLabel').fill('自定义接口')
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
  assert.equal(await $('#profileModel').inputValue(),'deepseek-flash')
  assert.equal(await $('#profileModel option').count(),3)
  await $('#profileLabel').fill('备用 DeepSeek')
  await $('#profileKey').fill('mock-backup')
  await click('#saveProvider')
  assert.equal(await $(deep+' .model option').count(),3)
  assert.deepEqual(await $(deep+' .model option').evaluateAll(options=>options.map(o=>o.value)),['deepseek-flash','deepseek-v4-pro',''])
  assert.equal(await $(deep+' .model option[value=""]').textContent(),'自定义模型 ID…')
  assert.equal(await $(deep+' .model').inputValue(),'deepseek-flash')
  assert.equal(await $(deep+' .latency').innerText(),'未测')
  let testStatus=200
  const mockTest=route=>route.fulfill({status:testStatus,json:testStatus===200?
    {ok:true,latencyMs:26904,model:'deepseek-flash'}:{error:'鉴权失败'}})
  await page.route('**/api/llm/test',mockTest)
  await click(deep+' [data-action=test]')
  await $(deep+' .latency.measured').filter({hasText:'良好'}).waitFor()
  assert.equal((await $(deep+' .latency.measured').innerText()).trim(),'良好')
  assert.doesNotMatch(await $(deep+' .latency.measured').innerText(),/\d+\s*ms/)
  assert.equal(await $(deep+' .latency:is(.warm,.slow)').count(),0)
  assert.equal(await $('#roleRoutingCard').count(),0)
  assert.doesNotMatch(await $('#providerSettings').innerText(),/主力|中转站/)
  const deepModels=$(deep+' .model')
  await deepModels.evaluate(select=>select.size=3)
  try{
    await $(deep).scrollIntoViewIfNeeded()
    await shot('v092-providers-clean')
  }finally{await deepModels.evaluate(select=>select.removeAttribute('size'))}
  testStatus=401
  await click(deep+' [data-action=test]')
  await $(deep+' .latency.slow').filter({hasText:'连接失败'}).waitFor()
  await $('#toast').filter({hasText:'鉴权失败'}).waitFor()
  await deepModels.selectOption('deepseek-v4-pro')
  assert.equal(await $(deep+' .latency').innerText(),'未测')
  await deepModels.selectOption('deepseek-flash')
  testStatus=200
  await click(deep+' [data-action=test]')
  await $(deep+' .latency.measured').filter({hasText:'良好'}).waitFor()
  await page.unroute('**/api/llm/test',mockTest)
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
  assert.doesNotMatch(await page.evaluate(()=>localStorage.getItem('providerProfiles')),/sk-integration|mock-backup|mock-copy/)
  await click(relay+' [data-action=test]')
  await $(relay+' .latency.measured').filter({hasText:'良好'}).waitFor()
  assert.doesNotMatch(await $(relay+' .latency.measured').innerText(),/\d+\s*ms/)
  assert.deepEqual(checks,[{model:'gpt-6.3-astra',authorized:true}])
  assert.doesNotMatch(await $('#providers').innerText(),/sk-integration|mock-backup/)
  assert.equal(await $('.provider-card').count(),seeded.length+2)
  for(const selector of ['#launchComposer .service','#copilotComposer .service']){
    assert.equal(await $(selector+' option').count(),seeded.length+3)
    assert.equal(await $(selector).inputValue(),relayId)
    assert.equal(await $(selector+' option:checked').textContent(),'自定义接口 · gpt-6.3-astra')
  }
  await click('[aria-controls=edaSettings]')
  await $('#edaTools').filter({hasText:'KiCad CLI'}).waitFor()
  assert.ok(await $('#providerSettings').isHidden())
  const builtin=['analog-opamp-adc','bus-can-rs485','contest-review-checklist','jlc-smt-dfm','motor-driver-hbridge','pcb-layout-review','power-tree-usbc','stm32-minsys']
  assert.deepEqual((await $('#skillsPanel article').evaluateAll(rows=>rows.map(row=>row.dataset.skill))).sort(),builtin)
  assert.equal(await $('#skillsPanel article').filter({hasText:'内置'}).count(),8)
  assert.doesNotMatch(await $('#skillsPanel').innerText(),/示例|演示|电赛|Mod[e]x|吉祥物|内缩/)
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
  await skillStatus.filter({hasText:'已启用 7 / 8 项'}).waitFor({state:'attached'})
  await toggle(stm,true)
  await skillStatus.filter({hasText:'已启用 8 / 8 项'}).waitFor({state:'attached'})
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
  assert.equal(await $('#skillsPanel article').count(),8)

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
  assert.equal(await $('#copilotComposer .service option:checked').textContent(),'自定义接口 · integration')
  const deepId=await $(deep).getAttribute('data-profile')
  assert.equal(await $('#roleRoutingCard').count(),0)
  await page.evaluate(()=>localStorage.clear())
  await page.reload()
  await $('#runtime .row').first().waitFor({state:'attached'})
  await click('#launchComposer .manage-providers')
  assert.equal(await $('.provider-card').count(),seeded.length+2)
  assert.equal(await $(relay).getAttribute('data-profile'),relayId)
  assert.equal(await $(deep).getAttribute('data-profile'),deepId)
  assert.equal(await $(relay+' .model').inputValue(),'integration')
  for(const width of [1600,1024,900,1440]){
    await page.setViewportSize({width,height:900});await frame();await overflow()
  }
  await $('[data-view=settings]').evaluate(el=>el.scrollTop=el.scrollHeight)
  assert.equal(await $('html').getAttribute('data-theme'),'dark')
  await shot('v06-routing-dark')
  await click('#themeToggle')
  assert.equal(await $('html').getAttribute('data-theme'),'light')
  await shot('v06-routing-light')
  await click('#themeToggle')
  // Restore the loopback peer and reopen the in-memory board lost on reload.
  await click('#rail [data-nav=launchpad]')
  if(!await $('#fixture').isVisible())await click('#homeMore > summary')
  await click('#fixture')
  await $('#metrics').filter({hasText:'150 器件'}).waitFor()
  await click('#aiBtn')
  await $('#copilotComposer .effort').selectOption('high')
  for(const title of ['电源网络分析','CAN 总线检查']){
    await $('#copilotInput').fill(title)
    const submitted=page.waitForRequest(r=>r.url().endsWith('/api/tasks')&&r.method()==='POST')
    if(title.startsWith('电源')){
      await $('#copilotInput').press('Shift+Enter')
      assert.equal(await $('#copilotInput').inputValue(),title+'\n')
      await $('#copilotInput').press('Enter')
    }else await click('#copilotComposer .run')
    const body=(await submitted).postDataJSON()
    assert.equal(body.profileId,relayId)
    assert.equal(body.provider,'custom')
    assert.deepEqual(body.roleRouting,{plannerProfileId:'',fastProfileId:'',fallbackProfileId:''})
    await $('#stream .step.active').filter({hasText:'分析工程请求'}).waitFor()
    if(title.startsWith('电源')){
      await click('#newTask')
      assert.equal(await $('#copilotComposer .effort').inputValue(),'auto')
      await $('#copilotComposer .effort').selectOption('high')
    }
  }
  await $('#badge').filter({hasText:'2'}).waitFor()
  await click('#rail [data-nav=launchpad]')
  await click('#homeQueue > summary')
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
  const localRequest=page.waitForRequest(r=>r.url().endsWith('/api/tasks')&&r.method()==='POST')
  await click('#copilotComposer .run')
  const localBody=(await localRequest).postDataJSON()
  for(const key of ['provider','profileId','roleRouting'])assert.ok(!Object.hasOwn(localBody,key))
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
  if(!await $('#launchComposer .policy').isVisible())await click('#launchComposer .advanced-toggle')
  await $('#launchComposer .policy').selectOption({label:'先规划后确认'})
  await $('#launchInput').fill('按要求核对电源')
  await click('#launchComposer .run')
  assert.ok(await $('#homeQueue').evaluate(el=>el.open))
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
    await click('#homeQueue > summary')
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
  catalogGate=Promise.withResolvers()
  await click('#rail [data-nav=launchpad]')
  assert.equal(await $('#launchComposer .mode').inputValue(),'auto')
  await $('#launchInput').fill('设计一块四层小车控制板，核对封装并暂停')
  // Supply only the plan offline. Keep the actual task route, SSE and pause UI.
  let launchPayload
  await page.route('**/api/assistant/plans',route=>{
    launchPayload=route.request().postDataJSON()
    return route.fulfill({body:JSON.stringify({plan:{version:1,digest:'test',state:'ready',requests:[launchPayload.prompt]}})+'\n'})
  },{times:1})
  await page.route('**/api/assistant/execute',route=>{
    assert.equal(route.request().postDataJSON().version,1)
    return route.continue({url:url+'/api/tasks',postData:JSON.stringify({mode:'design',target:'jlc',prompt:launchPayload.prompt,requireApproval:false,
      componentPlan:{parts:[{ref:'D1',part:'C6186',nets:['LED','GND'],role:'状态指示灯'}]}})})
  },{times:1})
  await click('#launchComposer .run')
  await click('.execute-plan')
  await $('#stream [data-pause]').waitFor()
  assert.equal(await $('#blank').count(),0)
  assert.ok(await $('#liveDesign .waiting').isVisible())
  assert.match(await $('#liveDesign .sequence').innerText(),/原理图.*PCB.*3D/s)
  assert.equal(launchPayload.boardId,undefined)
  assert.equal(launchPayload.scope,undefined)
  assert.equal(launchPayload.continueInWorkspace,false)
  assert.equal(launchPayload.mode,'design')
  assert.equal(launchPayload.layers,4)
  await page.route('**/api/assistant/chat',route=>route.fulfill({body:'{"text":"当前还没有布局","done":true}\n'}),{times:1})
  await $('#copilotInput').fill('为什么这样布线？')
  await $('#copilotInput').press('Enter')
  await $('.live-consult').filter({hasText:'仅咨询 · 未改板'}).waitFor({timeout:5000})
  assert.ok(await $('#stream [data-pause]').isVisible())
  await click('#stream [data-pause]')
  await $('#stream small').filter({hasText:'本步骤结束后暂停'}).waitFor()
  catalogGate.resolve()
  await $('#stream .paused [data-approve]').waitFor()
  assert.equal(await $('#stream [data-note]').count(),0)
  await overflow()
  await click('#stream .paused [data-cancel]')
  await $('#stream .cancelled').waitFor()
  await t.test('failed task retains the last frame and supports zoom and follow',async()=>{
    const task={id:'hold-frame',title:'器件校验',mode:'design',status:'failed',progress:28,steps:[],created:1,ended:2,error:'失败',
      layoutSeal:'a'.repeat(64),retryPrompt:'继续当前设计',revision:1,
      activity:{seq:2,retry:{remaining:0,summary:'PA8 搜索上限'}}}
    const rows=[1,2].map(seq=>({task:task.id,rev:1,seq,time:seq,label:'PA8',status:seq===1?'retry':'failed',
      summary:'PA8 搜索上限',remaining:2-seq}))
    await page.route('**/api/tasks/hold-frame/activity?after=0',route=>route.fulfill({json:rows}))
    await page.route('**/api/tasks',route=>route.fulfill({json:[task]}),{times:1})
    await page.route('**/api/tasks/hold-frame/frame',route=>route.fulfill({json:{type:'frame',caption:'U1 · 1/3',
      svg:'/api/drawing/hold-frame',focus:{width:1600,height:1900,x:900,y:450,w:280,h:220}}}),{times:1})
    await page.route('**/api/drawing/hold-frame',route=>route.fulfill({contentType:'image/svg+xml',body:'<svg xmlns="http://www.w3.org/2000/svg" width="1600" height="1900"><rect x="840" y="320" width="120" height="130" fill="navy"/></svg>'}))
    await page.reload()
    await click('#homeQueue > summary')
    await click('#dock [data-id=hold-frame] [data-jump]')
    await $('#liveDesign figcaption').filter({hasText:'未验证草稿'}).waitFor()
    await page.waitForFunction(()=>document.querySelector('#liveDesign img').naturalWidth>0)
    assert.ok(await $('#liveDesign img').isVisible())
    const follow=$('#liveDesign [data-follow]')
    assert.equal(await follow.getAttribute('aria-pressed'),'true')
    await page.waitForFunction(()=>parseInt(document.querySelector('#liveDesign [data-fit]').textContent)>170)
    await click('#liveDesign [data-plus]')
    assert.equal(await follow.getAttribute('aria-pressed'),'false')
    await click('#liveDesign [data-fit]')
    await page.waitForFunction(()=>document.querySelector('#liveDesign [data-fit]').textContent==='100%')
    const history=$('#stream [data-history=hold-frame]')
    assert.match(await history.innerText(),/还可重试 0 次/)
    await history.locator('[data-log-mode="1"]').click()
    await history.locator('[data-log-seq="2"]').waitFor()
    assert.match(await history.locator('[data-log-seq="2"]').innerText(),/PA8 搜索上限.*还可重试 0 次/)
    await history.locator('[data-log-mode="0"]').click()
    assert.equal(await $('#liveDesign [data-fit]').textContent(),'100%')
    assert.equal(await follow.getAttribute('aria-pressed'),'false')
    assert.match(await $('#stream .stage-timeline').innerText(),/原生 DRC · 无执行记录/)
    assert.match(await $('#stream .stage-timeline').innerText(),/3D 预览 · 未打开/)
    await follow.click()
    assert.equal(await follow.getAttribute('aria-pressed'),'true')
    await page.route('**/api/tasks/hold-frame/resume-layout',route=>{
      assert.equal(route.request().method(),'POST')
      assert.equal(route.request().postDataJSON().live,true)
      return route.fulfill({status:409,json:{error:'转板检查点 SHA-256 校验失败'}})
    },{times:1})
    const fallback={...task,layoutSeal:undefined}
    await page.route('**/api/tasks/hold-frame',route=>route.fulfill({json:fallback}),{times:1})
    await $('#stream [data-resume-layout]').click()
    await $('#stream [data-resume-layout]').waitFor({state:'detached'})
    assert.ok(await $('#stream [data-retry]').isVisible())
    await overflow()
  })
  await t.test('adaptive schematic follows occupied bounds and preserves manual zoom across frames',async()=>{
    const result=await page.evaluate(async()=>{
      const {createDrawing}=await import('/js/drawing.js')
      const previous=document.querySelector('#liveDesign'),panel=previous.cloneNode(true)
      previous.replaceWith(panel)
      try{
        const view=createDrawing(panel,{api:async()=>({})})
        const task={mode:'design',id:'camera',status:'running'}
        const frame=(bounds,x,y)=>({svg:'/api/drawing/hold-frame',focus:{width:1600,height:1900,x,y,w:260,h:240,bounds}})
        view.receive(task.id,frame({w:350,h:320},170,160))
        view.show(task,false)
        const read=async()=>{
          await new Promise(resolve=>setTimeout(resolve,500))
          return parseFloat(panel.querySelector('[data-fit]').textContent)
        }
        const first=await read()
        panel.querySelector('[data-plus]').click()
        const manual=await read()
        view.receive(task.id,frame({w:1500,h:1800},1310,1610))
        const next=await read()
        panel.querySelector('[data-follow]').click()
        return [first,manual,next,await read()]
      }finally{panel.replaceWith(previous)}
    })
    const [first,manual,next,follow]=result
    assert.ok(first>follow&&follow>100&&manual>first,result.join(','))
    assert.equal(manual,next)
  })
  const design=await submit({prompt:'指示灯模块',target:'kicad',componentPlan:{
    schematic:'(kicad_sch (lib_symbols (symbol "LED")) (symbol (lib_id "LED")(property "Reference" "D1")))',
    pcb:'(kicad_pcb (gr_rect (start 0 0)(end 20 14)(layer "Edge.Cuts")) (footprint "LED-0603" (at 10 7)(layer "F.Cu")(property "Reference" "D1")(pad "1" smd rect (at -0.8 0)(size 0.8 0.9)(layers "F.Cu"))(pad "2" smd rect (at 0.8 0)(size 0.8 0.9)(layers "F.Cu"))))'}})
  const offlineApproval=page.waitForRequest(r=>r.url().endsWith('/tasks/'+design.id+'/approve')&&r.method()==='POST')
  await plan.locator('[data-approve]').click()
  assert.equal(Object.hasOwn((await offlineApproval).postDataJSON(),'modelOverride'),false)
  await $('#schTab').waitFor()
  for(const width of [1600,1024,1440]){
    await page.setViewportSize({width,height:900});await frame();await overflow()
  }
  await click('#schTab')
  await $('#sheetPage [data-ref=D1]').waitFor()
  await $('#sheetPage img').evaluate(img=>img.decode())
  const actualSheetURL=await $('#sheetPage img').evaluate(img=>img.src)
  assert.equal(await $('#sheetPage [data-pin]').count(),2)
  await $('#sheetPage [data-pin]').first().click()
  await $('#pinInfo').filter({hasText:'NC'}).waitFor()
  await page.keyboard.press('Escape')
  assert.ok(await $('#pinInfo').isHidden())
  await click('#pcbTab')
  assert.ok(await $('#schematic').isHidden())
  await click('#view3dTab')
  await $('#viewer3dHost canvas').waitFor()
  assert.ok(await canvas.isHidden()&&await $('.minimap').isHidden())
  await t.test('长图默认放大阅读、缩略图跳转、鼠标缩放与适宽',async()=>{
    const sheet=actualSheetURL
    const respond=route=>route.fulfill({contentType:'image/svg+xml',body:'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1120 2600"><rect data-ref="U1" x="60" y="140" width="320" height="300"/><rect data-ref="R1" x="300" y="2100" width="110" height="50"/></svg>'})
    await page.route(sheet,respond)
    await click('#schTab')
    await $('#sheetPage [data-ref=U1]').waitFor()
    const box=()=>$('#sheetPage').boundingBox()
    const host=await $('#schematic').boundingBox(),before=await box()
    assert.ok(before.width>host.width*1.5)
    const map=await $('#sheetMap').boundingBox()
    await $('#sheetMap').click({position:{x:map.width/2,y:map.height*.8}})
    await page.waitForFunction(y=>document.querySelector('#sheetPage').getBoundingClientRect().y<y-1000,before.y)
    await click('#sheetTools [data-sheet=width]')
    await page.waitForFunction(()=>Math.abs(document.querySelector('#sheetPage').getBoundingClientRect().width-document.querySelector('#schematic').clientWidth+30)<.2)
    const w=await box()
    const x=Math.round(host.x+host.width*.4),y=Math.round(host.y+host.height*.55)
    await page.mouse.move(x,y);await page.mouse.wheel(0,-200)
    await page.waitForFunction(width=>document.querySelector('#sheetPage').getBoundingClientRect().width>width*1.35,w.width)
    const after=await box()
    assert.ok(Math.abs((x-w.x)*after.width/w.width-(x-after.x))<2)
    await page.keyboard.press('Control+0')
    await page.waitForFunction(()=>document.querySelector('#sheetPage').getBoundingClientRect().height<=document.querySelector('#schematic').clientHeight)
    await click('#pcbTab')
    await page.unroute(sheet,respond)
  })
  await click('#schTab')
  await click('#sheetPage [data-ref=D1]')
  assert.ok(await $('#stage3d').isHidden()&&await canvas.isVisible())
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
  const report={layers:4,diffPairs:[{pos:'USB_DP',neg:'USB_DM'}],geometry:{stitchVias:12,review:{
    nets:[{net:'USB_DP',lengthMm:11.53,minWidthMm:0.18,vias:0}],minGapMm:0.2,tidy:{removed:2,savedMm:0.4},
    bypass:[{pin:'U1.1',ref:'C1',net:'VDD',mm:4}],parts:4,modelLinks:3,knownHeights:2,warnings:['检查 U1.1'] }},
    repairHistory:[{attempt:0,passed:false},{attempt:1,passed:true}]}
  report.geometry.placement={selected:'local',reason:'按布局预检选择',candidates:[
    {strategy:'balanced',label:'功能分区',metrics:{width:42,height:36,largestEmptyRatio:.213,crossings:6}},
    {strategy:'local',label:'引脚就近',metrics:{width:38,height:32,largestEmptyRatio:.129,crossings:2}}]}
  await page.route('**/api/tasks',route=>route.fulfill({json:[{
    id:'layout-review',title:'USB-C 布局复核',status:'completed',progress:100,output:'',
    steps:[{node:'failover',label:'自动容灾切换 · spare',status:'done'}],
    created:1,ended:2,matchedSkills:[{id:'power-tree-usbc'}],result:{report,modelRoutingSummary:{role:'fast',model:'spare'}}
  }]}),{times:1})
  await page.reload()
  await click('#homeQueue > summary')
  await $('#dock .task-geometry').filter({hasText:'差分对 1 组 · 缝合过孔 12 颗 · DRC 自修复 1 次'}).waitFor()
  assert.match(await $('#dock .task-geometry').innerText(),/4 层内电栈/)
  assert.match(await $('#dock .task-routing').innerText(),/快速审图 · spare · 自动容灾切换/)
  assert.match(await $('#dock .task-skills').innerText(),/power-tree-usbc/)
  await overflow()

  await click('#dock [data-id=layout-review] [data-jump]')
  await click('#stream .layout-review summary')
  assert.match(await $('#stream .layout-review').innerText(),/U1.1 · VDD → C1 · 4 mm/)
  assert.match(await $('#stream .layout-review').innerText(),/引脚就近 · 采用 · 38 × 32 mm · 最大空白 12.9% · 预计交叉 2 处/)
  assert.match(await $('#stream .layout-review').innerText(),/USB_DP/)
  await overflow()
  await click('#rail [data-nav=launchpad]')
  // Real upload, canvas gestures and revision APIs, with no native EDA or model calls.
  const passive=(ref,value,x,y,part='')=>`(footprint "${ref[0]}_0603" (at ${x} ${y})(layer "F.Cu")
    (property "Reference" "${ref}")(property "Value" "${value}")(property "LCSC" "${part}")
    (pad "1" smd rect (at -0.85 0)(size 0.9 1)(layers "F.Cu")(net 1))
    (pad "2" smd rect (at 0.85 0)(size 0.9 1)(layers "F.Cu")(net 2)))`
  const pcb=`(kicad_pcb (net 1 "VDD")(net 2 "GND")
    (gr_rect (start 0 0)(end 32 20)(layer "Edge.Cuts"))
    ${passive('R1','1k',9,7,'C21190')}${passive('R2','10k',22,7,'C99999')}
    ${passive('C1','100nF',9,13)}${passive('C2','1uF',22,13,'C15849')}
    (segment (start 8.15 13)(end 8.15 16)(width 0.25)(layer "F.Cu")(net 1))
    (segment (start 8.15 16)(end 21.15 16)(width 0.25)(layer "F.Cu")(net 1))
    (segment (start 21.15 16)(end 21.15 7)(width 0.25)(layer "F.Cu")(net 1))
    (segment (start 22.85 7)(end 22.85 13)(width 0.25)(layer "F.Cu")(net 2))
    (segment (start 9.85 13)(end 9.85 11)(width 0.25)(layer "F.Cu")(net 2))
    (segment (start 9.85 11)(end 22.85 11)(width 0.25)(layer "B.Cu")(net 2))
    (via (at 9.85 11)(size 0.65)(drill 0.3)(net 2))
    (via (at 22.85 11)(size 0.65)(drill 0.3)(net 2)))`
  const response=suffix=>page.waitForResponse(r=>r.url().endsWith(suffix)&&r.request().method()==='POST')
  const upload=response('/boards/open')
  await $('#import').setInputFiles({name:'RC-Filter.kicad_pcb',mimeType:'application/octet-stream',buffer:Buffer.from(pcb)})
  const source=await (await upload).json()
  const r1=b=>b.components.find(c=>c.ref==='R1')
  const rev=async id=>{
    await $('#revSelect option[value="'+id+'"]').waitFor({state:'attached'})
    assert.equal(await $('#revSelect').inputValue(),id)
  }
  async function sizes(){
    for(const width of [1600,1024,1440]){
      await page.setViewportSize({width,height:900});await frame();await overflow()
    }
  }
  const amber=()=>canvas.evaluate(c=>{
    const px=c.getContext('2d').getImageData(0,0,c.width,c.height).data
    let count=0
    for(let i=0;i<px.length;i+=4)if(px[i]===245&&px[i+1]===158&&px[i+2]===11)count++
    return count
  })
  await rev('rev-000')
  await frame()
  assert.ok(await $('#rollbackBtn').isDisabled()&&await $('#diffBtn').isDisabled())
  await $('#spotlightInput').fill('R1')
  assert.equal(await canvas.getAttribute('data-spotlight'),'R1')
  assert.ok(await $('#rotateBtn').isEnabled())
  await $('#spotlightInput').press('Tab')
  await page.keyboard.press('d')
  await $('[data-tool=D].active').waitFor()
  const box=await canvas.boundingBox(),scale=parseFloat(await $('#scale').innerText())
  const x=box.x+box.width/2-7*scale,y=box.y+box.height/2-3*scale
  let moves=0
  page.on('request',r=>{if(r.url().endsWith('/boards/edit-component'))moves++})
  await page.mouse.move(x,y);await page.mouse.down()
  await page.keyboard.down('Alt')
  await page.mouse.move(x+1.1*scale,y+.4*scale)
  await $('#telemetry').filter({hasText:/ΔX 1\.10\s+ΔY 0\.40 mm/}).waitFor()
  await page.keyboard.up('Alt')
  await page.mouse.move(x+5.27*scale,y+1.28*scale)
  await $('#telemetry').filter({hasText:/ΔX 5\.25\s+ΔY 1\.25 mm/}).waitFor()
  assert.ok(await amber()>30)
  assert.equal(moves,0)
  const edit=response('/boards/edit-component')
  await page.mouse.up()
  const moved=await (await edit).json()
  assert.deepEqual([r1(moved.board).x,r1(moved.board).y],[14.25,8.25])
  await rev('rev-001')
  await $('#toast').filter({hasText:'已保存为 rev-001'}).waitFor()
  await frame()
  assert.equal(await amber(),0)
  assert.equal(parseFloat(await $('#scale').innerText()),scale)
  assert.equal(await canvas.getAttribute('data-spotlight'),'R1')
  await click('#diffBtn')
  await $('#diffBadge').filter({hasText:'移动 1'}).waitFor()
  await sizes()
  assert.ok(await amber()>30)
  assert.equal(await $('html').getAttribute('data-theme'),'dark')
  await shot('v04-diff-dark')
  await page.keyboard.press('Escape');await frame()
  assert.ok(await $('#diffBadge').isHidden()&&await $('[data-tool=V].active').isVisible())
  assert.equal(await amber(),0)
  await $('#revSelect').selectOption('rev-000')
  const rollback=response('/rollback'),reload=response('/boards/open')
  await click('#rollbackBtn')
  assert.equal((await (await rollback).json()).revisionId,'rev-002')
  assert.deepEqual(r1(await (await reload).json()),r1(source))
  await rev('rev-002')
  await $('#toast').filter({hasText:'已恢复至 rev-000'}).waitFor()
  assert.ok(await $('#rollbackBtn').isDisabled()&&await $('#diffBadge').isHidden())
  await page.keyboard.press('d')
  await page.mouse.move(x,y);await page.mouse.down()
  await page.mouse.move(x+2*scale,y)
  await $('#telemetry').waitFor()
  await page.keyboard.press('Escape');await page.mouse.up()
  await frame()
  assert.equal(moves,1)
  assert.equal(await amber(),0)
  await page.keyboard.press('d')
  await page.mouse.move(x,y);await page.mouse.down()
  await page.mouse.move(x+13*scale,y)
  const collision=response('/boards/edit-component')
  await page.mouse.up()
  assert.equal((await collision).status(),400)
  await $('#toast').filter({hasText:'碰撞'}).waitFor()
  await frame()
  assert.equal(await amber(),0)
  await rev('rev-002')
  await page.keyboard.press('Escape')
  await click('#deliveryBtn')
  await $('#dfmReport .dfm-summary').waitFor()
  assert.equal(await $('.dfm-checks li').count(),8)
  assert.match(await $('#dfmReport').innerText(),/基础库 2 · 扩展库 1 · 未分配 1/)
  assert.match(await $('.dfm-bom').innerText(),/C14663/)
  const dfm=response('/dfm')
  await click('#runDfm')
  assert.ok((await dfm).ok())
  await page.keyboard.press('d')
  assert.ok(await $('[data-tool=V].active').isVisible())
  assert.ok(await $('#includeNativeGerber').isChecked())
  await $('#includeNativeGerber').uncheck()
  assert.ok(!await $('#includeStep3D').isChecked())
  const exporting=response('/export')
  await click('#exportPack')
  const exported=await exporting,pack=await exported.json()
  assert.equal(exported.request().postDataJSON().includeStep3D,false)
  assert.equal(pack.nativeGerber,false)
  await $('#packDetail').filter({hasText:pack.packId}).waitFor()
  for(const name of ['BOM_JLCPCB.csv','CPL_JLCPCB.csv','Assembly_Top.svg','DFM_Report.json','DFM_Report.md','manifest.json']){
    assert.ok((await $('#packDetail').innerText()).includes(name))
    assert.ok(fs.statSync(path.join(pack.exportDir,name)).size>0)
  }
  assert.match(await $('#packDetail').innerText(),/已跳过原生 Gerber 导出/)
  assert.ok((await $('#packDetail').innerText()).includes(pack.manifestSha256.slice(0,12)))
  await sizes()
  await click('#deliveryModal [data-theme-button]')
  assert.equal(await $('html').getAttribute('data-theme'),'light')
  await sizes()
  await shot('v04-delivery-light')
  await click('#closeDelivery')
  await click('#deliveryBtn')
  await $('#packHistory button').filter({hasText:pack.packId}).click()
  await click('#openPack')
  await $('#packStatus').filter({hasText:pack.exportDir}).waitFor()
  await click('#closeDelivery')
  await $('#spotlightInput').fill('R1')
  const rotate=response('/boards/edit-component')
  await click('#rotateBtn')
  const rotated=await (await rotate).json()
  assert.equal(r1(rotated.board).angle,-90)
  await rev('rev-003')
  assert.equal(moves,3)
  await page.keyboard.down('Space')
  await page.mouse.move(x,y);await page.mouse.down()
  await page.mouse.move(x+50,y+20);await page.mouse.up()
  await page.keyboard.up('Space')
  await frame()
  assert.equal(moves,3)
  await page.keyboard.press('f')
  await page.keyboard.press('Shift+s');await frame()
  assert.ok(await $('[data-tool=S].active').isVisible())
  await page.keyboard.press('Shift+s')
  await click('#aiBtn')
  await $('#copilotComposer .service').selectOption({value:''})
  await $('#copilotInput').fill('核对旋转后的器件')
  const submission=response('/api/tasks')
  await click('#copilotComposer .run')
  const submitted=await submission,job=await submitted.json()
  assert.equal(submitted.request().postDataJSON().continueInWorkspace,true)
  assert.equal(job.projectId,source.projectId)
  assert.equal(job.boardId,rotated.board.id)
  await $('#stream .completed').waitFor()
  await click('#aiBtn')
  const tap=response('/boards/edit-component')
  await page.keyboard.press('Space')
  assert.equal((await (await tap).json()).revisionId,'rev-005')
  await rev('rev-005')
  await page.keyboard.press('r')
  await rev('rev-006')
  assert.equal(moves,5)
  await click('#rail [data-nav=launchpad]')
  await $('#recent .recent').filter({hasText:'RC-Filter.kicad_pcb'}).click()
  await rev('rev-006')
  await $('#boardTitle').filter({hasText:'RC-Filter.kicad_pcb'}).waitFor()
  await click('#diffBtn')
  await $('#diffBadge').filter({hasText:'移动 1'}).waitFor()
  await sizes()
  await t.test('v07 narrow and wide editing viewport',async()=>{
    for(const width of [1180,1920,1440]){
      await page.setViewportSize({width,height:900});await frame();await overflow()
    }
  })
  await t.test('v07 keyboard wire command',async()=>{
    await page.keyboard.press('w')
    assert.equal(await $('[data-tool=W]').evaluate(b=>b.classList.contains('active')),true)
  })
  await t.test('v07 Escape cancels transient route',async()=>{
    await page.keyboard.press('Escape')
    await $('[data-tool=V].active').waitFor()
    await rev('rev-006')
  })
  await t.test('v07 drag command',async()=>{
    await page.keyboard.press('g')
    assert.equal(await $('[data-tool=G]').evaluate(b=>b.classList.contains('active')),true)
    await page.keyboard.press('Escape')
  })
  await t.test('v07 undo keeps an auditable revision',async()=>{
    await page.keyboard.press('Control+z')
    await rev('rev-007')
  })
  await t.test('v07 redo restores the original snapshot',async()=>{
    await page.keyboard.press('Control+y')
    await rev('rev-008')
    const rows=await page.evaluate(async()=>await (await fetch('/api/projects/'+document.querySelector('#revSelect').dataset.project+'/revisions')).json())
    assert.equal(rows.at(-1).sha256,rows.find(r=>r.id==='rev-006').sha256)
  })
  await t.test('v07 storage and zero horizontal overflow',async()=>{
    assert.doesNotMatch(await page.evaluate(()=>JSON.stringify(localStorage)),/sk-integration|mock-backup/)
    await overflow()
  })
  assert.deepEqual(pageErrors,[])
  assert.equal(pageErrors.length,0)
  console.log(JSON.stringify({overflowPx:0,widths:[1600,1440,1024],canvas:stats.slice(0,2),parallel:2,pageErrors}))
})

// Editable local board with real pad coordinates and distinct package heights.
function controllerBoard(){
  const pad=(x,y,w,h,i,drill=0)=>`(pad "${i}" ${drill?'thru_hole circle':'smd rect'} (at ${x} ${y})(size ${w} ${h})
    ${drill?'(drill '+drill+')':''}(layers "${drill?'*':'F'}.Cu")(net 1))`
  const footprint=(ref,name,x,y,pads)=>`(footprint "${name}" (at ${x} ${y})(layer "F.Cu")
    (property "Reference" "${ref}" (at 0 -1.5)(layer "F.SilkS")(effects (font (size 1 1)))) ${pads.join(' ')})`
  const pair=(x,w,h)=>[pad(-x,0,w,h,1),pad(x,0,w,h,2)]
  const pins=[],parts=[],paths=[]
  function route(x,y,u,v,width=.28){
    paths.push(`(segment (start ${x} ${y})(end ${u} ${v})(width ${width})(layer "F.Cu")(net 1))`)
  }
  for(let i=0;i<12;i++){
    const a=(i-5.5)*.78
    for(const side of [-1,1]){
      pins.push(pad(a,side*5.8,.42,1.6,pins.length+1),pad(side*5.8,a,1.6,.42,pins.length+2))
      const x=28+a,y=18+side*5.8,dx=1.76*(i-5.5)
      route(x,y,x,y+side)
      route(x,y+side,x+dx,y+side*(1+Math.abs(dx)*.55))
      route(x+dx,y+side*(1+Math.abs(dx)*.55),x+dx,18+side*14)
    }
  }
  parts.push(footprint('U1','LQFP-48',28,18,pins))
  for(const [i,y] of [4,32].entries()){
    parts.push(footprint('J'+(i+1),'HEADER-1x12',28,y,Array.from({length:12},(_,i)=>pad((i-5.5)*2.54,0,1.7,1.7,i+1,.9))))
  }
  parts.push(footprint('J3','USB-C',7,31,pair(3,1.8,7)),footprint('U2','SOT223',8,11,pair(2,2,6)),
    footprint('Y1','CRYSTAL',40,18,pair(2,1.4,3)),footprint('C9','ECAP',49,8,pair(2,2.5,6.5)),
    footprint('D1','LED',48,28,pair(1,1,1.5)),footprint('L1','IND',49,19,pair(2.2,2,6)))
  for(let i=0;i<6;i++){
    const y=12.5+i*2.2
    parts.push(footprint('R'+(i+1),'R_0603',16,y,pair(.9,1,1.2)))
    route(16.9,y,19,y)
    route(19,y,22.2,18+(i-2.5)*.78)
    route(33.8,18+(i-2.5)*.78,37,y)
    route(37,y,45,y)
    parts.push(footprint('C'+(i+1),'C_0805',40,i<3?9+i*2.2:16+i*2.2,pair(1.2,1.1,1.35)))
  }
  for(const x of [3,53])for(const y of [3,33])parts.push(`(via (at ${x} ${y})(size 3.7)(drill 2.5)(net 1))`)
  route(7,31,7,11,.6)
  route(7,11,15,11,.6)
  return Buffer.from(`(kicad_pcb (net 1 "GND") (gr_rect (start 0 0)(end 56 36)(layer "Edge.Cuts"))
    ${parts.join('\n')} ${paths.join('\n')})`)
}

function tightStl(){
  const vertices=[[-32,-22],[32,-22],[32,22],[-32,22]]
  const pts=[0,10].flatMap(z=>vertices.map(([x,y])=>[x,y,z].join(' ')))
  const faces=[[0,3,2,1],[4,5,6,7],[0,1,5,4],[1,2,6,5],[2,3,7,6],[3,0,4,7]]
  return Buffer.from('solid tight\n'+faces.flatMap(([a,b,c,d])=>[[a,b,c],[a,c,d]]).map(tri=>
    'facet normal 0 0 0\nouter loop\n'+tri.map(i=>'vertex '+pts[i]).join('\n')+'\nendloop\nendfacet\n').join('')+'endsolid tight\n')
}

test('v0.5.0 Chromium · 工程模板、硬件 MCP、三维装配与 Canvas 回退',{timeout:90000},async t=>{
  const dir=path.resolve('tmp/ui-screenshots')
  fs.mkdirSync(dir,{recursive:true})
  const temp=fs.mkdtempSync(path.resolve('tmp/ui-v05-'))
  process.env.TMP=process.env.TEMP=process.env.TMPDIR=temp
  const {server,url}=await startServer({dataDir:temp,projectsRoot:path.join(temp,'projects'),headless:true})
  t.after(()=>{server.closeAllConnections();server.close()})
  const browser=await chromium.launch({channel:'chrome',headless:true,env:{...process.env,LOCALAPPDATA:temp,APPDATA:temp},
    args:['--disable-crash-reporter','--no-first-run']})
  t.after(()=>browser.close())
  const pageErrors=[]
  const page=await browser.newPage({viewport:{width:1440,height:900},deviceScaleFactor:1})
  page.on('pageerror',e=>{pageErrors.push(e.message);console.error(e)})
  page.setDefaultTimeout(10000)
  const $=s=>page.locator(s),click=s=>$(s).click()
  const response=path=>page.waitForResponse(r=>r.url().endsWith(path)&&r.request().method()==='POST')
  const frame=()=>page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve()))))
  async function sizes(){
    for(const width of [1600,1024,1440]){
      await page.setViewportSize({width,height:900})
      await frame()
      const overflowPx=await page.evaluate(()=>Math.max(...[...document.querySelectorAll(
        'html,body,main,section:not([hidden]),.hud,#viewTabs,.bar-3d,#stage3d,.scene-area,#viewer3dHost,#shellOffsets,#enclosureReport,#copilotDrawer,.starters,#mcpPanel,.preset-row,.extension-meta'
      )].map(el=>el.scrollWidth-el.clientWidth)))
      assert.equal(overflowPx,0,'宽度 '+width)
    }
  }
  await page.goto(url)
  await $('#runtime .row').first().waitFor({state:'attached'})
  assert.equal(await $('.starters button').count(),0)
  assert.equal(await $('#launchInput').inputValue(),'')
  assert.equal(await $('#launchComposer .mode').inputValue(),'auto')
  assert.ok(await $('#launchComposer .advanced').isHidden())
  assert.doesNotMatch(await $('body').innerText(),/示例|演示|电赛|Mod[e]x|吉祥物|内缩/)
  await sizes()
  await click('#themeToggle');await sizes();await click('#themeToggle')
  await click('#rail [data-nav=settings]')
  await click('[aria-controls=edaSettings]')
  const preset='[data-mcp-preset="circuilab-ee-calc"]',calc='[data-server="circuilab-ee-calc"]'
  const install=response('/mcp/presets/circuilab-ee-calc/install'),discovery=response('/mcp/servers/circuilab-ee-calc/test')
  await $(preset).getByRole('button',{name:'一键启用'}).click()
  assert.ok((await install).ok())
  const live=await (await discovery).json()
  assert.equal(live.tools.length,6)
  await $(preset).filter({hasText:'已安装'}).waitFor()
  await $(calc+' .latency.measured').filter({hasText:/\d+ ms/}).waitFor()
  const tools=await $(calc+' .tool-preview').innerText()
  assert.match(tools,/ipc2221_trace_width/)
  assert.match(tools,/ldo_thermal_check/)
  for(const tool of live.tools)assert.ok(tools.includes(tool.name))
  await sizes()
  await click('#rail [data-nav=launchpad]')
  const file={name:'Controller.kicad_pcb',mimeType:'application/octet-stream',buffer:controllerBoard()}
  const opening=response('/boards/open')
  await $('#import').setInputFiles(file)
  const board=await (await opening).json()
  await $('#boardTitle').filter({hasText:file.name}).waitFor()
  assert.ok(await $('#schTab').isHidden())
  await click('#deliveryBtn')
  await $('#includeNativeGerber').uncheck()
  await $('#includeStep3D').check()
  const exporting=response('/export')
  await click('#exportPack')
  const exported=await exporting
  assert.deepEqual(exported.request().postDataJSON(),{includeStep3D:true,includeNativeGerber:false})
  const offline=await exported.json()
  assert.equal(offline.step3D,false)
  await $('#packDetail').filter({hasText:'当前板图不是嘉立创 PCB'}).waitFor()
  await click('#closeDelivery')
  // Check the successful native manifest UI without starting a live EDA session.
  await page.route('**/api/projects/*/exports',route=>route.fulfill({json:[{...offline,step3D:true,
    files:[...offline.files,{name:'Board_3D.step',sha256:'a'.repeat(64)}]}]}),{times:1})
  await click('#deliveryBtn')
  await $('#packDetail .pack-files').filter({hasText:'Board_3D.step'}).waitFor()
  await click('#closeDelivery')
  const loading=response('/boards/scene3d')
  await click('#view3dTab')
  const sceneResponse=await loading
  assert.deepEqual(sceneResponse.request().postDataJSON(),{projectId:board.projectId,boardId:board.id})
  const scene=await sceneResponse.json()
  assert.deepEqual(scene.silkscreen.find(mark=>mark.text==='U1'),{
    x:28,y:16.5,text:'U1',layer:'TOP',angle:0,width:1,height:1,mirror:false,align:'center',vertical:'middle'
  })
  const canvas=$('#viewer3dHost canvas')
  await canvas.waitFor();await frame()
  const renderer=await canvas.getAttribute('data-renderer')
  assert.ok(await $('#stage3d').isVisible()&&await $('#pcbCanvas').isHidden()&&await $('.minimap').isHidden())
  await $('#solderMaskSelect').selectOption('black')
  await click('[data-camera=top]');await frame()
  await canvas.click()
  assert.equal(await $('#spotlightInput').inputValue(),'U1')
  await $('#spotlightInput').fill('')
  await click('[data-camera=bottom]');await click('[data-camera=side]')
  await $('#clipZEnabled').check()
  await $('#clipZRange').press('Home')
  assert.equal(await $('#clipZValue').innerText(),'-3.0 mm')
  await $('#clipZRange').press('End')
  assert.equal(await $('#clipZValue').innerText(),'12.0 mm')
  await $('#clipZEnabled').uncheck()
  await canvas.hover()
  await page.mouse.down()
  await page.mouse.move(680,460,{steps:4})
  await page.mouse.up()
  assert.equal(await $('.camera-presets .active').count(),0)
  await page.mouse.down({button:'right'})
  await page.mouse.move(740,490,{steps:4})
  await page.mouse.up({button:'right'})
  await page.mouse.wheel(0,-160)
  await frame()
  await click('[data-camera=iso]')
  await sizes()
  assert.equal(await $('html').getAttribute('data-theme'),'dark')
  await page.screenshot({path:path.join(dir,'v05-3d-dark-1440.png')})
  const fit=response('/enclosure-fit')
  await $('#enclosureImport').setInputFiles({name:'tight.stl',mimeType:'model/stl',buffer:tightStl()})
  const data=await (await fit).json()
  assert.equal(data.fit.passed,false)
  assert.ok(data.fit.collisions.some(c=>c.ref==='J1'&&c.excessMm>0))
  const report=$('#enclosureReport')
  await report.filter({hasText:'存在干涉'}).waitFor()
  assert.match(await report.innerText(),/器件高度为估算值/)
  assert.match(await report.innerText(),/J1[\s\S]*\+[\d.]+ mm/)
  await sizes()
  await click('#themeToggle')
  await sizes()
  assert.equal(await $('html').getAttribute('data-theme'),'light')
  await page.screenshot({path:path.join(dir,'v05-enclosure-light-1440.png')})
  await report.getByRole('button',{name:'将装壳冲突发给 AI 副驾'}).click()
  assert.ok(await $('#copilotDrawer').isVisible()&&await $('#copilotInput').evaluate(el=>el===document.activeElement))
  assert.equal(await $('#copilotInput').inputValue(),data.fit.aiPromptDraft)
  await sizes()
  await click('#aiBtn')
  await $('#offsetZ').fill('1.5')
  const recheck=response('/enclosure-fit')
  await click('#recheckShell')
  const checked=await recheck
  assert.deepEqual(checked.request().postDataJSON(),{name:'tight.stl',reuseSaved:true,offsetX:0,offsetY:0,offsetZ:1.5})
  assert.equal((await checked.json()).fit.cavity.boardTopZ,4.6)
  const step=Buffer.from("ISO-10303-21;\n#1=CARTESIAN_POINT('',(10.,20.,30.));#2=CARTESIAN_POINT('',(74.,64.,50.));\nEND-ISO-10303-21;")
  await $('#enclosureImport').setInputFiles({name:'clear.step',mimeType:'model/step',buffer:step})
  await report.filter({hasText:'PASS'}).waitFor()
  assert.equal(await $('#offsetZ').inputValue(),'0')
  await click('#pcbTab')
  assert.ok(await $('#stage3d').isHidden()&&await $('#pcbCanvas').isVisible())
  await $('#spotlightInput').fill('R1')
  const edit=response('/edit-component')
  await click('#rotateBtn')
  const changed=await (await edit).json()
  assert.equal(changed.revisionId,'rev-001')
  await $('#revSelect option[value="rev-001"]').waitFor({state:'attached'})
  fs.writeFileSync(path.join(board.workspaceDir,'agent','bom.json'),JSON.stringify([{ref:'R1',heightMm:0.6}]))
  await click('#view3dTab')
  await report.filter({hasText:'PASS'}).waitFor()
  assert.match(await report.innerText(),/已匹配云端高度 1 个，其余按封装估算/)
  await $('#revSelect').selectOption('rev-000')
  const refresh=response('/boards/scene3d')
  await click('#rollbackBtn')
  const restored=await (await refresh).json()
  assert.equal(restored.components.find(c=>c.ref==='R1').angle,0)
  await report.filter({hasText:'PASS'}).waitFor()
  assert.ok(await $('#stage3d').isVisible())
  await click('#rail [data-nav=launchpad]')
  const fixture=response('/boards/scene3d')
  if(!await $('#fixture').isVisible())await click('#homeMore > summary')
  await click('#fixture')
  assert.equal((await (await fixture).json()).components.length,150)
  await $('#sceneStatus').filter({hasText:'4 层内电栈'}).waitFor()
  await canvas.waitFor();await frame()
  assert.ok(await report.isHidden()&&await $('#importShell').isDisabled())

  // Simulate a host where Chromium cannot create WebGL contexts.
  await page.addInitScript(()=>{
    const get=HTMLCanvasElement.prototype.getContext
    HTMLCanvasElement.prototype.getContext=function(type,...args){
      return type.includes('webgl')?null:get.call(this,type,...args)
    }
  })
  await page.reload()
  await $('#recent .recent').filter({hasText:file.name}).click()
  await click('#view3dTab')
  await $('#viewer3dHost canvas[data-renderer=canvas2d]').waitFor()
  await frame()
  const pixels=()=>canvas.evaluate(c=>{
    const rgba=c.getContext('2d').getImageData(0,0,c.width,c.height).data
    let opaque=0,red=0
    for(let i=0;i<rgba.length;i+=4){
      if(rgba[i+3]===255)opaque++
      if(rgba[i]>120&&rgba[i]>rgba[i+1]*2)red++
    }
    return {opaque,red}
  })
  const before=await pixels()
  assert.ok(before.opaque>20000)
  await $('#enclosureImport').setInputFiles({name:'tight.stl',mimeType:'model/stl',buffer:tightStl()})
  await report.filter({hasText:'J1'}).waitFor()
  await frame()
  const after=await pixels()
  await page.screenshot({path:path.join(dir,'v05-canvas-fallback-1440.png')})
  assert.ok(after.red>before.red+200,JSON.stringify({before,after}))
  // Verify P0/P1 3-column engineering task card states and conditional Resume visibility.
  await page.route('**/api/tasks',route=>route.fulfill({json:[
    {id:'pa8-fail-card',title:'PA8 回归检查',status:'failed',mode:'design',progress:100,completedSteps:33,totalSteps:33,
      steps:[],output:'',created:10,ended:20,failureCode:'SEARCH_BUDGET_EXCEEDED',routingSeal:'a'.repeat(64),
      nearbyObstacles:[{kind:'pad',id:'U1.28',net:'GND',distMm:0.5}]},
    {id:'c4-ok-card',title:'C4 局部改板候选',status:'completed',mode:'edit',progress:100,completedSteps:6,totalSteps:6,
      steps:[],output:'',created:30,ended:40,
      result:{summary:'C4 电源铜路 48.6 → 3.27 mm',verification:{native:{status:'passed',drcCount:0,ratlineCount:0,edaVersion:'4.1.126'},
        manufacturing:{status:'not_run'},hardware:{status:'not_run'}}}}
  ]}),{times:1})
  await page.reload()
  await click('#rail [data-nav=tasks]')
  const pa8Card=$('#taskList article[data-id="pa8-fail-card"]')
  await pa8Card.locator('.task-section-status').waitFor()
  await pa8Card.locator('.task-section-stages').waitFor()
  await pa8Card.locator('.task-section-acceptance').waitFor()
  assert.match(await pa8Card.innerText(),/33 \/ 33 步/)
  assert.match(await pa8Card.innerText(),/搜索超预算/)
  assert.match(await pa8Card.innerText(),/附近障碍观测（非已证实根因/)
  assert.equal(await pa8Card.locator('[data-resume-routing]').count(),1)
  const c4Card=$('#taskList article[data-id="c4-ok-card"]')
  assert.match(await c4Card.innerText(),/原生检查：通过/)
  assert.match(await c4Card.innerText(),/制造检查：未运行/)
  assert.match(await c4Card.innerText(),/实物验证：未运行/)
  assert.equal(await c4Card.locator('[data-resume-routing],[data-resume-layout]').count(),0)
  await sizes()
  await page.screenshot({path:path.join(dir,'p1-taskcard-3col-1440.png')})
  assert.equal(pageErrors.length,0)
  console.log(JSON.stringify({renderer,fallback:'canvas2d',tools:live.tools.length,latencyMs:live.latencyMs,
    collisions:data.fit.summary.collisionCount,overflowPx:0,widths:[1600,1440,1024],pageErrors}))
})

test('v0.9.1 Chromium · V1.0 五阶段流程、核验树、上下文栏与工作台模型切换',{timeout:60000},async t=>{
  const dir=path.resolve('tmp/ui-screenshots')
  fs.mkdirSync(dir,{recursive:true})
  const temp=fs.mkdtempSync(path.resolve('tmp/ui-v09-'))
  const {server,url}=await startServer({dataDir:temp,projectsRoot:path.join(temp,'projects'),headless:true})
  t.after(()=>{server.closeAllConnections();server.close()})
  const browser=await chromium.launch({channel:'chrome',headless:true,env:{...process.env,LOCALAPPDATA:temp,APPDATA:temp,TMP:temp,TEMP:temp},
    args:['--disable-crash-reporter','--no-first-run']})
  t.after(()=>browser.close())
  const pageErrors=[]
  const page=await browser.newPage({viewport:{width:1440,height:900},deviceScaleFactor:1})
  page.on('pageerror',e=>pageErrors.push(e.message))
  const $=s=>page.locator(s)
  const frame=()=>page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(()=>r()))))
  async function checkZeroOverflow(label){
    for(const width of [1600,1024,1440]){
      await page.setViewportSize({width,height:900});await frame()
      const overflowPx=await page.evaluate(()=>Math.max(...[...document.querySelectorAll(
        'html,body,main,section:not([hidden]),.hud,#pipelineStepper,#reviewRail:not([hidden]),#copilotDrawer:not([hidden]),'+
        '.v1-stage-overlay:not([hidden]),#workbenchModelBar,.v1-form,.v1-form-pair'
      )].map(el=>el.scrollWidth-el.clientWidth)))
      assert.equal(overflowPx,0,label+' width '+width)
    }
  }
  const pcbText=`(kicad_pcb (layers (0 "F.Cu" signal) (31 "B.Cu" signal))
    (net 1 "3V3") (net 2 "GND") (net 3 "USB_DP")
    (gr_rect (start 0 0) (end 48 30) (layer "Edge.Cuts"))
    (footprint "LQFP-48" (layer "F.Cu") (at 24 15) (property "Reference" "U1") (property "Value" "STM32F103C8T6")
      (pad "1" smd rect (at -4 0) (size .5 1.2) (layers "F.Cu") (net 1))
      (pad "2" smd rect (at 4 0) (size .5 1.2) (layers "F.Cu") (net 3)))
    (footprint "C_0603" (layer "F.Cu") (at 14 15) (property "Reference" "C1") (property "Value" "100nF")
      (pad "1" smd rect (at -.8 0) (size .8 .9) (layers "F.Cu") (net 1))
      (pad "2" smd rect (at .8 0) (size .8 .9) (layers "F.Cu") (net 2)))
    (footprint "Crystal" (layer "F.Cu") (at 34 11) (property "Reference" "Y1") (property "Value" "8MHz")
      (pad "1" smd rect (at -1 0) (size .9 .9) (layers "F.Cu") (net 2)))
    (footprint "HEADER-1x4" (layer "F.Cu") (at 8 15) (property "Reference" "J1") (property "Value" "SWD")
      (pad "1" thru_hole circle (at 0 -2) (size 1.6 1.6) (drill .9) (layers "*.Cu") (net 3)))
    (segment (start 20 15) (end 13.2 15) (width .3) (layer "F.Cu") (net 1))
    (segment (start 28 15) (end 34 15) (width .25) (layer "B.Cu") (net 3)))`

  const provider={id:'v1-deepseek',label:'DeepSeek 工作台',provider:'deepseek',group:'api',
    model:'deepseek-flash',baseUrl:'https://api.deepseek.com',apiKey:'workbench-test-key'}
  const seeded=await fetch(url+'/api/providers/store',{method:'PUT',headers:{'Content-Type':'application/json'},
    body:JSON.stringify({profiles:[provider]})})
  assert.ok(seeded.ok)
  await page.goto(url)
  const opened=page.waitForResponse(r=>r.url().endsWith('/boards/open')&&r.request().method()==='POST')
  await $('#import').setInputFiles({name:'STM32-V10.kicad_pcb',mimeType:'application/octet-stream',buffer:Buffer.from(pcbText)})
  const board=await (await opened).json()

  // Seed one real task summary for check-tree findings & monitor swimlane.
  await page.route('**/api/tasks',route=>route.fulfill({json:[{
    id:'v1-review-job',projectId:board.projectId,revision:0,title:'STM32 布局检查',mode:'design',
    status:'completed',progress:100,completedSteps:7,totalSteps:7,steps:[],output:'',created:100,ended:200,
    result:{summary:'布局检查完成',report:{layers:2,geometry:{review:{
      nets:[{net:'3V3',lengthMm:6.8,minWidthMm:0.3,vias:0}],minGapMm:0.25,tidy:{removed:1,savedMm:0.2},
      bypass:[{pin:'U1.1',ref:'C1',net:'3V3',mm:4.2}],parts:4,modelLinks:2,knownHeights:2,
      warnings:['请复核 U1 去耦电容与晶振走线']
    }}}}
  }]}))
  await page.reload()
  await $('#recent .recent').filter({hasText:'STM32-V10.kicad_pcb'}).click()
  await $('#reviewRail').waitFor()
  assert.equal(await $('#pipelineStepper .v1-step').count(),5)
  assert.doesNotMatch(await $('body').innerText(),/示例|演示|电赛|Mod[e]x|吉祥物|内缩/)

  // Stage 4: 3-column review rail, checks tree click-to-focus, context chip bar, shortcuts.
  assert.match(await $('#v1ChecksTree').innerText(),/阻抗匹配[\s\S]*未接入/)
  assert.match(await $('#v1ChecksTree').innerText(),/载流与温升[\s\S]*未接入/)
  assert.match(await $('#v1ChecksTree').innerText(),/当前修订尚未运行原生检查/)
  await $('#v1ChecksTree .v1-check-hit').filter({hasText:'U1'}).first().click()
  assert.equal(await $('#pcbCanvas').getAttribute('data-spotlight'),'U1')
  await $('#aiBtn').click()
  assert.match(await $('#contextChipBar').innerText(),/位号: U1/)
  assert.equal(await $('#contextChipBar [data-v1-ctx-act="local"]').isEnabled(),true)
  assert.equal(await $('#contextChipBar button').filter({hasText:'待 V1.5'}).count(),2)
  assert.equal(await $('#contextChipBar button').filter({hasText:'锁定'}).isDisabled(),true)
  await checkZeroOverflow('stage4')
  await page.screenshot({path:path.join(dir,'v09-review-3col-1440.png'),animations:'disabled'})

  // EDA shortcuts: 2 (layer focus), Home (fit), Ctrl+H (highlight net), Alt+3 (toggle 3D/2D).
  await page.keyboard.press('Tab')
  await page.keyboard.press('2')
  await $('#activeLayer').filter({hasText:'BOTTOM'}).waitFor()
  await page.keyboard.press('Home')
  await page.keyboard.press('Control+h')
  assert.equal(await $('#pcbCanvas').getAttribute('data-spotlight'),'3V3')
  await page.keyboard.press('Alt+3')
  await $('#stage3d').waitFor({state:'visible'})
  await page.keyboard.press('Alt+3')
  await $('#pcbCanvas').waitFor({state:'visible'})

  // Stage 1: Import & Outline
  await $('#pipelineStepper [data-stage=import]').click()
  await $('#v1StageImport').waitFor({state:'visible'})
  assert.match(await $('#v1StageImport').innerText(),/未接入：Allegro \.brd[\s\S]*未接入：ODB\+\+/)
  await checkZeroOverflow('stage1')

  // Stage 2: Constraints
  await $('#pipelineStepper [data-stage=constraints]').click()
  await $('#v1StageConstraints').waitFor({state:'visible'})
  for(const label of ['电源与地网络','主控与有源芯片','晶振与时钟器件','接插件与外部接口','未做阻抗求解','待 V1.5']){
    assert.ok((await $('#v1StageConstraints').innerText()).includes(label),label)
  }
  assert.ok(await $('#v1Provider').isVisible()&&await $('#v1Model').isHidden())
  assert.equal(await $('#v1Provider option:checked').textContent(),'本地几何检查')
  await $('#v1Provider').selectOption(provider.id)
  await $('#v1Model').waitFor({state:'visible'})
  await $('#v1Model').selectOption('deepseek-v4-pro')
  assert.equal(await $('#wbModelSelect').inputValue(),'deepseek-v4-pro')
  await $('#v1Prompt').fill('设计 2 层 STM32F103C8T6 最小系统')
  await $('#wbModelSelect').evaluate(select=>{
    select.value='deepseek-flash'
    select.dispatchEvent(new Event('change',{bubbles:true}))
  })
  assert.equal(await $('#v1Model').inputValue(),'deepseek-flash')
  assert.equal(await $('#v1Prompt').evaluate(el=>el===document.activeElement),true)
  assert.equal(await $('#v1Prompt').inputValue(),'设计 2 层 STM32F103C8T6 最小系统')
  await checkZeroOverflow('stage2')
  await page.screenshot({path:path.join(dir,'v09-constraints-1440.png'),animations:'disabled'})

  // Stage 3: Monitor
  await $('#pipelineStepper [data-stage=monitor]').click()
  await $('#v1StageMonitor').waitFor({state:'visible'})
  assert.match(await $('#v1StageMonitor').innerText(),/STM32 布局检查/)
  assert.match(await $('#v1StageMonitor').innerText(),/后台推送通知 · 未接入/)
  assert.match(await $('#v1StageMonitor').innerText(),/实时收敛监控曲线[\s\S]*待 V1.5/)
  await checkZeroOverflow('stage3')

  // Stage 5: Signoff & Delivery
  await $('#pipelineStepper [data-stage=signoff]').click()
  await $('#v1StageSignoff').waitFor({state:'visible'})
  assert.match(await $('#v1StageSignoff').innerText(),/原生检查[\s\S]*制造检查[\s\S]*实物验证/)
  assert.match(await $('#v1StageSignoff').innerText(),/Allegro \(\.brd\) \/ ODB\+\+[\s\S]*未接入/)
  const dfmResp=page.waitForResponse(r=>r.url().endsWith('/dfm')&&r.request().method()==='POST')
  await $('#v1RunDfm').click()
  assert.ok((await dfmResp).ok())
  await $('#v1StageSignoff .v1-verify-card').filter({hasText:'制造检查'}).filter({hasText:'通过'}).waitFor()
  await checkZeroOverflow('stage5')
  assert.doesNotMatch(await $('body').innerText(),/示例|演示|电赛|Mod[e]x|吉祥物|内缩/)

  await page.unroute('**/api/tasks')
  await $('#pipelineStepper [data-stage=review]').click()
  if(await $('#copilotDrawer').isHidden())await $('#aiBtn').click()
  await $('#copilotComposer .mode').selectOption('read')
  await $('#copilotComposer .policy').selectOption('approve')
  await $('#copilotInput').fill('核对工作台板图的供电连接')
  const submitted=page.waitForResponse(r=>r.url().endsWith('/api/tasks')&&r.request().method()==='POST')
  await $('#copilotComposer .run').click()
  const task=await (await submitted).json()
  const approve=$('#stream [data-approve="'+task.id+'"]')
  await approve.waitFor()
  assert.ok(await $('#copilotComposer').isHidden()&&await $('#workbenchModelBar').isVisible())
  assert.ok(await $('#wbProviderSelect').isVisible()&&await $('#wbModelSelect').isVisible())
  await $('#wbProviderSelect').selectOption('')
  assert.ok(await $('#wbModelSelect').isHidden())
  await $('#wbProviderSelect').selectOption(provider.id)
  await $('#wbModelSelect').selectOption('deepseek-v4-pro')
  await checkZeroOverflow('awaiting approval')
  await approve.scrollIntoViewIfNeeded()
  await page.screenshot({path:path.join(dir,'v091-workbench-modelbar-1440.png'),animations:'disabled'})
  const approvalUrl='**/api/tasks/'+task.id+'/approve'
  await page.route(approvalUrl,route=>route.fulfill({json:{ok:true}}),{times:1})
  const approval=page.waitForRequest(r=>r.url().endsWith('/tasks/'+task.id+'/approve')&&r.method()==='POST')
  await approve.click()
  const {modelOverride}=(await approval).postDataJSON()
  assert.deepEqual(modelOverride,{profileId:provider.id,provider:provider.provider,baseUrl:provider.baseUrl,apiKey:'',
    model:'deepseek-v4-pro',roleRouting:{plannerProfileId:'',fastProfileId:'',fallbackProfileId:''},reasoningEffort:'auto'})
  const cancel=await fetch(url+'/api/tasks/'+task.id+'/cancel',{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'})
  assert.deepEqual(await cancel.json(),{ok:true})
  assert.deepEqual(pageErrors,[])
})
