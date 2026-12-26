import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import {fileURLToPath,pathToFileURL} from 'node:url'
import {safeCleanup} from '../core/runtime/project-store.js'
import {stagePortableDemo} from '../scripts/stage-portable-demo.mjs'

const root=fileURLToPath(new URL('../',import.meta.url))
const demoPath=path.join('examples','circuilab-kicad-demo')
const boards=[['circuilab-demo-ok.kicad_pcb',0.20,'pass'],['circuilab-demo-narrow.kicad_pcb',0.10,'fail']]
const names=['README.md',...boards.flatMap(([name])=>[name,name.replace('kicad_pcb','kicad_pro')])].sort()

function temp(t){
  // Windows may put the system temp directory under AppData, outside allowed project roots.
  const parent=path.join(root,'tmp')
  fs.mkdirSync(parent,{recursive:true})
  const dir=fs.mkdtempSync(path.join(parent,'circuilab-demo-'))
  t.after(()=>safeCleanup(dir))
  return dir
}

test('portable staging copies only the public demo files and rejects a missing board',t=>{
  const dir=temp(t),source=path.join(dir,demoPath)
  fs.cpSync(path.join(root,demoPath),source,{recursive:true})
  fs.writeFileSync(path.join(source,'unrelated.kicad_pcb'),'not part of the tutorial')
  const out=stagePortableDemo(dir,path.join(dir,'packed'))
  assert.deepEqual(fs.readdirSync(out).sort(),names)
  fs.writeFileSync(path.join(out,'old-note.txt'),'should not ship')
  assert.throws(()=>stagePortableDemo(dir,path.join(dir,'packed')),/old-note/)
  fs.unlinkSync(path.join(source,boards[1][0]))
  assert.throws(()=>stagePortableDemo(dir,path.join(dir,'incomplete')),/circuilab-demo-narrow/)
})

test('portable demo: open both boards, compare local DFM and export the report without a model',async t=>{
  const dir=temp(t)
  // In Windows CI read the actual desktop:pack output: never silently fall back to source.
  const packed=process.env.CIRCUILAB_TEST_PACKED_DEMO==='1'
  const portableRoot=packed
    ?path.join(root,'dist',fs.readFileSync(path.join(root,'dist','active.txt'),'utf8').trim())
    :path.join(dir,'portable')
  const folder=packed?path.join(portableRoot,demoPath):stagePortableDemo(root,portableRoot)
  const appRoot=packed?path.join(portableRoot,'resources','app'):root
  const {startServer}=await import(pathToFileURL(path.join(appRoot,'server','index.js')).href)
  assert.deepEqual(fs.readdirSync(folder).sort(),names)
  for(const name of names)assert.deepEqual(fs.readFileSync(path.join(folder,name)),fs.readFileSync(path.join(root,demoPath,name)))
  const {server,url}=await startServer({dataDir:path.join(dir,'data'),projectsRoot:path.join(dir,'projects'),headless:true})
  try{
    async function post(route,body){
      const res=await fetch(url+'/api/'+route,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)})
      const data=await res.json()
      assert.equal(res.status,200,data.error||route)
      return data
    }
    for(const [name,width,status] of boards){
      const text=fs.readFileSync(path.join(folder,name),'utf8')
      const board=await post('boards/open',{name,text})
      assert.equal(board.tracks.length,1)
      assert.equal(board.tracks[0].net,'DEMO_NET')
      const route='projects/'+board.projectId+'/'
      const {verification,revision,...dfm}=await post(route+'dfm',{})
      assert.equal(revision,0)
      assert.equal(verification.manufacturing.status,dfm.passed?'passed':'failed')
      const line=dfm.checks.find(check=>check.id==='traceWidth')
      assert.equal(line.value,width)
      assert.equal(line.status,status)
      const scan=await post('mentor/inspect',{projectId:board.projectId})
      assert.equal(scan.findings.length,status==='pass'?0:1)
      if(status==='fail'){
        const projectId=board.projectId
        const preview=await post('mentor/preview',{projectId,sourceHash:scan.sourceHash,findingId:scan.findings[0].id})
        const revision=await post('mentor/apply',{projectId,previewId:preview.previewId})
        assert.equal(revision.status,'pending')
        const report=await post('mentor/report',{projectId,revisionId:revision.revisionId})
        assert.equal(report.local.after.minWidth,.15)
        assert.equal(report.native,null)
        assert.notEqual(report.hash,report.sourceHash)
      }
      const pack=await post(route+'export',{includeNativeGerber:false,includeStep3D:false})
      assert.deepEqual(JSON.parse(fs.readFileSync(path.join(pack.exportDir,'DFM_Report.json'))),dfm)
      assert.equal(fs.readFileSync(path.join(folder,name),'utf8'),text)
    }
  }finally{
    server.closeAllConnections()
    await new Promise(resolve=>server.close(resolve))
  }
})
