import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import {chromium} from 'playwright-core'
import {startServer} from '../server/index.js'
const tmp=path.resolve('tmp')
fs.mkdirSync(tmp,{recursive:true})
const dataDir=fs.mkdtempSync(path.join(tmp,'vehicle-ui-'))
const out=path.join(tmp,'vehicle-images')
fs.mkdirSync(out,{recursive:true})
const app=await startServer({smoke:true,dataDir})
const browser=await chromium.launch({headless:true,channel:'chrome',args:['--disable-background-networking','--enable-unsafe-swiftshader']})
const page=await browser.newPage({viewport:{width:1440,height:900}})
const errors=[]
page.setDefaultTimeout(9000)
page.on('pageerror',e=>{errors.push(e.message);console.log('page',e.message)})
page.on('response',res=>{if(res.status()>=400)errors.push(res.status()+' '+new URL(res.url()).pathname)})
page.on('request',req=>{if(/^https?:/.test(req.url())&&!req.url().startsWith(app.url+'/'))errors.push('foreign request')})
const frame=page.frameLocator('#robotFrame'),el=s=>frame.locator(s)
const snap=async name=>page.screenshot({path:path.join(out,name+'.png'),animations:'disabled'})
const ready=()=>el('#busy').waitFor({state:'hidden'})
const checks=[],perf={}
async function feedback(mode){
 const samples=await el('#theme').evaluate(async button=>{
   const out=[]
   for(let n=0;n<30;n++){
     const begin=performance.now(),prev=document.body.dataset.theme
     button.click()
     await new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done)))
     if(prev===document.body.dataset.theme)throw Error('theme unresponsive')
     out.push(performance.now()-begin)
   }
   return out
 })
 perf[mode]={samples:samples.length,p95Ms:Math.round(samples.sort((a,b)=>a-b)[28])}
}
async function sweep(label){
 for(const theme of ['light','dark']){
  if(await el('body').getAttribute('data-theme')!==theme)await el('#theme').click()
  for(const width of [760,1024,1280,1440,1600,1842]){
   await page.setViewportSize({width,height:width===760?840:900})
   await el('body').evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(()=>r()))))
   const root=await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth)
   const detail=await el('body').evaluate(()=>{
    const elements=['#work','#vehicle','#board','#work>nav','#desk','header','#composer','.car-layout','aside','#guide']
    const overflow=elements.filter(s=>{const e=document.querySelector(s);return e?.clientWidth&&e.scrollWidth>e.clientWidth+1})
    const boxes=Array.from(document.querySelectorAll('header button,nav button,#composer button,.car-tools button,.mission-top button')).map(b=>b.getBoundingClientRect()).filter(r=>r.width)
    const overlap=boxes.some((a,i)=>boxes.slice(i+1).some(b=>Math.min(a.right,b.right)-Math.max(a.left,b.left)>1&&Math.min(a.bottom,b.bottom)-Math.max(a.top,b.top)>1))
    return {overflow,overlap,body:document.documentElement.scrollWidth-innerWidth}
   })
   checks.push({label,theme,width,root,...detail})
   if(width===1440||width===760)await snap(label+'-'+theme+'-'+width)
  }
 }
}
try{
 await page.goto(app.url)
 await page.locator('#launchInput').fill('帮我设计一辆五路光电循迹小车，预算 420 元')
 await page.locator('#launchInput').press('Enter')
 await el('#executeMission').waitFor()
 await ready()
 assert.match(await el('#vehicle').textContent(),/288/)
 await sweep('plan')
 await feedback('idle')
 await el('#prompt').fill('探头前移 10 mm')
 await el('#prompt').press('Shift+Enter')
 assert.match(await el('#prompt').inputValue(),/\n/)
 await el('#prompt').press('Enter')
 await el('#summary').filter({hasText:/V2.*60 mm/}).waitFor()
 await ready()
 await el('#executeMission').click()
 await el('#stop').waitFor()
 await el('[data-tab=model]').click()
 await el('#top').click()
 await feedback('running')
 const stop=performance.now()
 await el('#stop').click()
 await ready()
 perf.cancelMs=Math.round(performance.now()-stop)
 await el('[data-tab=vehicle]').click()
 await el('#executeMission').filter({hasText:/从断点继续/}).waitFor()
 await page.locator('[data-nav=workbench]').click()
 await Promise.all([page.waitForResponse(r=>r.url().endsWith('/api/boards/open')),
    page.locator('#import').setInputFiles('examples/circuilab-kicad-demo/circuilab-demo-ok.kicad_pcb')])
 await page.locator('[data-nav=robot]').click()
 await el('#bindPCB').click()
 await el('#accept').click()
 await el('#vehicle').getByText(/接口存在/).first().waitFor()
 await ready()
 await sweep('board')
 await el('#toPCB').click()
 await page.locator('[data-view=workbench]').waitFor()
 await page.locator('[data-nav=robot]').click()
 await el('[data-tab=model]').click()
 await el('#fit').click()
 await sweep('assembly')
 await el('[data-tab=telemetry]').click()
 await el('#tm-source').waitFor({state:'attached'})
 await el('[data-tab=guide]').click()
 await el('.guide-sheet').first().waitFor()
 await sweep('guide')
 await el('#home').click()
 await el('#last [data-id]').first().click()
 await el('#executeMission').waitFor()
 const bad=checks.filter(x=>x.root>0||x.body>0||x.overlap||x.overflow.length)
 console.log({checked:checks.length,failures:bad.length,errors,perf},bad.slice(0,4))
 assert.equal(bad.length,0)
 assert.deepEqual(errors,[])
}finally{
 fs.writeFileSync(path.join(out,'ui.json'),JSON.stringify({errors,checks,perf},null,2))
 await snap('last').catch(()=>{})
 await browser.close();app.server.close()
}
