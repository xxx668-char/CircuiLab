import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import {chromium} from 'playwright-core'
import {safeCleanup} from '../core/runtime/project-store.js'
import {mentorFeedback} from '../web/js/mentor.js'
const {startServer}=await import(process.env.CIRCUILAB_PACKED_WEB==='1'?
  '../dist/'+fs.readFileSync('dist/active.txt','utf8').trim()+'/resources/app/server/index.js':'../server/index.js')

test('导师反馈使用固定词表，未知字段、工程信息和日志不出现在摘要',()=>{
  const secret='PRIVATE-BOARD'
  const report=mentorFeedback({version:secret,format:secret},secret,secret,secret,
    {native:{code:secret},file:secret,changes:[secret]})
  assert.doesNotMatch(report,/PRIVATE/)
  assert.match(mentorFeedback({version:'1.0.0-rc.2',format:'kicad'},'width','pending',null,
    {native:{code:'TOOL_MISSING',message:secret},file:secret}),/TOOL_MISSING/)
})

test('工程导师 · 逐段定位、离线预览、重启找回、补验、反馈与撤销',{timeout:90000},async t=>{
  const dir=path.resolve('tmp/mentor-ui')
  fs.mkdirSync(dir,{recursive:true})
  const temp=fs.mkdtempSync(path.join(dir,'test-'))
  let server,browser,page
  const errors=[],leaks=[]
  t.after(async()=>{
    if(!t.passed&&page&&!page.isClosed())await page.screenshot({path:path.join(dir,'failure.png')}).catch(()=>{})
    await browser?.close()
    server?.closeAllConnections()
    server?.close()
    safeCleanup(temp)
  })
  // Simulate an absent EDA on any host. No real EDA, model, or system clipboard.
  const options={dataDir:temp,projectsRoot:path.join(temp,'projects'),headless:true,
    mentorVerifier:async()=>({status:'pending',code:'TOOL_MISSING',message:'未检测到 CLI，仍待验证'})}
  let runtime=await startServer(options)
  server=runtime.server
  browser=await chromium.launch({channel:process.env.CIRCUILAB_MENTOR_BROWSER||'chrome',headless:true,
    env:{...process.env,TMP:temp,TEMP:temp,APPDATA:temp,LOCALAPPDATA:temp},args:['--disable-crash-reporter','--no-first-run']})
  page=await browser.newPage({viewport:{width:1440,height:900}})
  page.setDefaultTimeout(6500)
  page.on('pageerror',e=>errors.push(e.message))
  await page.addInitScript(()=>Object.defineProperty(navigator,'clipboard',{value:{async writeText(value){window.clip=value}}}))
  await page.route('**/*',route=>{
    const url=new URL(route.request().url())
    if(url.origin!==runtime.url||url.pathname==='/api/assistant/chat'){
      leaks.push(url.pathname)
      return route.abort()
    }
    return route.continue()
  })
  const $=s=>page.locator(s)
  const click=s=>$(s).click()
  const source=fs.readFileSync('examples/circuilab-kicad-demo/circuilab-demo-narrow.kicad_pcb','utf8')
  const text=source.replace('(segment (start 7 9)(end 28 9)(width 0.10)(layer "F.Cu")(net 1))',
    '(segment (start 7 9)(end 13 9)(width 0.23)(layer "F.Cu")(net 1))'+
    '(segment (start 13 9)(end 21 9)(width 0.10)(layer "F.Cu")(net 1))'+
    '(segment (start 21 9)(end 28 9)(width 0.2)(layer "F.Cu")(net 1)(locked yes))')
  await page.goto(runtime.url)
  const opening=page.waitForResponse(r=>r.url().endsWith('/api/boards/open'))
  await $('#import').setInputFiles({name:'Trace-Review.kicad_pcb',mimeType:'application/octet-stream',buffer:Buffer.from(text)})
  const board=await (await opening).json()
  assert.equal(board.tracks.length,3)
  await click('#deliveryBtn')
  await click('[data-mentor-kind=width]')
  await $('#mentorPreview').waitFor()
  assert.equal(await $('#pcbCanvas').getAttribute('data-mentor-object'),'track:1')
  assert.equal(await $('#pcbCanvas').getAttribute('data-spotlight'),'')
  assert.match(await $('#mentorBody').innerText(),/0\.1 mm.*0\.127 mm/s)
  for(const theme of ['light','dark']){
    if(await $('html').getAttribute('data-theme')!==theme)await click('#themeToggle')
    for(const width of [760,1024,1280,1440,1600,1842]){
      await page.setViewportSize({width,height:width<1280?760:900})
      const result=await page.evaluate(()=>({
        excess:Math.max(...['html','#revBar','#mentorBody','#mentorDrawer'].map(sel=>{
          const el=document.querySelector(sel)
          return el.scrollWidth-el.clientWidth
        })),
        canvas:document.querySelector('#pcbCanvas').clientWidth,
        theme:document.documentElement.dataset.theme
      }))
      assert.equal(result.theme,theme)
      assert.equal(result.excess,0,'overflow '+theme+' '+width)
      assert.ok(result.canvas>300)
      if(width===1440){
        await click('#mentorLocate')
        await page.screenshot({path:path.join(dir,theme+'-issue.png')})
      }
    }
  }
  await page.setViewportSize({width:1440,height:900})
  await click('#mentorPreview')
  assert.match(await $('.mentor-diff').innerText(),/0\.15 mm/)
  await click('#mentorCancel')
  await click('#mentorPreview')
  const applying=page.waitForResponse(r=>r.url().endsWith('/api/mentor/apply'))
  await click('#mentorApply')
  const rev=await (await applying).json()
  assert.equal(rev.status,'pending',rev.error)
  await $('#mentorStatus[data-status=pending]').waitFor()
  assert.match(await $('#mentorBody').innerText(),/本地 DFM 通过 · 失败项 1 → 0/)
  assert.deepEqual(rev.changes.length,1)
  assert.equal(fs.readFileSync(path.join(board.workspaceDir,'board','source.kicad_pcb'),'utf8'),text)
  assert.match(fs.readFileSync(rev.file,'utf8'),/0\.15/)
  await page.screenshot({path:path.join(dir,'saved.png')})
  server.closeAllConnections()
  await new Promise(resolve=>server.close(resolve))
  runtime=await startServer(options)
  server=runtime.server
  await page.goto(runtime.url)
  await click('[data-recent]')
  await click('#mentorBtn')
  await click('#mentorHistory')
  await $('#mentorStatus[data-status=pending]').waitFor()
  assert.equal(await $('#mentorRepour').count(),0)
  await click('#mentorVerify')
  await page.getByText(/未检测到 CLI/).waitFor()
  const requests=[]
  const record=req=>requests.push(new URL(req.url()).pathname)
  page.on('request',record)
  await click('#mentorFeedback')
  const preview=await $('#mentorShare pre').innerText()
  assert.match(preview,/TOOL_MISSING/)
  assert.doesNotMatch(preview,/DEMO_NET|Trace-Review|[a-f0-9]{20}|[\\/]|未检测到 CLI/)
  await click('#mentorCopy')
  await page.waitForFunction(()=>window.clip)
  assert.equal(await page.evaluate(()=>window.clip),preview)
  await click('#mentorDismiss')
  page.off('request',record)
  assert.deepEqual(requests,[])
  const download=page.waitForEvent('download')
  await click('#mentorReport')
  const file=await download
  const report=JSON.parse(fs.readFileSync(await file.path(),'utf8'))
  assert.equal(report.status,'pending')
  assert.equal(report.revisionId,rev.revisionId)
  assert.equal(report.hardware,'not_run')
  await click('#mentorBody summary')
  await click('#mentorUndo')
  await $('#mentorStatus[data-status=undone]').waitFor()
  assert.equal(fs.readFileSync(rev.file,'utf8'),text)
  await click('#mentorClose')
  assert.equal(await $('#pcbCanvas').getAttribute('data-mentor-object'),null)
  await t.test('嘉立创副本的普通补验与重铺授权分开，已通过时不能重复重铺',async()=>{
    // Synthetic server responses for the two button paths only.
    const copy={...rev,canRepour:true,revisionId:'mock-pour',status:'pending'}
    const calls=[]
    await page.route('**/api/mentor/inspect',route=>route.fulfill({json:{
      format:'jlceda',findings:[],revisions:[copy]
    }}))
    await page.route('**/api/mentor/verify',async route=>{
      const body=route.request().postDataJSON()
      calls.push([body.revisionId,body.repour])
      const status=body.repour?'passed':'failed'
      await route.fulfill({json:{...copy,status,message:body.repour?'重铺检查完成':'旧铜区间距不足'}})
    })
    await click('#mentorBtn')
    await click('#mentorHistory')
    await $('#mentorRepour').waitFor()
    assert.deepEqual(calls,[])
    await click('#mentorVerify')
    await $('#mentorStatus[data-status=failed]').waitFor()
    await click('#mentorRepour')
    await $('#mentorStatus[data-status=passed]').waitFor()
    assert.deepEqual(calls,[['mock-pour',false],['mock-pour',true]])
    assert.equal(await $('#mentorRepour').count(),0)
  })
  assert.deepEqual(errors,[])
  assert.deepEqual(leaks,[])
})
