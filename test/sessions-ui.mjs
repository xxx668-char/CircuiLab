import test from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import fs from 'node:fs'
import {chromium} from 'playwright-core'
import http from 'node:http'
import {createProviderStore} from '../core/llm/profile-store.js'
const {startServer}=await import(process.env.CIRCUILAB_PACKED_WEB==='1'?
  '../dist/'+fs.readFileSync('dist/active.txt','utf8').trim()+'/resources/app/server/index.js':'../server/index.js')
import {safeCleanup} from '../core/runtime/project-store.js'

test('工程对话 · 跨端口恢复、已确认决定、临时咨询、撤销及删除',{timeout:60000},async t=>{
  fs.mkdirSync('tmp',{recursive:true})
  const dataDir=fs.mkdtempSync(path.resolve('tmp','e2e-memory-'))
  const opts={dataDir,projectsRoot:path.join(dataDir,'projects'),headless:true}
  let service=await startServer(opts)
  const stop=()=>{service.server.closeAllConnections();service.server.close()}
  t.after(()=>{stop();safeCleanup(dataDir)})
  const browser=await chromium.launch({headless:true,channel:'chrome',env:{...process.env,TEMP:dataDir,TMP:dataDir,APPDATA:dataDir,LOCALAPPDATA:dataDir}})
  t.after(()=>browser.close())
  const p=await browser.newPage({viewport:{width:1440,height:900}})
  p.setDefaultTimeout(6000)
  const calls=[],errors=[]
  p.on('pageerror',e=>errors.push(e.message))
  p.on('request',r=>{if(r.url().endsWith('/api/assistant/chat'))calls.push(r.postDataJSON())})
  const $=s=>p.locator(s)
  const click=name=>p.getByRole('button',{name,exact:true}).first().click()
  const ask=async text=>{
    await $('#launchComposer .service').selectOption('')
    await $('#launchInput').fill(text);await $('#launchInput').press('Enter')
    await $('#assistantThread').getByText('咨询 · 未操作工程',{exact:true}).last().waitFor()
    await p.waitForFunction(()=>!document.querySelector('#launchComposer').inert)
  }
  const start=async()=>{
    await p.goto(service.url)
    await $('#runtime .row').first().waitFor({state:'attached'})
  }
  await start()
  await $('#import').setInputFiles('examples/circuilab-kicad-demo/circuilab-demo-ok.kicad_pcb')
  await $('#metrics').filter({hasText:'器件'}).waitFor()
  await $('#rail [data-nav=launchpad]').click()
  await $('#recent .recent').waitFor()
  await click('关联工程')
  await $('.chat-item-title').first().click()
  await $('.conversation-project summary').click()
  await click('记住设计决定')
  await $('.chat-panel input').fill('R1.1 接 DEMO_NET')
  await click('确认记住')
  await $('.chat-fact').filter({hasText:'已确认'}).waitFor()
  await ask('USB-C 供电怎么选？')
  await click('新对话')
  await p.waitForFunction(()=>!document.querySelector('#assistantThread .question'))
  await $('.chat-fact').filter({hasText:'DEMO_NET'}).waitFor({state:'attached'})
  await ask('这块板的参考依据是什么？')
  assert.match(await $('.chat-answer').last().innerText(),/本地工程记录[\s\S]*DEMO_NET/)
  await ask('继续')
  assert.equal(calls.length,3)
  assert.equal(calls[1].history.length,0)
  assert.equal(calls[2].history.length,2)
  assert.equal((await (await fetch(service.url+'/api/tasks')).json()).length,0)
  await click('会话记录')
  await $('.chat-panel input').fill('参考依据')
  const hit=$('.chat-item').filter({hasText:'工程对话'})
  await hit.getByText('改名',{exact:true}).click()
  await $('.chat-panel input').fill('接口核对')
  await click('保存')
  await $('.chat-item-title').filter({hasText:'接口核对'}).waitFor()
  await click('关闭')
  const previousPort=service.url
  stop();service=await startServer(opts)
  assert.notEqual(service.url,previousPort)
  await start()
  await click('会话记录')
  await $('.chat-item-title').filter({hasText:'接口核对'}).click()
  await $('.conversation-bar').filter({hasText:'接口核对'}).waitFor()
  assert.equal(await $('#assistantThread .question').count(),2)
  assert.equal(calls.length,3)
  await $('.conversation-project summary').click()
  await click('撤销记忆')
  await $('.chat-fact').filter({hasText:'DEMO_NET'}).waitFor({state:'detached'})
  for(const mode of ['light','dark']){
    if(await $('html').getAttribute('data-theme')!==mode)await $('#themeToggle').click()
    for(const width of [760,1024,1280,1440,1600,1842]){
      await p.setViewportSize({width,height:850})
      await p.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))))
      assert.deepEqual(await p.evaluate(()=>['html','.chat-launch','.home-dialog','.conversation-project','.conversation-bar','#launchComposer'].filter(s=>{
        const e=document.querySelector(s)
        return e.scrollWidth>e.clientWidth
      })),[],mode+' '+width)
    }
  }
  await click('查看画布')
  await $('#boardTitle').waitFor()
  await $('#boardTitle').filter({hasText:'demo-ok'}).waitFor()
  await $('#rail [data-nav=launchpad]').click()
  await click('临时对话')
  await ask('如何选择电机？')
  assert.ok(calls.at(-1).temporary)
  assert.equal(calls.at(-1).sessionId,undefined)
  await click('会话记录')
  await $('.chat-item-title').nth(1).waitFor()
  assert.equal(await $('.chat-item-title').count(),2)
  await $('.chat-item').filter({hasText:'接口核对'}).getByText('删除',{exact:true}).click()
  await click('删除对话')
  await $('.chat-item-title').first().waitFor()
  assert.equal(await $('.chat-item-title').count(),1)
  assert.equal((await (await fetch(service.url+'/api/assistant/sessions?q='+encodeURIComponent('电机'))).json()).length,0)
  assert.deepEqual(errors,[])
})

