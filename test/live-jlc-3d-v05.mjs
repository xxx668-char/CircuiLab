// Host-only. Explicit invocation required for the real catalog and headless JLCEDA.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import {randomUUID} from 'node:crypto'
import JSZip from 'jszip'
import {createWorkspace} from '../core/runtime/project-store.js'
import {lookupCatalog} from '../core/eda/jlc-bridge.js'
import {designBoardOnJlc} from '../core/eda/auto-board/index.js'
import {exportManufacturingPack} from '../core/eda/manufacture.js'
import {sha256} from '../core/eda/modular-edit.js'

const root=path.resolve('tmp/verify-v05')
fs.mkdirSync(root,{recursive:true})
const dataDir=fs.mkdtempSync(path.join(root,'live-'))
for(const key of ['TEMP','TMP','TMPDIR'])process.env[key]=dataDir
const workspace=createWorkspace(path.join(dataDir,'projects'),'RC export',randomUUID())
const signal=AbortSignal.timeout(900000)
const catalog=await lookupCatalog(['C21190','C14663'],{signal,dataDir})
const parts=['C21190','C14663'].map((part,i)=>{
  const device=catalog.find(c=>c.part===part)
  assert.equal(device?.pins.length,2,part)
  return {ref:i?'C1':'R1',part,x:0,y:i?-4:4,role:i?'100nF':'1k',nets:['SIG','GND']}
})
const design=await designBoardOnJlc({workspace,signal,prompt:{name:'RC',width:24,height:20,stitchGnd:true,parts},lookup:async()=>catalog})
assert.equal(design.backend,'JLCEDA')
assert.ok(design.passed&&design.board.tracks.length)
const {file,project}=design.artifact
const text=fs.readFileSync(file,'utf8'),projectHash=sha256(fs.readFileSync(project))
const bom=JSON.parse(fs.readFileSync(path.join(workspace,'agent','bom.json'),'utf8'))
const pack=await exportManufacturingPack({workspace,signal,dataDir,board:design.board,text,name:path.basename(file),
  projectDir:path.dirname(project),bom,includeNativeGerber:true,includeStep3D:true})
assert.equal(pack.nativeGerber,true,pack.nativeNote)
assert.equal(pack.step3D,true,pack.nativeNote)
assert.equal(sha256(fs.readFileSync(file)),sha256(text))
assert.equal(sha256(fs.readFileSync(project)),projectHash)
assert.equal(pack.exportDir,path.join(workspace,'exports',pack.packId))
const read=name=>fs.readFileSync(path.join(pack.exportDir,name))
const zip=await JSZip.loadAsync(read('Gerber_JLCEDA.zip'),{checkCRC32:true})
assert.deepEqual(pack.gerberFiles,Object.keys(zip.files).filter(k=>!zip.files[k].dir))
assert.ok(pack.gerberFiles.length>=4)
const manifest=JSON.parse(read('manifest.json'))
assert.equal(manifest.step3D,true)
assert.equal(manifest.nativeGerber,true)
assert.match(read('Board_3D.step').toString('utf8'),/ISO-10303-21;/)
assert.deepEqual(manifest.files,pack.files)
for(const name of ['Board_3D.step','Gerber_JLCEDA.zip','BOM_JLCEDA.csv','CPL_JLCEDA.csv','BOM_JLCPCB.csv','CPL_JLCPCB.csv',
  'Assembly_Top.svg','DFM_Report.json','DFM_Report.md']){
  const bytes=read(name)
  assert.ok(bytes.length>0)
  assert.deepEqual(manifest.files.find(f=>f.name===name),{name,size:bytes.length,sha256:sha256(bytes)})
  if(name.endsWith('_JLCEDA.csv')){
    assert.equal(bytes.subarray(0,3).toString('hex'),'efbbbf')
    assert.doesNotMatch(bytes.toString('utf8'),/[\0\uFFFD]/)
  }
}
assert.equal(sha256(read('manifest.json')),pack.manifestSha256)
console.log('Verified',pack.exportDir,pack.gerberFiles.length,'Gerber files',sha256(read('manifest.json')))
