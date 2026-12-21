// Optional browser gesture test. Uses a synthetic checkpoint, not JLCEDA or
// a replay of the autorouter. Run with node --test test/routing-editor-ui.mjs.
import test from 'node:test'
import assert from 'node:assert/strict'
import {chromium} from 'playwright-core'
import fs from 'node:fs'
import path from 'node:path'
import {safeCleanup} from '../core/runtime/project-store.js'

test('live editor · pause, draw, switch layers, checkpoint isolation and return to AI',{timeout:45000},async t=>{
  fs.mkdirSync('tmp',{recursive:true})
  const temp=fs.mkdtempSync(path.resolve('tmp/route-ui-'))
  const browser=await chromium.launch({channel:'chrome',headless:true,env:{...process.env,LOCALAPPDATA:temp,
    APPDATA:temp,TMP:temp,TEMP:temp},args:['--disable-crash-reporter','--no-first-run']})
  t.after(async()=>{try{await browser.close()}finally{safeCleanup(temp)}})
  const page=await browser.newPage({viewport:{width:1120,height:720},reducedMotion:'reduce'})
  const errors=[]
  page.on('pageerror',e=>errors.push(e.message))
  const panel=fs.readFileSync('web/index.html','utf8').match(/<figure id="liveDesign"[\s\S]*?<\/figure>/)[0]
  const files=['/js/placement-draft.js','/js/drawing.js','/js/routing-editor.js','/js/viewport.js','/style.css','/routing-editor.css']
  await page.route('**/*',route=>{
    const file=new URL(route.request().url()).pathname
    if(file==='/')return route.fulfill({contentType:'text/html; charset=UTF-8',body:'<!doctype html><link rel="stylesheet" href="/style.css"><link rel="stylesheet" href="/routing-editor.css"><section data-view="workbench" style="position:absolute;inset:0;container-type:inline-size">'+panel+'</section>'})
    if(files.includes(file))return route.fulfill({path:'web'+file})
    return route.abort()
  })
  async function initialize(){
    await page.goto('https://local.invalid/')
    await page.evaluate(async()=>{
      const {createDrawing}=await import('/js/drawing.js')
      const pads=[[-6,0,'N'],[6,0,'N'],[3,2,'N'],[3,-2,'OTHER']].map(([x,y,net],i)=>({
        id:'P'+i,ref:'R'+i,x,y,w:.8,h:.8,net,layer:1,through:i===1,unavailable:i===2
      }))
      const board={parts:pads.map(({ref,x,y})=>({ref,x,y,rotation:0})),pads,width:20,height:10,revision:'rev-A',remainingNets:['N'],paths:[],vias:[]}
      const task={mode:'design',status:'running',canPause:true,id:'test-A'}
      const frame={type:'frame',geometry:{width:20,height:10,pads:[],paths:[],vias:[]},sequence:4,caption:'new'}
      window.sent=[]
      window.resumeCount=0
      const api=async(path,body)=>{
        if(path.endsWith('/routing-editor')){
          if(!body)return board
          if(body.moves){window.poses=body.moves;return {ok:true,message:'布局预检通过'}}
          sent.push(body)
          if(window.refuse)return {ok:false,message:'挡在前方',x:2,y:0}
          const manual=body.points.at(-1)[0]===6
          const bypass=body.zone?.mode==='prefer'
          return {ok:true,met:!bypass,message:bypass?'已绕行 · 测试通道被占用':'检查通过',
            paths:[{a:[-4,0],b:[6,0],width:.2,layer:2,manual}],vias:[]}
        }
        if(path.endsWith('/resume-routing')){
          window.resumeCount++
          window.received=body.guide
          return {...task,id:'test-B',resumedFrom:'test-A'}
        }
        return {}
      }
      const drawing=createDrawing(document.querySelector('#liveDesign'),{
        api,onPaused:()=>drawing.show({...task,status:'paused',routingSeal:'seal-A'}),
        onHandoff:job=>{drawing.receive(job.id,frame);drawing.show(job)}
      })
      window.failed=id=>drawing.show({...task,id,status:'failed',routingSeal:'seal-A'})
      drawing.receive(task.id,frame)
      drawing.receive(task.id,{...frame,sequence:2,caption:'old'})
      drawing.show(task)
    })
  }
  const $=s=>page.locator('#liveDesign '+s)
  const at=async(x,y)=>{
    const r=await $('.paper').boundingBox()
    const k=Math.min(83*r.width/1800,101*r.height/1170)
    return [r.x+r.width/2+k*x,r.y+r.height/2-k*y]
  }
  await initialize()
  assert.match(await $('figcaption').textContent(),/new/)
  await $('[data-takeover]').click()
  await $('[data-route-editor] .route-pins').waitFor()
  assert.equal(await $('[data-route-from] option').count(),3)
  await $('[data-arrange]').click()
  await page.mouse.move(...await at(-6,0))
  await page.mouse.down()
  await page.mouse.move(...await at(-5,1),{steps:4})
  await page.mouse.up()
  await page.keyboard.press('r')
  await $('[data-route-check]').click()
  await page.waitForFunction(()=>window.poses)
  assert.deepEqual(await page.evaluate(()=>window.poses),[{ref:'R0',x:-5,y:1,rotation:90}])
  await $('[data-reset-part]').click()
  await $('[data-arrange]').click()
  await page.keyboard.press('w')
  await page.mouse.click(...await at(-6,0))
  assert.equal(await $('[data-route-from]').inputValue(),'P0')
  assert.equal(await $('[data-route-to]').inputValue(),'P1')
  await page.mouse.move(...await at(-4,0))
  await page.keyboard.press('v')
  assert.equal(await $('[data-route-start-layer]').textContent(),'底层')
  await page.keyboard.press('Backspace')
  assert.equal(await $('[data-route-start-layer]').textContent(),'顶层')
  await page.mouse.click(...await at(-4,0))
  await $('[data-route-via]').click()
  await page.keyboard.press('b')
  assert.equal(await $('[data-route-mode]').inputValue(),'must')
  await $('[data-route-layer]').selectOption('2')
  await page.mouse.move(...await at(-2,-1))
  await page.mouse.down()
  await page.mouse.move(...await at(2,1))
  await page.mouse.up()
  await page.evaluate(()=>{window.refuse=true})
  await $('[data-route-handoff]').click()
  await $('[data-route-status][data-level=error]').waitFor()
  assert.equal(await page.evaluate(()=>window.resumeCount),0)
  const draft=await page.evaluate(()=>sent.at(-1))
  assert.deepEqual(draft.points,[[-6,0,1],[-4,0,1],[-4,0,2]])
  assert.deepEqual(draft.zone,{x1:-2,x2:2,y1:-1,y2:1,mode:'must',layer:2})
  await page.evaluate(()=>{window.refuse=false})
  await $('[data-route-mode]').selectOption('prefer')
  await $('[data-route-check]').click()
  await $('[data-route-status][data-level=warning]').filter({hasText:'已绕行'}).waitFor()
  await page.waitForFunction(()=>{
    const c=document.querySelector('#liveDesign canvas')
    const r=document.querySelector('#liveDesign .paper').getBoundingClientRect()
    const rect=c.getBoundingClientRect()
    const px=Math.min(83*r.width/1800,101*r.height/1170)
    const x=(r.left+r.width/2+2.25*px-rect.left)*c.width/rect.width
    const y=(r.top+r.height/2-rect.top)*c.height/rect.height
    const row=c.getContext('2d').getImageData(x,y,Math.floor(px*c.width/rect.width),1).data
    return row.some((v,i)=>i%4===0&&v===255&&row[i+1]===191&&row[i+2]===86)
  })
  await $('[data-route-mode]').selectOption('avoid')
  await $('[data-route-status][data-level=draft]').waitFor()
  await $('[data-route-mode]').selectOption('must')
  await $('[data-route-check]').click()
  await $('[data-route-status][data-level=ok]').filter({hasText:'AI 试走'}).waitFor()
  await initialize()
  await page.evaluate(()=>failed('test-C'))
  await $('.route-pins').waitFor()
  assert.equal(await $('[data-route-from]').inputValue(),'')
  await page.evaluate(()=>failed('test-A'))
  await $('.route-pins').waitFor()
  assert.equal(await $('[data-route-from]').inputValue(),'P0')
  assert.equal(await $('[data-route-mode]').inputValue(),'must')
  for(const width of [1120,640,435,335]){
    await page.setViewportSize({width,height:720})
    assert.ok(await page.evaluate(()=>[...document.querySelectorAll('.route-pins,.route-dock,.zoom-drawing')].every(el=>{
      const rect=el.getBoundingClientRect()
      return rect.x>=0&&rect.right<=innerWidth+1&&el.scrollWidth<=el.clientWidth+1
    })),String(width))
  }
  await page.setViewportSize({width:1120,height:720})
  await $('[data-plus]').click()
  await page.waitForFunction(()=>document.querySelector('[data-fit]').textContent==='125%')
  await page.mouse.click(...await at(6,0))
  await $('[data-route-status]').filter({hasText:'已接到目标'}).waitFor()
  await $('[data-route-handoff]').click()
  await page.waitForFunction(()=>document.querySelector('#liveDesign').dataset.job==='test-B')
  assert.equal(await page.evaluate(()=>window.resumeCount),1)
  assert.deepEqual((await page.evaluate(()=>window.received)).points.at(-1),[6,0,2])
  assert.equal(await $('[data-fit]').textContent(),'125%')
  // The handoff may also consist of a zone alone. No confirmed points from
  // the previous branch or stale result should be reused by the new task.
  await page.evaluate(()=>failed('test-B'))
  await $('.route-pins').waitFor()
  await $('[data-route-from]').selectOption('P0')
  await $('[data-route-zone]').click()
  await page.mouse.move(...await at(-2,-1))
  await page.mouse.down()
  await page.mouse.move(...await at(2,1))
  await page.mouse.up()
  await $('[data-route-check]').click()
  await $('[data-route-status][data-level=ok]').waitFor()
  assert.equal((await page.evaluate(()=>sent.at(-1))).points.length,1)
  await page.keyboard.press('Escape')
  assert.equal(await $('[data-route-from]').inputValue(),'')
  assert.equal(await $('[data-route-handoff]').isDisabled(),true)
  assert.deepEqual(errors,[])
})
