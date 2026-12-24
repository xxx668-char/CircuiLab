// Exercise restart without a task log on an isolated copy of a host comparison.
import fs from 'node:fs'
import path from 'node:path'
import assert from 'node:assert/strict'
import {chromium} from 'playwright-core'
import {startServer} from '../server/index.js'

const run=process.argv[2]
assert.match(run,/^run-[a-z0-9]+$/i)
const source=fs.realpathSync(path.join('tmp/real-design',run))
assert.equal(path.dirname(source),fs.realpathSync('tmp/real-design'))
const proof=JSON.parse(fs.readFileSync(path.join(source,'proof.json')))
const {selected,results}=proof.comparison
const chosen=results.find(row=>row.id===proof.adopted.id&&row.passed)
const initial=results.find(row=>row.id===selected&&row.passed)
assert.notEqual(chosen.sha,initial.sha)
const root=fs.mkdtempSync(path.resolve('tmp/rc2-history-'))
const task=JSON.parse(fs.readFileSync(path.join(source,'tasks.json'))).find(t=>t.result?.report?.comparison)
const projectsRoot=path.join(root,'projects'),workspaceDir=path.join(projectsRoot,'car')
const original=fs.realpathSync(task.workspaceDir)
assert.equal(path.dirname(original),path.join(source,'projects'))
fs.cpSync(original,workspaceDir,{recursive:true,filter:f=>!fs.lstatSync(f).isSymbolicLink()})
const projectId=task.projectId
const row={id:task.id,mode:'design',title:'四层控制板',status:'completed',workspaceDir,projectId,revision:task.revision,steps:[]}
fs.writeFileSync(path.join(root,'tasks.json'),JSON.stringify([row]))
const config={dataDir:root,projectsRoot,headless:true}
let running=await startServer(config)
const close=()=>new Promise(resolve=>{running.server.closeAllConnections();running.server.close(resolve)})
const api=async(route,body)=>{
  const res=await fetch(running.url+'/api/'+route,body?{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)}:{})
  const data=await res.json()
  assert.equal(res.ok,true,data.error)
  return data
}
const open=()=>api('boards/open',{projectId})
const route='projects/'+projectId+'/'
let browser
try{
  const current=await open()
  assert.equal(current.deliveryReview.pcbHash,chosen.sha)
  await close()
  fs.writeFileSync(path.join(root,'tasks.json'),'[]')
  running=await startServer(config)
  assert.equal((await api('boards/recent'))[0].id,projectId)
  assert.deepEqual((await open()).deliveryReview,current.deliveryReview)
  browser=await chromium.launch({channel:'chrome',headless:true,env:{...process.env,LOCALAPPDATA:root,APPDATA:root}})
  const page=await browser.newPage({viewport:{width:1440,height:900}})
  const errors=[]
  page.on('pageerror',e=>errors.push(e.message))
  async function check(candidate,revision){
    const board=await open()
    const review=board.deliveryReview
    assert.ok(board.proof.verified)
    assert.equal(board.revision,revision)
    assert.deepEqual(review.size,[candidate.width,candidate.height])
    assert.equal(review.pcbHash,candidate.sha)
    assert.equal(review.status,'preview')
    const pack=await api(route+'export',{revision,pcbHash:candidate.sha,includeNativeGerber:false,includeStep3D:false})
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(pack.exportDir,'manifest.json'))).review,review)
    await page.goto(running.url)
    const button=page.locator('[data-recent="'+projectId+'"]').first()
    await button.waitFor({state:'attached',timeout:8000})
    await button.evaluate(b=>b.closest('details')?.setAttribute('open',''))
    await button.click({timeout:5000})
    await page.locator('#deliveryBtn').click({timeout:5000})
    const badge=page.locator('#deliveryReview .revision-review')
    await badge.waitFor({timeout:7000})
    assert.ok((await badge.innerText()).includes(review.size.join(' × ')))
    assert.ok(await page.locator('#includeNativeGerber').isDisabled())
    await badge.screenshot({path:path.join(root,candidate.id+'-review.png')})
    console.log(JSON.stringify({candidate:candidate.id,revision,size:review.size,restored:!!review.recovered,verified:true,manifest:true,ui:true}))
  }
  await check(chosen,proof.adopted.revision)
  if(process.argv.includes('--rollback')){
    await api(route+'rollback',{targetRevision:'rev-'+String(task.revision).padStart(3,'0'),revision:proof.adopted.revision})
    await check(initial,proof.adopted.revision+1)
  }
  assert.deepEqual(errors,[])
  console.log('Evidence',path.relative(process.cwd(),root))
}finally{
  await browser?.close()
  await close()
}