test('慢模型 · 完整链路首段先显示，停止保留部分正文，重开不重发',{timeout:30000},async t=>{
  fs.mkdirSync('tmp',{recursive:true})
  const dataDir=fs.mkdtempSync(path.resolve('tmp','slow-chat-'))
  let calls=0
  const closed=Promise.withResolvers()
  const relay=http.createServer((req,res)=>{
    calls++
    res.once('close',()=>closed.resolve(Date.now()))
    res.writeHead(200,{'content-type':'text/event-stream'})
    res.write('data: {"choices":[{"delta":{"content":"先核对接口"}}]}\n\n')
    // Keep the connection open until the UI aborts.
  })
  await new Promise(resolve=>relay.listen(0,'127.0.0.1',resolve))
  t.after(()=>{relay.closeAllConnections();relay.close()})
  createProviderStore(dataDir).save({profiles:[{id:'slow',provider:'custom',model:'local-fixture',name:'慢速测试',baseUrl:'http://127.0.0.1:'+relay.address().port}]})
  const {url,server}=await startServer({dataDir,projectsRoot:path.join(dataDir,'projects'),headless:true})
  t.after(()=>{server.closeAllConnections();server.close();safeCleanup(dataDir)})
  const browser=await chromium.launch({channel:'chrome',headless:true,env:{...process.env,TEMP:dataDir,TMP:dataDir,LOCALAPPDATA:dataDir,APPDATA:dataDir}})
  t.after(()=>browser.close())
  const p=await browser.newPage()
  p.setDefaultTimeout(5500)
  await p.goto(url)
  const $=selector=>p.locator(selector)
  await $('#runtime .row').first().waitFor({state:'attached'})
  await $('#launchComposer .service').selectOption('slow')
  // Sample interaction latency inside the page to exclude Playwright's actionability checks.
  await p.evaluate(()=>{
    const input=document.querySelector('#launchInput')
    window.latency={}
    function mark(name,ready){
      const start=performance.now()
      function measure(){
        if(ready())window.latency[name]=Math.round(performance.now()-start)
        else if(performance.now()-start<5000)requestAnimationFrame(measure)
      }
      requestAnimationFrame(measure)
    }
    input.addEventListener('keydown',event=>{
      if(event.key==='Enter')mark('firstChunk',()=>document.querySelector('.chat-answer')?.innerText.includes('先核对接口'))
    },{capture:true,once:true})
    document.addEventListener('click',event=>{
      const target=event.target.closest('button')
      if(target?.innerText==='新对话')mark('away',()=>!input.value)
      if(event.target.closest('.chat-item-title'))mark('back',()=>input.value==='下一条草稿')
      if(target?.matches('.chat-stop')){
        window.stopTime=Date.now()
        mark('stop',()=>document.querySelector('#assistantThread').innerText.includes('已停止'))
      }
    },true)
  })
  const q='如何选择接口？'
  await $('#launchInput').fill(q)
  await $('#launchInput').press('Enter')
  await $('.chat-answer').filter({hasText:'先核对接口'}).waitFor()
  assert.equal(calls,1)
  assert.equal(await $('#launchComposer').evaluate(e=>e.inert),false)
  await $('#launchInput').fill('下一条草稿')
  await $('#launchInput').press('Enter')
  await $('.chat-actions').getByText('新对话',{exact:true}).first().click()
  assert.equal(await $('#launchInput').inputValue(),'')
  await p.getByRole('button',{name:'会话记录',exact:true}).click()
  await $('.chat-item-title').first().click()
  await $('.chat-answer').filter({hasText:'先核对接口'}).waitFor()
  assert.equal(await $('.chat-answer').count(),1)
  assert.equal(await $('#launchInput').inputValue(),'下一条草稿')
  assert.equal(calls,1)
  await $('#launchInput').fill('')
  await $('.chat-stop').click()
  await $('#assistantThread').getByText('已停止',{exact:true}).waitFor()
  assert.equal(await $('#launchInput').inputValue(),q)
  await p.waitForFunction(()=>Object.keys(window.latency).length===4)
  const metrics=await p.evaluate(()=>({...window.latency,stopTime:window.stopTime}))
  const closedAt=await closed.promise
  const {stopTime,...times}=metrics
  console.log('本地流式夹具 ms',JSON.stringify({...times,relayClosed:closedAt-stopTime}))
  await p.reload()
  await p.getByRole('button',{name:'会话记录',exact:true}).click()
  await $('.chat-item-title').first().click()
  await $('.chat-answer').filter({hasText:'先核对接口'}).waitFor()
  await $('#assistantThread').getByText('回复未完成，未自动重发',{exact:true}).waitFor()
  assert.equal(calls,1)
})

