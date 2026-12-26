import path from 'node:path'
import fs from 'node:fs'
import assert from 'node:assert/strict'

// Exercise the extracted application itself, including the renderer and restart.
// This entry is only reached for a hidden packaged smoke test.
export async function mentorSmoke(web,root,phase){
  assert.ok(['first','restart'].includes(phase))
  const folder=path.join(root,'examples','circuilab-kicad-demo')
  const samples=['ok','narrow'].map(id=>path.join(folder,'circuilab-demo-'+id+'.kicad_pcb'))
  const result=await web.executeJavaScript('('+exercise+')('+JSON.stringify(samples)+','+JSON.stringify(phase)+')')
  for(const board of result.boards){
    const report=JSON.parse(fs.readFileSync(path.join(board.exportDir,'DFM_Report.json'),'utf8'))
    assert.equal(report.summary.minWidth,board.width)
    assert.equal(report.summary.fail,board.fail)
    delete board.exportDir
  }
  return result
}

async function exercise(files,phase){
  const post=async(route,body)=>{
    const res=await fetch('/api/'+route,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)})
    const data=await res.json()
    if(!res.ok)throw Error(data.error)
    return data
  }
  const wait=async selector=>{
    // A cold renderer under software CPU emulation may take much longer
    // than a hardware host. Only the hidden smoke harness gets this budget.
    const deadline=performance.now()+120000
    while(performance.now()<deadline){
      const el=document.querySelector(selector)
      if(el&&!el.disabled)return el
      await new Promise(r=>setTimeout(r,50))
    }
    throw Error('未找到 '+selector)
  }
  await wait('#runtime .row')
  const boards=[]
  if(phase==='first'){
    for(const file of files){
      const {projectId}=await post('boards/open',{path:file})
      const route='projects/'+projectId+'/'
      const {summary}=await post(route+'dfm',{})
      const {exportDir}=await post(route+'export',{includeNativeGerber:false,includeStep3D:false})
      boards.push({width:summary.minWidth,fail:summary.fail,exportDir})
    }
    const [first]=await (await fetch('/api/boards/recent')).json()
    const {findings,sourceHash}=await post('mentor/inspect',{projectId:first.id})
    const {previewId}=await post('mentor/preview',{projectId:first.id,findingId:findings[0].id,sourceHash})
    const rev=await post('mentor/apply',{projectId:first.id,previewId})
    const report=await post('mentor/report',{projectId:first.id,revisionId:rev.revisionId})
    return {boards,status:report.status,after:report.local.after.minWidth,hash:report.hash}
  }
  const [first]=await (await fetch('/api/boards/recent')).json()
  const selector='[data-recent="'+first.id+'"]'
  ;(await wait(selector)).click()
  ;(await wait('#revBar:not([hidden]) #mentorBtn')).click()
  ;(await wait('#mentorHistory')).click()
  await wait('#mentorStatus[data-status="pending"]')
  const {revisions}=await post('mentor/inspect',{projectId:first.id})
  const report=await post('mentor/report',{projectId:first.id,revisionId:revisions[0].revisionId})
  return {boards,revisions:revisions.length,after:report.local.after.minWidth,status:report.status,hash:report.hash}
}
