// Opt in explicitly. Uses the local CLI account and JLCEDA catalog, no user files.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import {setTimeout as wait} from 'node:timers/promises'
import {chromium} from 'playwright-core'
import {startServer} from '../server/index.js'
import {providers} from '../core/llm/client.js'
import {redact,workspaceFile} from '../core/runtime/project-store.js'
import {copyVerifiedTransfer} from './host-sealed-design.mjs'
const [provider,prompt,modelName]=process.argv.slice(2)
const repeat=provider==='--same-netlist'
const manual=provider==='--local-spec'
assert.ok(manual?/^[a-z0-9-]+\.json$/i.test(prompt):repeat?/^run-[a-z0-9]+$/i.test(prompt):['codex-cli','agy-cli'].includes(provider)&&prompt?.length>10,'指定官方 CLI 和新的设计需求，或使用 --same-netlist 和本次测试编号，或 --local-spec 和 tmp 下的规格文件名')
const spec=manual?JSON.parse(fs.readFileSync(workspaceFile(path.resolve('tmp'),prompt),'utf8')):null
if(manual)assert.ok(spec.prompt&&spec.design?.parts?.length)
const model=repeat||manual?null:modelName||providers().find(p=>p.id===provider).model
const base=path.resolve('tmp/real-design')
fs.mkdirSync(base,{recursive:true})
const dataDir=fs.mkdtempSync(path.join(base,'run-'))
process.env.TEMP=process.env.TMP=process.env.TMPDIR=dataDir
const {parent,sourceSchematic,checkSource}=repeat?copyVerifiedTransfer(dataDir,prompt):{}
const {url,server}=await startServer({dataDir,projectsRoot:path.join(dataDir,'projects'),headless:true})
const errors=[],record={provider,model,errors,frames:[],status:'pending'}
const browser=await chromium.launch({channel:'chrome',headless:true,env:{...process.env,LOCALAPPDATA:dataDir,APPDATA:dataDir},args:['--disable-crash-reporter','--no-first-run']})
try{
  const page=await browser.newPage({viewport:{width:1600,height:1000}})
  page.on('pageerror',e=>errors.push(redact(e.message)))
  const api=async(route,data)=>{
    const res=await fetch(url+'/api/'+route,data?{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(data)}:{})
    const row=await res.json()
    if(!res.ok)throw Error(redact(row.error||'HTTP '+res.status))
    return row
  }
  let job
  if(repeat){
    const policy=process.env.CIRCUILAB_LAYOUT_POLICY
    if(policy)await page.route('**/resume-layout',route=>route.continue({
      postData:JSON.stringify({...route.request().postDataJSON(),layoutPolicy:policy})
    }))
    await page.goto(url)
    await page.locator('#homeQueue > summary').click()
    await page.locator('#dock [data-id="'+parent.id+'"] [data-jump]').click()
    const resumed=page.waitForResponse(r=>r.url().endsWith('/'+parent.id+'/resume-layout')&&r.request().method()==='POST')
    await page.locator('#stream [data-resume-layout="'+parent.id+'"]').click()
    const response=await resumed
    assert.equal(response.status(),202)
    job=await response.json()
  }else if(!manual&&process.env.CIRCUILAB_HOME_ACCEPTANCE==='1'){
    const res=await fetch(url+'/api/providers/store',{method:'PUT',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({profiles:[{id:'host-test',label:'本机 CLI',provider,model,active:true,group:'cli-account'}]})})
    assert.ok(res.ok)
    await page.goto(url)
    await page.locator('#launchComposer .service').selectOption('host-test')
    await page.locator('#launchInput').fill(prompt)
    const plan=page.waitForRequest(r=>r.url().endsWith('/api/assistant/plans')&&r.method()==='POST')
    await page.locator('#launchComposer .run').click()
    assert.equal((await plan).postDataJSON().reasoningEffort,'auto')
    await page.locator('.board-plan').waitFor({timeout:610000})
    assert.equal(await page.locator('.execute-plan').count(),1,await page.locator('.board-plan').innerText())
    const response=page.waitForResponse(r=>r.url().endsWith('/api/assistant/execute')&&r.request().method()==='POST')
    await page.locator('.execute-plan').click()
    const submitted=await response
    job=await submitted.json()
    assert.equal(submitted.status(),202,job.error)
    assert.ok(submitted.request().postDataJSON().digest)
  }else{
    const input=manual?{prompt:spec.prompt,componentPlan:spec.design}:{provider,model,reasoningEffort:'auto',prompt}
    job=await api('tasks',{mode:'design',...input,target:'jlc',layers:4,requireApproval:false,
      layoutPolicy:process.env.CIRCUILAB_LAYOUT_POLICY||'balanced',webResearch:!manual})
    await page.goto(url)
    await page.locator('#homeQueue > summary').click()
    await page.locator('#dock [data-id="'+job.id+'"] [data-jump]').click()
  }
  console.log('real job',provider,model,path.relative(process.cwd(),dataDir))
  const live=page.locator('#liveDesign')
  await live.evaluate(panel=>{
    window.shownNets=new Set()
    window.candidateNets=new Map()
    new MutationObserver(()=>{
      if(!panel.hidden&&panel.dataset.medium==='pcb'&&panel.dataset.activeNet){
        window.shownNets.add(panel.dataset.activeNet)
        const id=panel.dataset.candidate||'single'
        if(!window.candidateNets.has(id))window.candidateNets.set(id,new Set())
        window.candidateNets.get(id).add(panel.dataset.activeNet)
      }
    }).observe(panel,{attributes:true,attributeFilter:['data-active-net']})
  })
  const end=Date.now()+1200000
  let last='',frame,photo=0,stage=''
  while(Date.now()<end){
    const task=await api('tasks/'+job.id)
    const step=task.steps.findLast(s=>s.status==='active'||s.status==='retry')?.label??task.steps.findLast(s=>s.status==='done')?.label
    if(last!==step){last=step;console.log(task.progress,step)}
    const f=await api('tasks/'+job.id+'/frame')
    if(f.sequence&&f.sequence!==frame){
      frame=f.sequence
      record.frames.push({frame,candidate:f.candidateId,caption:f.caption,paths:f.geometry?.paths.length,vias:f.geometry?.vias.length,net:f.geometry?.activeNet})
      const kind=f.svg?'sch':f.geometry?.paths.length?'pcb':'placement'
      if(kind!==stage&&await live.isVisible()){
        stage=kind
        await live.screenshot({path:path.join(dataDir,++photo+'-'+kind+'.png'),timeout:4000}).catch(()=>{})
      }
    }
    if(['completed','cancelled','failed','awaiting_approval'].includes(task.status)){
      const saved=JSON.parse(fs.readFileSync(path.join(dataDir,'tasks.json'))).find(row=>row.id===job.id)
      const g=saved?.result?.report
      Object.assign(record,{modelSends:task.modelSends,status:task.status,parts:task.plan?.catalogPreview?.length,error:task.error,
        guidance:task.plan?.guidance,comparison:task.comparison,needsReview:task.plan?.pinReview?.needsReview,
        readback:g?.readback,layers:g?.layers,drc:g?.drcCount,ratlines:g?.ratlineCount,opens:g?.geometry?.opens,
        routes:repeat?[]:task.plan?.routes?.map(({model,provider})=>({provider,model})),sha256:g?.pcbHash,schHash:g?.schHash,
        erc:g?.ercErrorCount,ercWarnings:g?.ercWarningCount,length:g?.geometry?.signal?.lengthMm,vias:g?.geometry?.vias,
        placement:g?.geometry?.placement,warnings:g?.geometry?.review?.warnings,
        signal:g?.geometry?.signal, rails:g?.geometry?.review?.nets?.filter(n=>/^(GND|VBUS|3V3|3V3_A)$/.test(n.net))})
      if(task.status!=='completed')throw Error(task.error||task.status)
      assert.ok(task.result?.verified&&record.readback&&record.layers===Number(process.env.CIRCUILAB_EXPECT_LAYERS||4)&&(repeat?g.resumedFromRevision===1:
        manual?record.routes?.length===0&&record.guidance?.deliveries.length===0:record.routes?.some(r=>r.provider===provider)))
      if(process.env.CIRCUILAB_LAYOUT_POLICY==='compare'){
        assert.ok(record.comparison?.selected)
        assert.equal(record.comparison.results.find(r=>r.id===record.comparison.selected&&r.passed)?.sha,record.sha256)
      }
      if(repeat){assert.equal(record.schHash,sourceSchematic);checkSource()}
      assert.deepEqual([record.erc,record.drc,record.ratlines,record.opens],[0,0,0,0])
      const area=page.locator('#stage3d')
      await area.waitFor({timeout:20000})
      await area.locator('canvas:visible').first().waitFor({timeout:20000})
      for(const evidence of ['原生 DRC · 通过','工程回读 · 通过','3D 预览 · 已显示']){
        await page.locator('#stream .stage-timeline li.is-done').filter({hasText:evidence}).waitFor({timeout:20000})
      }
      const history=page.locator('#stream [data-history="'+job.id+'"]')
      const mutations=[]
      const onRequest=req=>{if(req.method()!=='GET'&&req.url().includes('/api/'))mutations.push(req.method())}
      page.on('request',onRequest)
      await history.locator('[data-log-mode="1"]').click()
      const seq=task.activity.seq
      await history.locator('[data-log-seq="'+seq+'"]').waitFor({state:'attached'})
      const ids=await history.locator('[data-log-seq]').evaluateAll(rows=>rows.map(r=>Number(r.dataset.logSeq)))
      assert.deepEqual(ids,Array.from({length:seq},(_,i)=>i+1))
      await history.locator('[data-log-mode="0"]').click()
      assert.ok(await area.isVisible())
      page.off('request',onRequest)
      assert.deepEqual(mutations,[])
      record.historyRows=seq
      record.statusBadges=true
      await wait(800)
      await area.screenshot({path:path.join(dataDir,'3d.png')})
      await page.locator('#pcbTab').click()
      await page.locator('#pcbCanvas').screenshot({path:path.join(dataDir,'pcb.png')})
      record.view3d=true
      record.canvasNets=await page.evaluate(()=>[...window.shownNets])
      record.byCandidate=await page.evaluate(()=>Object.fromEntries([...window.candidateNets].map(([id,nets])=>[id,[...nets]])))
      assert.ok(record.canvasNets.length>=2,'实际画布没有显示多个网络')
      const routed=g.geometry.review.nets.filter(n=>n.segments>0).map(n=>n.net)
      const visible=record.byCandidate[record.comparison?.selected??'single']||[]
      record.missingCanvasNets=routed.filter(n=>!visible.includes(n))
      assert.deepEqual(record.missingCanvasNets,[],'有已布线网络未在主画布高亮')
      assert.ok(record.frames.some(x=>x.paths>0)&&record.frames.some(x=>x.paths===0))
      assert.ok(repeat||record.frames.some(x=>x.paths==null))
      assert.ok(new Set(record.frames.filter(x=>x.net).map(x=>x.net)).size>=2)
      if(repeat&&process.env.CIRCUILAB_TEST_ADOPT==='1'){
        const alt=record.comparison.results.find(r=>r.id!==record.comparison.selected&&r.passed&&r.sha!==g.pcbHash)
        assert.ok(alt,'需要至少两个通过的候选')
        const endpoint='tasks/'+job.id+'/candidate/'+alt.id
        const input={revision:task.revision,sha:alt.sha,before:g.pcbHash}
        await assert.rejects(api(endpoint,{...input,sha:'stale'}))
        const adopted=await api(endpoint,input)
        assert.equal(adopted.artifact.sha256,alt.sha)
        assert.equal(adopted.revision,task.revision+1)
        assert.ok(adopted.board.proof.verified)
        const review=adopted.board.deliveryReview
        assert.equal(review.pcbHash,alt.sha)
        assert.deepEqual(review.size,[alt.width,alt.height])
        assert.ok(!review.recovered&&review.status!=='stale')
        const projectRoute='projects/'+adopted.board.projectId+'/'
        const dfm=await api(projectRoute+'dfm',{})
        assert.deepEqual(dfm.review,review)
        const opts={revision:adopted.revision,pcbHash:alt.sha,includeNativeGerber:false,includeStep3D:false}
        await assert.rejects(api(projectRoute+'export',{...opts,pcbHash:g.pcbHash}),/已更新/)
        if(review.motor)await assert.rejects(api(projectRoute+'export',{...opts,includeNativeGerber:true}),/电机/)
        const pack=await api(projectRoute+'export',opts)
        const manifest=JSON.parse(fs.readFileSync(path.join(pack.exportDir,'manifest.json')))
        assert.deepEqual(manifest.review,review)
        record.adoptionReview=review
        await assert.rejects(api(endpoint,input))
        checkSource()
        record.adopted={id:alt.id,revision:adopted.revision,sha:alt.sha}
      }
      break
    }
    await wait(200)
  }
  assert.equal(record.status,'completed')
  assert.deepEqual(errors,[])
}finally{
  fs.writeFileSync(path.join(dataDir,'proof.json'),JSON.stringify(redact(record),null,2))
  console.log(JSON.stringify(redact({...record,guidance:record.guidance?.deliveries.length,placement:record.placement?.selected,frames:record.frames.length})))
  await browser.close()
  server.closeAllConnections()
  server.close()
}
