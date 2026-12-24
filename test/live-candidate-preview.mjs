// Read only the results of a completed host test. No model or EDA requests.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import {chromium} from 'playwright-core'
import {startServer} from '../server/index.js'
import {digest,member} from '../core/eda/auto-board/native.js'
import {verifyPhysicalPorts} from '../core/eda/auto-board/circuit-ir.js'
import {parseBoardText} from '../core/eda/board-loader.js'

const run=process.argv[2]
assert.match(run,/^run-[a-z0-9]+$/i)
const dataDir=fs.realpathSync(path.resolve('tmp/real-design',run))
assert.equal(path.dirname(dataDir),fs.realpathSync('tmp/real-design'))
const task=JSON.parse(fs.readFileSync(path.join(dataDir,'tasks.json'))).find(t=>t.status==='completed'&&t.result?.report?.comparison)
assert.ok(task?.result.verified)
const {results,selected,inputHash}=task.result.report.comparison
const proof=JSON.parse(fs.readFileSync(path.join(dataDir,'proof.json')))
const revision=path.join(task.workspaceDir,'revisions','rev-'+String(task.revision).padStart(3,'0'))
const design=JSON.parse(fs.readFileSync(path.join(revision,'agent','design.json')))
assert.ok(results.length<=6&&new Set(results.map(r=>r.id)).size<=3)
assert.equal(results.find(r=>r.id===selected&&r.passed)?.sha,task.result.report.pcbHash)
const projectsRoot=path.join(dataDir,'projects')
assert.equal(path.dirname(fs.realpathSync(task.workspaceDir)),fs.realpathSync(projectsRoot))
const {url,server}=await startServer({dataDir,projectsRoot,headless:true})
const browser=await chromium.launch({channel:'chrome',headless:true,env:{...process.env,LOCALAPPDATA:dataDir,APPDATA:dataDir}})
try{
  const page=await browser.newPage({viewport:{width:1440,height:900}})
  const errors=[],writes=[],verified=[]
  page.on('pageerror',e=>errors.push(e.message))
  await page.goto(url)
  await page.locator('#homeQueue > summary').click()
  await page.locator('#dock [data-id="'+task.id+'"] [data-jump]').click()
  await page.locator('#stream [data-candidate]').first().waitFor()
  page.on('request',req=>{if(req.method()!=='GET'&&req.url().includes('/api/'))writes.push(req.method())})
  for(const row of results.filter(r=>r.passed)){
    assert.equal(row.inputHash,inputHash)
    assert.deepEqual([row.erc,row.drcCount,row.ratlineCount,row.opens,row.readback],[0,0,0,0,true])
    const dir=path.join(revision,'candidates',row.id)
    const text=fs.readFileSync(path.join(dir,'board',member),'utf8')
    assert.equal(digest(text),row.sha)
    const report=JSON.parse(fs.readFileSync(path.join(dir,'agent','drc-report.json')))
    const routed=report.geometry.review.nets.filter(n=>n.segments>0).map(n=>n.net)
    assert.deepEqual(routed.filter(n=>!proof.byCandidate[row.id]?.includes(n)),[])
    const board=parseBoardText(text,member)
    if(process.argv.includes('--car')){
      const {catalog}=JSON.parse(fs.readFileSync(path.join(revision,'agent','layout-checkpoint','prepared.json')))
      verifyPhysicalPorts(design,catalog,'左右电机用两针端子，独立 SWD 和三针传感器接口',board)
    }
    for(const c of design.parts.filter(p=>p.part==='C165948'&&p.edge&&p.autoCoord&&p.autoRotation&&!p.keepRotation)){
      const pads=board.pads.filter(p=>p.ref===c.ref)
      const axis=['left','right'].includes(c.edge)?'x':'y'
      const inward=['left','top'].includes(c.edge)?1:-1
      const depth=n=>inward*pads.find(p=>String(p.num)===n)[axis]
      assert.ok(Math.min(depth('A5'),depth('B5'))>Math.max(depth('2'),depth('3')),row.id+' USB-C 朝向异常')
    }
    const response=page.waitForResponse(r=>r.url().endsWith('/candidate/'+row.id))
    await page.locator('#stream [data-candidate="'+row.id+'"]').click()
    assert.equal((await response).status(),200)
    const dialog=page.locator('.candidate-dialog')
    await dialog.locator('canvas:visible').first().waitFor()
    assert.ok((await dialog.innerText()).includes(row.sha.slice(0,12)))
    await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))))
    await dialog.screenshot({path:path.join(dataDir,row.id+'-3d.png')})
    await dialog.getByRole('button',{name:'关闭',exact:true}).click()
    verified.push(row.id)
  }
  assert.ok(verified.includes(selected))
  assert.deepEqual(errors,[])
  assert.deepEqual(writes,[])
  console.log({selected,verified,errors,writes})
}finally{
  await browser.close()
  server.closeAllConnections()
  server.close()
}
