import test from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import fs from 'node:fs'
import {chromium} from 'playwright-core'
const {startServer}=await import(process.env.CIRCUILAB_PACKED_WEB==='1'?
  '../dist/'+fs.readFileSync('dist/active.txt','utf8').trim()+'/resources/app/server/index.js':'../server/index.js')
import {safeCleanup} from '../core/runtime/project-store.js'

test('无工程首页，输入法、连续对话、清空与等待中停止',async t=>{
  fs.mkdirSync('tmp',{recursive:true})
  const dataDir=fs.mkdtempSync(path.resolve('tmp/home-smoke-'))
  const {server,url}=await startServer({dataDir,projectsRoot:path.join(dataDir,'projects'),headless:true})
  t.after(()=>{server.closeAllConnections();server.close();safeCleanup(dataDir)})
  const browser=await chromium.launch({channel:'chrome',headless:true,env:{...process.env,LOCALAPPDATA:dataDir,APPDATA:dataDir}})
  t.after(()=>browser.close())
  const page=await browser.newPage()
  page.setDefaultTimeout(7000)
  const errors=[],calls=[]
  page.on('pageerror',e=>errors.push(e.message))
  page.on('request',r=>{if(r.url().endsWith('/api/assistant/chat'))calls.push(r.postDataJSON())})
  await page.goto(url)
  const $=s=>page.locator(s)
  await $('#runtime .row').first().waitFor({state:'attached'})
  await $('#launchComposer .service').selectOption('')
  assert.equal(await $('#launchComposer .service').inputValue(),'')
  for(const width of [760,1024,1280,1440,1600]){
    await page.setViewportSize({width,height:850})
    if(process.env.HOME_SHOTS==='1')await page.screenshot({path:'tmp/home-rollout/home-'+width+'.png'})
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth),0)
  }
  await page.evaluate(()=>{
    document.documentElement.dataset.desktop='true'
    document.querySelector('#titlebar').hidden=false
  })
  for(const theme of ['light','dark']){
    if(await $('html').getAttribute('data-theme')!==theme)await $('#themeToggle').click()
    for(const width of [1842,760]){
      await page.setViewportSize({width,height:850})
      const bar=$('#dropzone')
      await bar.hover()
      const stats=await bar.evaluate(e=>{
        const s=getComputedStyle(e),rect=e.getBoundingClientRect()
        const buttons=[...e.querySelectorAll('button')].map(b=>b.getBoundingClientRect())
        return {bg:s.backgroundImage,shadow:s.boxShadow,border:s.borderTopWidth,
          heights:buttons.map(r=>r.height),left:e.firstElementChild.getBoundingClientRect().left-rect.left,
          right:rect.right-buttons.at(-1).right,overflow:document.documentElement.scrollWidth-innerWidth}
      })
      assert.deepEqual(stats,{bg:'none',shadow:'none',border:'0px',heights:[34,34,34,34],left:8,right:8,overflow:0})
      assert.equal(await bar.locator('#carStart').innerText(),'整车设计')
      await bar.dispatchEvent('dragover')
      assert.equal(await bar.evaluate(e=>getComputedStyle(e).outlineStyle),'dashed')
      await bar.dispatchEvent('dragleave')
      assert.equal(await bar.evaluate(e=>e.classList.contains('drag')),false)
      if(process.env.HOME_SHOTS==='1'){
        await page.mouse.move(0,0)
        await page.screenshot({path:'tmp/home-rollout/header-'+theme+'-'+width+'.png',clip:{x:0,y:0,width,height:242},animations:'disabled'})
      }
    }
  }
  await $('#launchInput').fill('USB-C 供电怎么选择？')
  await $('#launchInput').dispatchEvent('keydown',{key:'Enter',ctrlKey:true,isComposing:true})
  assert.equal(calls.length,0)
  const button=$('#launchComposer .run')
  await button.evaluate(b=>{b.click();b.click()})
  await $('#assistantThread').getByText('咨询 · 未操作工程').first().waitFor()
  assert.equal(calls.length,1)
  const input=$('#launchInput')
  await input.fill('那接口部分呢？')
  await input.press('Shift+Enter')
  await page.keyboard.insertText('重点看电源')
  assert.equal(await input.inputValue(),'那接口部分呢？\n重点看电源')
  await input.dispatchEvent('keydown',{key:'Enter',isComposing:true})
  await input.dispatchEvent('keydown',{key:'Enter',repeat:true})
  assert.equal(calls.length,1)
  await input.press('Enter')
  await $('#assistantThread').getByText('咨询 · 未操作工程').nth(1).waitFor()
  assert.equal(calls.length,2)
  assert.equal(calls[1].history.length,2)
  assert.equal(calls[1].prompt,'那接口部分呢？\n重点看电源')
  const feed=$('#assistantThread [role=log]')
  await page.waitForFunction(()=>document.querySelector('#launchInput')===document.activeElement)
  const bounds=await feed.boundingBox()
  assert.ok(bounds.y+bounds.height<=(await input.boundingBox()).y)
  // The final stream update scrolls on the next animation frame.
  await page.waitForFunction(e=>e.scrollHeight-e.scrollTop-e.clientHeight<32,await feed.elementHandle(),{timeout:2500})
  assert.ok(await feed.evaluate(e=>e.scrollHeight-e.scrollTop-e.clientHeight<32))
  if(process.env.HOME_SHOTS==='1'){
    await $('#themeToggle').click()
    await page.setViewportSize({width:1440,height:900})
    await page.screenshot({path:'tmp/home-rollout/merged-chat.png',animations:'disabled'})
  }
  await $('#assistantThread button').first().click()
  await page.route('**/api/assistant/chat',async r=>{await page.waitForTimeout(350).catch(()=>{});await r.abort().catch(()=>{})})
  await $('#launchInput').fill('如何选择电阻？')
  await button.click()
  await page.getByText('停止生成',{exact:true}).click()
  await $('#assistantThread').getByText('已停止').waitFor()
  assert.equal(await $('#launchInput').inputValue(),'如何选择电阻？')
  assert.deepEqual(await (await fetch(url+'/api/tasks')).json(),[])
  assert.deepEqual(errors,[])
})

