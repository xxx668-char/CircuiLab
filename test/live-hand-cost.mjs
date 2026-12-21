// Validate already completed, isolated native tasks. No model or EDA writes.
// node test/live-hand-cost.mjs <directory-name-under-tmp>
import fs from 'node:fs'
import path from 'node:path'
import assert from 'node:assert/strict'
import {chromium} from 'playwright-core'
import {safeCleanup} from '../core/runtime/project-store.js'
const packed=process.env.CIRCUILAB_PACKED_WEB==='1'
const {startServer}=await import(packed?'../dist/'+fs.readFileSync('dist/active.txt','utf8').trim()+'/resources/app/server/index.js':'../server/index.js')
const run=process.argv[2]
assert.match(run,/^[a-zA-Z0-9_-]+$/)
const source=fs.realpathSync(path.resolve('tmp',run))
assert.equal(path.dirname(source),fs.realpathSync('tmp'))
const job=JSON.parse(fs.readFileSync(path.join(source,'tasks.json'))).find(t=>t.status==='completed'&&t.result?.report?.preflight)
assert.ok(job?.result.verified)
assert.equal(path.dirname(fs.realpathSync(job.workspaceDir)),fs.realpathSync(path.join(source,'projects')))
const dataDir=fs.mkdtempSync(path.resolve('tmp/hand-test-'))
const projectsRoot=path.join(dataDir,'projects')
const previous=job.workspaceDir
const workspace=path.join(projectsRoot,path.basename(previous))
fs.cpSync(previous,workspace,{recursive:true})
const relocate=v=>typeof v==='string'&&v.startsWith(previous)?workspace+v.slice(previous.length):v
fs.writeFileSync(path.join(dataDir,'tasks.json'),JSON.stringify([job],(_,v)=>relocate(v)))
const {url,server}=await startServer({dataDir,projectsRoot,headless:true})
let browser
try{
  browser=await chromium.launch({channel:'chrome',headless:true,env:{...process.env,LOCALAPPDATA:dataDir,APPDATA:dataDir,TMP:dataDir,TEMP:dataDir}})
  const page=await browser.newPage({viewport:{width:1440,height:900}})
  page.setDefaultTimeout(10000)
  const errors=[]
  page.on('pageerror',e=>errors.push(e.message))
  await page.goto(url)
  await page.locator('#homeQueue > summary').click()
  await page.locator('#dock [data-id="'+job.id+'"] [data-jump]').click()
  const view=page.locator('#stream [data-budget]').first()
  const req=page.waitForResponse(r=>r.url().endsWith('/hand-cost'))
  await view.click()
  const response=await req
  const data=await response.json()
  assert.equal(response.status(),200,data.error)
  const {work}=job.result.report.preflight
  for(const r of data.rows){
    assert.equal(r.count,work.parts*5)
    assert.equal(r.through,work.through*5)
    assert.equal(r.smd,work.smd*5)
    assert.equal(r.totalFen,null)
  }
  assert.deepEqual(data.ranking,[])
  const dialog=page.locator('dialog.hand-cost')
  await dialog.waitFor()
  await dialog.screenshot({path:path.join(source,'hand-review.png')})
  for(const width of [1440,1024,760]){
    await page.setViewportSize({width,height:850})
    assert.equal(await dialog.evaluate(e=>e.scrollWidth-e.clientWidth),0)
  }
  await dialog.locator('[name=batch]').fill('10')
  await dialog.locator('[data-refresh]').click()
  await dialog.locator('h3').filter({hasText:'10 块'}).waitFor()
  await dialog.locator('[name=shipping]').fill('10')
  await dialog.locator('[type=submit]').click()
  await dialog.locator('article').filter({hasText:'¥10.00'}).first().waitFor()
  const download=page.waitForEvent('download')
  await dialog.locator('[data-save]').click()
  const saved=JSON.parse(fs.readFileSync(await (await download).path()))
  assert.equal(saved.result.rows[0].knownFen,1000)
  assert.equal(saved.result.rows[0].count,10*work.parts)
  assert.deepEqual(saved.result.ranking,[])
  await dialog.locator('[data-close]').click()
  const locate=page.locator('#stream [data-review-target]').first()
  await locate.evaluate(el=>el.closest('details').open=true)
  await locate.click()
  await page.locator('#pcbCanvas:visible').first().waitFor()
  assert.equal(await page.locator('#pcbCanvas').getAttribute('data-spotlight'),await locate.getAttribute('data-review-target'))
  const track=page.locator('#stream [data-review-target][data-index]:not([data-index=""])').first()
  if(await track.count()){
    await track.click()
    assert.equal(await page.locator('#pcbCanvas').getAttribute('data-spotlight'),await track.getAttribute('data-review-target'))
  }
  assert.deepEqual(errors,[])
  const file=path.join(workspace,'revisions','rev-'+String(job.revision).padStart(3,'0'),'board','sch','Schematic1','P1.esch2')
  fs.appendFileSync(file,' ')
  const stale=await fetch(url+'/api/tasks/'+job.id+'/hand-cost',{method:'POST',body:'{}',headers:{'Content-Type':'application/json'}})
  assert.equal(stale.status,409)
  console.log({packed,candidates:data.rows.length,parts:work.parts,through:work.through,smd:work.smd,errors,stale:stale.status})
}finally{
  await browser?.close()
  server.closeAllConnections()
  server.close()
  safeCleanup(dataDir)
}