test('请求还在创建会话时立即停止，不等待服务返回、不发模型请求',{timeout:30000},async t=>{
  const dataDir=fs.mkdtempSync(path.resolve('tmp','cancel-setup-'))
  const {url,server}=await startServer({dataDir,projectsRoot:path.join(dataDir,'projects'),headless:true})
  t.after(()=>{server.closeAllConnections();server.close();safeCleanup(dataDir)})
  const browser=await chromium.launch({channel:'chrome',headless:true,env:{...process.env,TEMP:dataDir,TMP:dataDir,LOCALAPPDATA:dataDir,APPDATA:dataDir}})
  t.after(()=>browser.close())
  const p=await browser.newPage()
  p.setDefaultTimeout(5500)
  let sent=0
  p.on('request',r=>{if(r.url().endsWith('/assistant/chat'))sent++})
  await p.goto(url)
  await p.locator('#runtime .row').first().waitFor({state:'attached'})
  await p.locator('#launchComposer .service').selectOption('')
  const {promise,resolve}=Promise.withResolvers()
  await p.route('**/api/assistant/sessions',async r=>{
    if(r.request().method()!=='POST')return r.continue()
    await promise
    await r.abort().catch(()=>{})
  })
  try{
    const pending=p.waitForRequest(r=>r.method()==='POST'&&r.url().endsWith('/assistant/sessions'))
    await p.locator('#launchInput').fill('如何选择接口？')
    await p.locator('#launchInput').press('Enter')
    await pending
    await p.locator('.chat-stop').evaluate(el=>el.addEventListener('click',()=>{window.stopAt=performance.now()},{capture:true,once:true}))
    await p.locator('.chat-stop').click()
    await p.getByText('已停止',{exact:true}).first().waitFor()
    assert.equal(await p.locator('#launchInput').inputValue(),'如何选择接口？')
    assert.equal(sent,0)
    console.log('取消等待至可操作',Math.round(await p.evaluate(()=>performance.now()-window.stopAt)),'ms')
  }finally{resolve()}
})