import {savePlanning} from '../core/eda/auto-board/planning-repair.js'
test('从首页恢复接线断点，逐项确认不放行其余引脚',async t=>{
  fs.mkdirSync('tmp',{recursive:true})
  const dataDir=fs.mkdtempSync(path.resolve('tmp/home-wire-'))
  const projectsRoot=path.join(dataDir,'projects'),workspaceDir=path.join(projectsRoot,'isolated')
  for(const d of ['agent','board','uploads'])fs.mkdirSync(path.join(workspaceDir,d),{recursive:true})
  const parts=[
    {ref:'U1',part:'C1011',pins:{1:'3V3',2:'GND'}},
    {ref:'C26',part:'C1012',role:'去耦',near:'U8',nearPin:12,pins:{1:'3V3',2:'GND'}},
    {ref:'J2',part:'C1013',pins:{1:'GND'}}
  ]
  const catalog=parts.map(({part,ref})=>({part,name:ref,footprint:'test',
    pins:[{pinName:'VDD',pinNumber:'1'},{pinName:'GND',pinNumber:'2'}]}))
  const id='previous-1',projectId='draft-1',revision=1
  const planningSeal=savePlanning(path.join(workspaceDir,'revisions','rev-001'),[id,projectId,revision],
    {catalog,input:{parts},options:{prompt:'核对接线',requireApproval:true,webResearch:false}},structuredClone)
  fs.writeFileSync(path.join(dataDir,'tasks.json'),JSON.stringify([{id,projectId,revision,title:'恢复接线',planningSeal,workspaceDir,mode:'design',status:'failed',steps:[]}]))
  const {server,url}=await startServer({dataDir,projectsRoot,headless:true,lookup:async()=>assert.fail('不应重新查库')})
  t.after(()=>{server.closeAllConnections();server.close();safeCleanup(dataDir)})
  const browser=await chromium.launch({channel:'chrome',headless:true,env:{...process.env,LOCALAPPDATA:dataDir,APPDATA:dataDir}})
  t.after(()=>browser.close())
  const page=await browser.newPage({viewport:{width:1440,height:900}})
  page.setDefaultTimeout(7000)
  const errors=[]
  page.on('pageerror',e=>errors.push(e.message))
  await page.goto(url)
  const $=s=>page.locator(s)
  await $('#launchComposer .service').selectOption('')
  await $('#homeJobs [data-jump]').click()
  await $('#stream [data-plan-retry]').click()
  const rows=$('#stream .wire-row')
  await rows.nth(1).waitFor()
  assert.match(await rows.first().innerText(),/C26/)
  assert.equal(await rows.first().locator('select').inputValue(),'')
  await rows.first().locator('select').selectOption('0')
  await $('#stream [data-choose-wiring]').click()
  await $('#stream .plan-approval-card strong').filter({hasText:'1 项待定'}).waitFor()
  assert.equal(await rows.count(),1)
  assert.match(await rows.first().innerText(),/J2/)
  assert.equal(await rows.first().locator('select').inputValue(),'')
  assert.equal(await $('#stream [data-approve]').count(),0)
  await $('#stream .plan-approval-card [data-cancel]').click()
  await $('#stream .cancelled').waitFor()
  assert.deepEqual(errors,[])
})
