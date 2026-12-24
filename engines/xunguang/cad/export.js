import {spawn} from 'node:child_process'
import {createHash} from 'node:crypto'
import {existsSync} from 'node:fs'
import {copyFile, lstat, mkdir, mkdtemp, readFile, rename, rm, writeFile} from 'node:fs/promises'
import {dirname, isAbsolute, join, resolve} from 'node:path'
import {design} from './design.js'
import {drawing} from './drawing.js'

const src = import.meta.dirname
const sources = ['drawing.js','design.js','export.js','build.py','requirements.txt','README.md','package.json']
const geometryFiles = ['review.step','deck-review.stl','sensor-post-review.stl']
const digest = bytes => createHash('sha256').update(bytes).digest('hex')
const json = o => JSON.stringify(o,null,2)+'\n'

function findPython() {
  if (process.env.XG_CAD_PYTHON) return process.env.XG_CAD_PYTHON
  const local = join(src,'..','.local','cad','venv',process.platform==='win32'?'Scripts/python.exe':'bin/python')
  const installed = join(dirname(dirname(local)),process.platform==='win32'?'Lib/site-packages/cadquery':'lib')
  if (existsSync(local) && existsSync(installed)) return local
  return process.platform==='win32'?'python.exe':'python3'
}

function kernel(cwd, temp, signal) {
  const env = {HOME:temp,TMP:temp,TEMP:temp,USERPROFILE:temp,LOCALAPPDATA:temp,APPDATA:temp,
    MPLCONFIGDIR:temp,OMP_NUM_THREADS:'1',OPENBLAS_NUM_THREADS:'1',VTK_SMP_MAX_THREADS:'1'}
  for (const k of ['PATH','SystemRoot','WINDIR','PATHEXT','ComSpec','SystemDrive']) {
    if (process.env[k]) env[k]=process.env[k]
  }
  return new Promise((resolve,reject)=>{
    const child=spawn(findPython(),['-IB',join(src,'build.py')],{
      cwd,env,signal,windowsHide:true,shell:false,stdio:['ignore','pipe','ignore']
    })
    let tail='',bad=null
    const timer=setTimeout(()=>{
      bad='CAD_TIMEOUT'
      child.kill()
    },120000)
    child.stdout.setEncoding('utf8')
    child.stdout.on('data',chunk=>{ tail=(tail+chunk).slice(-8192) })
    child.on('error',e=>{
      if (e.code!=='ABORT_ERR') bad=e.code==='ENOENT'?'CAD_MISSING_ENGINE':'CAD_SPAWN_ERROR'
    })
    child.on('close',status=>{
      clearTimeout(timer)
      if (signal?.aborted) return reject(signal.reason)
      if (bad) return resolve({ok:false,code:bad})
      let result
      try {
        result=JSON.parse(tail.trim().split('\n').at(-1))
      } catch {
        return resolve({ok:false,code:'CAD_INVALID_RECEIPT'})
      }
      if (status!==0 || !result.ok) return resolve({...result,ok:false,code:result.code||'CAD_EXIT'})
      if (result.unit!=='mm' || result.fabricationReady!==false ||
        JSON.stringify(result.files)!==JSON.stringify(geometryFiles) ||
        result.checks?.map(c=>c.ok&&c.id).join(',')!=='solid,interference,step,stl,stl')
        return resolve({ok:false,code:'CAD_INCOMPLETE_RECEIPT'})
      resolve(result)
    })
  })
}

async function unused(path) {
  try { await lstat(path); return false }
  catch(err) { if (err.code==='ENOENT') return true; throw err }
}

// Only the project manager selects the output path. Never use a model-supplied
// path. The parent must already exist. Fail closed if a previous version exists.
export async function exportCad(params, outDir, {signal,carrier}={}) {
  const failed={ok:false,files:[],checks:[],fabricationReady:false}
  signal?.throwIfAborted()
  const model=design(params,carrier)
  if (!model.ok) return {...failed,code:model.errors[0].code,errors:model.errors}
  if (!isAbsolute(outDir)) return {...failed,code:'CAD_EXPECTED_ABSOLUTE'}
  const destination=resolve(outDir)
  if (!await unused(destination)) return {...failed,code:'CAD_ALREADY_EXISTS'}
  const stage=await mkdtemp(join(dirname(destination),'.cad-'))
  const temp=join(stage,'runtime')
  let published=false
  try {
    await mkdir(temp)
    await writeFile(join(stage,'geometry.json'),json(model))
    const result=await kernel(stage,temp,signal)
    if (!result.ok) return {...failed,...result}
    await rm(temp,{recursive:true,force:true,maxRetries:4})
    await mkdir(join(stage,'source'))
    for (const f of sources) await copyFile(join(src,f),join(stage,'source',f))
    await writeFile(join(stage,'params.json'),json(model.params))
    await writeFile(join(stage,'drawing.svg'),drawing(model))
    const files=['drawing.svg','geometry.json','params.json',...geometryFiles,...sources.map(f=>'source/'+f)]
    const sha256={}
    for (const file of files) sha256[file]=digest(await readFile(join(stage,file)))
    const record={...result,warnings:model.warnings,params:model.params,sha256,files:[...files,'checks.json']}
    await writeFile(join(stage,'checks.json'),json(record))
    signal?.throwIfAborted()
    if (!await unused(destination)) return {...failed,code:'CAD_ALREADY_EXISTS'}
    await rename(stage,destination)
    published=true
    return record
  } finally {
    if (!published) await rm(stage,{recursive:true,force:true,maxRetries:4})
  }
}

if (import.meta.main) {
  try {
    if (process.argv.length!==4) throw new Error('Expected a JSON input file and a new directory')
    const [input,output]=process.argv.slice(2)
    const result=await exportCad(JSON.parse(await readFile(input,'utf8')),resolve(output))
    process.stdout.write(json(result))
    if (!result.ok) process.exitCode=1
  } catch (e) {
    console.error(JSON.stringify({ok:false,code:e.code||'CAD_INPUT_OR_IO'}))
    process.exitCode=1
  }
}
