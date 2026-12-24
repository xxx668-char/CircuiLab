// Opt-in host helper for live-routing-handoff.mjs. No route stubs, scripted
// frames or direct API submissions. The live workstation sends both requests.
import assert from 'node:assert/strict'
import path from 'node:path'
import {chromium} from 'playwright-core'

export async function runCanvasHandoff({url,root,taskId,guide,editor}){
  const server=new URL(url)
  assert.ok(['127.0.0.1','localhost','[::1]'].includes(server.hostname))
  assert.match(taskId,/^[\w-]{6,64}$/)
  assert.equal(guide.revision,editor.revision)
  const via=guide.points.length===3
  assert.equal(guide.points.length,via?3:2)
  const [x,y]=guide.points[1]
  const browser=await chromium.launch({channel:'chrome',headless:true,
    env:{...process.env,TMP:root,TEMP:root,TMPDIR:root,APPDATA:root,LOCALAPPDATA:root},
    args:['--disable-crash-reporter','--no-first-run']})
  try{
    const page=await browser.newPage({viewport:{width:1920,height:1080},deviceScaleFactor:1,reducedMotion:'reduce'})
    const errors=[]
    page.on('pageerror',err=>errors.push(err.name))
    const panel=page.locator('#liveDesign')
    const control=name=>panel.locator('[data-route-'+name+']')
    const settle=()=>page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve()))))
    const screenshot=async name=>{
      await settle()
      // Limit evidence to the canvas. The sidebar contains local project paths.
      const unsafe=/(?:[a-z]:[\\/]|\\\\|sk-[\w.-]{6,}|bearer\s|api[_ -]?key|\.eprj\d|\.env\b)/i
      assert.equal(unsafe.test(await panel.innerText()),false,'画布包含未脱敏字段，停止截图')
      await panel.screenshot({path:path.join(root,name+'.png'),animations:'disabled'})
    }
    const post=async(name,button)=>{
      const endpoint=server.origin+'/api/tasks/'+taskId+'/'+name
      const [res]=await Promise.all([page.waitForResponse(r=>r.url()===endpoint&&r.request().method()==='POST',
        {timeout:90000}),control(button).click()])
      const body=await res.json()
      assert.equal(res.status(),name==='routing-editor'?200:202,body.code||name)
      return {body,sent:res.request().postDataJSON()}
    }
    await page.goto(url,{waitUntil:'domcontentloaded'})
    await page.locator('#homeQueue > summary').click()
    await page.locator('#dock [data-id="'+taskId+'"] [data-jump]').click()
    await control('from').waitFor()
    assert.equal(await panel.getAttribute('data-job'),taskId)
    assert.equal(await panel.getAttribute('data-medium'),'pcb')
    await page.keyboard.press('w')
    await control('from').selectOption(guide.from)
    await control('to').selectOption(guide.to)
    // Compute targets independently from the transformed paper. The viewport
    // bitmap should stay the same size even when we zoom in by 7.45x.
    const canvas=panel.locator('canvas')
    const [cw,ch]=await canvas.evaluate(c=>[c.width,c.height])
    const project=async(u,v)=>{
      const {x:left,y:top,width,height}=await panel.locator('.paper').boundingBox()
      const k=Math.min(1660*width/1800/editor.width,1010*height/1170/editor.height)
      return [left+width/2+u*k,top+height/2-v*k]
    }
    // Pan using the real pointer, then zoom around the centred escape point.
    const focus=async (u,v)=>{
      const [cx,cy]=await project(0,0)
      const [tx,ty]=await project(u,v)
      await page.mouse.move(cx,cy)
      await page.mouse.down({button:'right'})
      await page.mouse.move(2*cx-tx,2*cy-ty,{steps:4})
      await page.mouse.up({button:'right'})
      await settle()
      for(let i=0;i<9;i++)await panel.locator('[data-plus]').click()
      await settle()
    }
    await focus(x,y)
    assert.deepEqual(await canvas.evaluate(c=>[c.width,c.height]),[cw,ch])
    if(via){
      await page.mouse.move(...await project(x,y))
      await page.keyboard.press('v')
      assert.equal(await control('start-layer').textContent(),'底层')
    }else await page.mouse.click(...await project(x,y))
    const z=guide.zone
    // A valid corridor can be far from the source pad. Recenter before
    // pressing B so the drag lands on the board, never outside the viewport.
    const rect=await canvas.boundingBox()
    const visible=([u,v])=>u>rect.x+20&&u<rect.x+rect.width-20&&v>rect.y+60&&v<rect.y+rect.height-20
    if(!visible(await project(z.x1,z.y1))||!visible(await project(z.x2,z.y2))){
      await panel.locator('[data-fit]').click()
      await settle()
      await focus((z.x1+z.x2)/2,(z.y1+z.y2)/2)
    }
    await page.keyboard.press('b')
    await control('mode').waitFor()
    assert.equal(await control('mode').inputValue(),z.mode)
    await control('layer').selectOption(String(z.layer))
    await page.mouse.move(...await project(z.x1,z.y1))
    await page.mouse.down()
    await page.mouse.move(...await project(z.x2,z.y2),{steps:6})
    await page.mouse.up()
    const {body:preview,sent}=await post('routing-editor','check')
    assert.equal(preview.ok,true,preview.message)
    assert.equal(sent.revision,guide.revision)
    assert.equal(sent.from,guide.from)
    assert.equal(sent.to,guide.to)
    assert.deepEqual(sent.points,guide.points)
    assert.equal(sent.zone.mode,z.mode)
    assert.equal(sent.zone.layer,z.layer)
    // The editor snaps the box to its 0.05 mm pointer grid.
    for(const k of ['x1','x2','y1','y2'])assert.ok(Math.abs(sent.zone[k]-z[k])<=.035,k+' snapped outside tolerance')
    assert.equal(preview.paths.filter(p=>p.manual&&p.locked).length,1)
    assert.equal(preview.vias.filter(p=>p.manual&&p.locked).length,via?1:0)
    assert.ok(preview.paths.some(p=>!p.manual&&p.locked))
    await panel.locator('[data-route-status][data-level=ok]').waitFor()
    await screenshot('canvas-01-branch')
    await panel.locator('[data-fit]').click()
    await settle()
    const bottom=await project(0,-editor.height/2)
    assert.ok(bottom[1]<(await panel.locator('.route-dock').boundingBox()).y,'布线工具挡住了板边')
    await screenshot('canvas-02-preview')
    const {body:job,sent:request}=await post('resume-routing','handoff')
    assert.deepEqual(request.guide,sent)
    assert.equal(request.live,true)
    assert.equal(job.resumedFrom,taskId)
    await page.waitForFunction(id=>{
      const panel=document.querySelector('#liveDesign')
      return panel.dataset.job===id&&panel.dataset.medium==='pcb'&&!panel.hidden&&
        /试走|整理走线|复核几何与网络/.test(panel.querySelector('figcaption').textContent)
    },job.id,{timeout:180000})
    await screenshot('canvas-03-routing')
    assert.deepEqual(errors,[])
    return job
  }finally{await browser.close()}
}
