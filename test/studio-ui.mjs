import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import {chromium} from 'playwright-core'
import {safeCleanup} from '../core/runtime/project-store.js'
const {startServer}=await import(process.env.CIRCUILAB_PACKED_WEB==='1'?
  '../dist/'+fs.readFileSync('dist/active.txt','utf8').trim()+'/resources/app/server/index.js':'../server/index.js')

test('studio · recent thumbnail, chat layout, PCB tools and responsive panels',{timeout:60000},async t=>{
  fs.mkdirSync('tmp',{recursive:true})
  const dataDir=fs.mkdtempSync(path.resolve('tmp/studio-'))
  const {server,url}=await startServer({dataDir,projectsRoot:path.join(dataDir,'projects'),headless:true})
  t.after(()=>{server.closeAllConnections();server.close();safeCleanup(dataDir)})
  const browser=await chromium.launch({channel:'chrome',headless:true,env:{...process.env,LOCALAPPDATA:dataDir,APPDATA:dataDir}})
  t.after(()=>browser.close())
  const page=await browser.newPage({viewport:{width:1440,height:900}})
  page.setDefaultTimeout(6000)
  const errors=[]
  page.on('pageerror',e=>errors.push(e.message))
  page.on('console',m=>{if(m.text().includes('Content Security Policy'))errors.push(m.text())})
  const $=s=>page.locator(s)
  const frame=()=>page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(()=>r()))))
  const widths=[760,1024,1280,1440,1600,1842]
  async function sweep(scene){
    for(const theme of ['light','dark']){
      if(await $('html').getAttribute('data-theme')!==theme)await $('#themeToggle').click()
      for(const width of widths){
        await page.setViewportSize({width,height:850})
        await frame()
        const issues=await page.evaluate(()=>{
          const seen=s=>[...document.querySelectorAll(s)].filter(e=>e.getClientRects().length)
          const problems=seen('html,body,main,section[data-view],.hud,#pipelineStepper,#copilotDrawer,#copilotComposer,.composer .actions,#assistantThread,.home-dialog,#recent,section>footer,#canvasDock')
            .filter(e=>e.scrollWidth>e.clientWidth).map(e=>[e.id||e.tagName,e.scrollWidth-e.clientWidth])
          for(const group of ['.chat-launch','.conversation-bar','.chat-actions','.chat-task','#launchComposer .actions','#canvasDock #tools','.hud','#copilotComposer .actions','#canvasTopBar','section>footer']){
            const items=seen(group+' > *').map(e=>e.getBoundingClientRect())
            for(let i=0;i<items.length;i++){
              if(items.slice(i+1).some(b=>Math.min(items[i].right,b.right)>Math.max(items[i].left,b.left)+1&&Math.min(items[i].bottom,b.bottom)>Math.max(items[i].top,b.top)+1))problems.push(group+' overlap')
            }
          }
          if(seen('#pcbCanvas').length&&seen('#copilotDrawer').length){
            const box=document.querySelector('#pcbCanvas').getBoundingClientRect()
            if(box.right>document.querySelector('#copilotDrawer').getBoundingClientRect().left+1)problems.push('board covered')
            if(box.width<255)problems.push('canvas too small')
          }
          return problems
        })
        assert.deepEqual(issues,[],[scene,theme,width,JSON.stringify(issues)].join(' '))
      }
    }
  }
  await page.goto(url)
  await $('#runtime .row').first().waitFor({state:'attached'})
  await $('#import').setInputFiles('examples/circuilab-kicad-demo/circuilab-demo-ok.kicad_pcb')
  await $('#metrics').filter({hasText:'器件'}).waitFor()
  await $('#rail [data-nav=launchpad]').click()
  await $('#recent canvas').waitFor()
  await page.reload()
  await $('#recent canvas').waitFor()
  assert.ok(await $('#recent canvas').evaluate(c=>c.getContext('2d').getImageData(0,0,c.width,c.height).data.some(x=>x)))
  assert.ok(await $('#recent time').getAttribute('datetime'))
  assert.equal(await $('#recent .project-state').innerText(),'已打开')
  assert.doesNotMatch(await $('#recent').innerText(),/工作目录|[A-Z]:\\/i)
  await sweep('home')
  await $('#launchComposer .service').selectOption('')
  await $('#launchInput').fill('USB-C 供电怎么选择？')
  await $('#launchInput').press('Enter')
  await $('#assistantThread').getByText('咨询 · 未操作工程').waitFor()
  await $('#launchComposer .advanced-toggle').click()
  await sweep('chat')
  await $('#recent .recent').click()
  await $('#boardTitle').filter({hasText:'demo-ok'}).waitFor()
  await $('#aiBtn').click()
  await $('#copilotDrawer').waitFor()
  await sweep('workbench')
  await page.setViewportSize({width:1440,height:900})
  await frame()
  const drawer=$('#copilotDrawer')
  const widthBefore=(await drawer.boundingBox()).width
  const sep=await $('#copilotResizer').boundingBox()
  await page.mouse.move(sep.x+2,sep.y+100)
  await page.mouse.down()
  await page.mouse.move(sep.x-40,sep.y+100,{steps:5})
  await page.mouse.up()
  await frame()
  assert.ok((await drawer.boundingBox()).width>widthBefore)
  assert.equal(await $('#pcbCanvas').getAttribute('data-fitted'),'')
  await $('#focusCanvasBtn').click()
  assert.ok(await drawer.isHidden())
  await $('#focusCanvasBtn').click()
  await drawer.waitFor()
  await $('#canvasDock [data-tool=W]').click()
  await $('#canvasDock [data-tool=W].active').waitFor()
  await page.keyboard.press('Escape')
  const canvas=$('#pcbCanvas')
  await canvas.hover()
  await page.mouse.wheel(0,-240)
  await page.waitForFunction(()=>!document.querySelector('#pcbCanvas').hasAttribute('data-fitted'))
  const scale=await $('#scale').textContent()
  await $('#aiBtn').click()
  await frame()
  assert.equal(await $('#scale').textContent(),scale)
  await $('#canvasDock [data-tool=K]').click()
  await frame()
  assert.equal(await canvas.getAttribute('data-fitted'),'')
  // Only the server assessment is simulated. Exercise the actual delivery
  // dialog, including session isolation and disabled native export options.
  let stale=false
  await page.route('**/api/projects/*/dfm',async r=>{
    const response=await r.fetch(),json=await response.json()
    json.review={revision:3,managed:true,native:true,status:stale?'stale':'preview',
      recovered:!stale,canStep:!stale,issues:[stale?'本版预审缺失':'电机载流未核实'],size:[53,52],minMotorMm:0.15}
    await r.fulfill({response,json})
  })
  for(const theme of ['light','dark']){
    await $('#deliveryBtn').click()
    await $('#deliveryReview [data-state="'+(stale?'stale':'preview')+'"]').waitFor()
    if(await $('html').getAttribute('data-theme')!==theme)await $('#deliveryModal [data-theme-button]').click()
    assert.equal(await $('#includeNativeGerber').isDisabled(),true)
    assert.equal(await $('#includeNativeGerber').isChecked(),false)
    assert.equal(await $('#includeStep3D').isDisabled(),stale)
    assert.equal(await $('#exportPack').innerText(),'导出诊断清单')
    for(const width of widths){
      await page.setViewportSize({width,height:850})
      await frame()
      assert.ok(await $('#deliveryReview').evaluate(el=>el.scrollWidth<=el.clientWidth+1))
    }
    await $('#closeDelivery').click()
    stale=true
  }
  assert.deepEqual(errors,[])
  console.log(JSON.stringify({themes:2,widths,scenes:3,overflows:0,pageErrors:errors.length}))
})
