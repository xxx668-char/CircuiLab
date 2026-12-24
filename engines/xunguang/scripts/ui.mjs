import {chromium} from 'playwright-core'
import {mkdirSync,mkdtempSync,writeFileSync,existsSync} from 'node:fs'
import {resolve,join} from 'node:path'
import assert from 'node:assert/strict'
import os from 'node:os'
import {start} from '../server.js'
const dest=resolve('.local/ui');mkdirSync(dest,{recursive:true})
const dir=mkdtempSync(join(dest,'test-'))
const app=await start({dir}),browser=await chromium.launch({channel:'chrome',headless:true,args:['--enable-unsafe-swiftshader','--disable-background-networking']})
const page=await browser.newPage({viewport:{width:1440,height:900}})
const failures=[],errors=[],cases=[]
const perf={cpu:os.cpus()[0]?.model,logical:os.cpus().length,ramGiB:Math.round(os.totalmem()/2**30),browser:browser.version(),viewport:[1440,900],samples:[]}
page.on('pageerror',e=>{console.log('PAGE',e.message);errors.push(e.message)})
page.on('console',m=>{if(m.type()==='error')console.log(m.text().slice(0,135))})
page.on('request',r=>{if(!r.url().startsWith(app.url))failures.push('external request')})
const L=id=>page.locator('#'+id),snap=async name=>{await page.waitForTimeout(240);await page.screenshot({path:join(dest,name+'.png')})}
page.setDefaultTimeout(9000)
async function inspect(scene){
 for(const width of [760,1024,1280,1440,1600,1842]){
  await page.setViewportSize({width,height:width<1000?760:900})
  for(const theme of ['light','dark']){
   if(await page.locator('body').getAttribute('data-theme')!==theme)await L('theme').click()
   await page.waitForTimeout(95)
   const data=await page.evaluate(()=>{
    const visible=[...document.querySelectorAll('button,select,.file')].filter(e=>e.offsetWidth&&e.offsetHeight&&!e.closest('#messages,details,#guide,#last'))
    const bugs=[]
    for(const [i,el] of visible.entries()){
     const a=el.getBoundingClientRect()
     if(a.x<0||a.right>innerWidth+1||a.bottom>innerHeight+1)bugs.push('offscreen '+(el.id||el.textContent))
     for(const next of visible.slice(i+1)){
      const b=next.getBoundingClientRect()
      if(Math.min(a.right,b.right)>Math.max(a.x,b.x)+1&&Math.min(a.bottom,b.bottom)>Math.max(a.y,b.y)+1)bugs.push('overlap '+(el.id||el.textContent)+' '+(next.id||next.textContent))
     }
    }
    return {overflow:document.documentElement.scrollWidth-innerWidth,bugs}
   })
   cases.push({scene,width,theme,...data})
   if(data.overflow||data.bugs.length)failures.push(cases.at(-1))
   if(width===1440&&theme==='light'||width===760&&theme==='dark')await snap(scene+'-'+theme)
  }
 }
 await page.setViewportSize({width:1440,height:900});await L('theme').click()
}
const ready=()=>L('busy').waitFor({state:'hidden',timeout:150000})
const send=async text=>{await L('prompt').fill(text);await L('prompt').press('Enter');await ready()}
try{
 await page.goto(app.url)
 await page.locator('#hero canvas').waitFor()
 await inspect('home')
 await L('prompt').fill('光电循迹')
 await L('prompt').evaluate(e=>{
  e.dispatchEvent(new CompositionEvent('compositionstart',{bubbles:true}))
  e.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true,isComposing:true}))
  e.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true}))
  e.dispatchEvent(new CompositionEvent('compositionend',{bubbles:true}))
 })
 await L('prompt').press('Shift+Enter')
 assert.match(await L('prompt').inputValue(),/\n/)
 assert.equal(app.store.list().length,0)
 await L('auto').selectOption('no')
 await send('帮我从零做一辆光电循迹小车，预算 300 元')
 await L('desk').waitFor()
 await inspect('assembly')
 perf.renderer=await page.evaluate(()=>{
  const gl=document.querySelector('#viewer canvas')?.getContext('webgl2')
  const ext=gl?.getExtension('WEBGL_debug_renderer_info')
  return ext?gl.getParameter(ext.UNMASKED_RENDERER_WEBGL):'unavailable'
 })
 // DOM click dispatch to the next painted state, includes two frame boundaries.
 // No network, planner or CAD run is part of this metric.
 for(let i=0;i<6;i++)for(const id of ['theme','focus','theme','focus']){
  const sample=await page.evaluate(async key=>{
   const state=()=>key==='theme'?document.body.dataset.theme:document.querySelector('#desk').className
   const before=state(),t=performance.now()
   document.getElementById(key).click()
   await new Promise(res=>requestAnimationFrame(()=>requestAnimationFrame(res)))
   return {key,changed:before!==state(),ms:Math.round(performance.now()-t)}
  },id)
  assert(sample.changed)
  perf.samples.push(sample)
 }
 perf.p95Ms=perf.samples.map(x=>x.ms).sort((a,b)=>a-b)[Math.ceil(.95*perf.samples.length)-1]
 assert.equal(await L('explode').isDisabled(),false)
 await L('explode').click();await snap('exploded')
 await L('top').click();await L('explode').click()
 await send('如果改成 150 元会怎样？')
 assert.equal(await L('versions').inputValue(),'1')
 await send('将探头前移 10 mm')
 assert.equal(await L('versions').inputValue(),'2')
 assert.match(await L('summary').innerText(),/60 mm$/)
 await L('versions').selectOption('1');await ready()
 await L('params').click();await page.locator('input[name=wheelMm]').fill('66')
 await page.getByText('保存为新版').click();await ready()
 assert.match(await L('summary').innerText(),/66 mm/)
 await L('versions').selectOption('1');await ready()
 await L('run').click()
 await L('stop').waitFor()
 perf.stopMs=await L('stop').evaluate(async el=>{
  const t=performance.now()
  el.click()
  await new Promise(res=>requestAnimationFrame(()=>requestAnimationFrame(res)))
  if(!document.getElementById('busy').hidden&&!document.getElementById('progress').textContent.includes('停止'))throw Error('no stop feedback')
  return Math.round(performance.now()-t)
 })
 await ready()
 await page.reload();await page.locator('#last button').first().click()
 await L('run').waitFor()
 assert.equal(await L('versions').inputValue(),'1')
 if(!process.argv.includes('--quick')){
  await L('run').click();await ready()
  const p=app.store.get(app.store.list()[0].id)
  console.log(p.status,Object.keys(p.versions[0].steps))
  assert.equal(p.status,'tested')
  assert.equal(p.versions[0].steps.mcuFull.stress,45)
  await L('peak').click()
  await inspect('race')
  await L('play').click();await page.waitForTimeout(220);await L('play').click()
  await page.getByText('制作指导书',{exact:true}).click()
  await page.locator('#guide :is(h1,h2,h3)').first().waitFor()
  await inspect('guide')
  await page.locator('[data-tab=model]').click();await snap('verified')
  const download=page.waitForEvent('download',{timeout:60000})
  await L('download').click()
  await (await download).saveAs(join(dest,'demo.zip'))
  await ready()
 }
 console.log(JSON.stringify({dir,viewports:cases.length,failures,errors}))
 console.log({p95Ms:perf.p95Ms,stopMs:perf.stopMs})
 writeFileSync(join(dest,'ui.json'),JSON.stringify({cases,errors,failures,perf},null,2))
 assert(perf.p95Ms<=200&&perf.stopMs<1000,'Interaction feedback exceeded target')
 assert.deepEqual(errors,[]);assert.deepEqual(failures,[])
}catch(e){
 await snap('failure')
 console.error((await page.locator('body').innerText()).slice(-430))
 throw e
}finally{await browser.close();await app.close()}
