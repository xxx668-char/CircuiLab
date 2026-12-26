import fs from 'node:fs'
import path from 'node:path'
import {execFileSync} from 'node:child_process'
import electron from 'electron'
import {stagePortableDemo} from './stage-portable-demo.mjs'
const pkg=JSON.parse(fs.readFileSync('package.json'))
const dir='CircuiLab-win32-x64-v'+pkg.version+(process.argv.includes('--fresh')?'-'+Date.now():'')
const dest=path.resolve('dist',dir),app=path.join(dest,'resources','app')
if(process.platform!=='win32'||process.arch!=='x64')throw Error('请使用 Windows x64 进行打包')
fs.mkdirSync(app,{recursive:true})
for(const f of fs.readdirSync(path.dirname(electron))){
  const source=path.join(path.dirname(electron),f)
  if(f==='resources')continue
  fs.cpSync(source,path.join(dest,f==='electron.exe'?'CircuiLab.exe':f),{recursive:true})
}
for(const dir of ['package.json','desktop','web','server','core','skills'])fs.cpSync(dir,path.join(app,dir),{recursive:true})
// Only include reviewed source, never the engine caches, tools or local data.
const xg='engines/xunguang'
const engineDeps=JSON.parse(fs.readFileSync(path.join(xg,'package-lock.json'))).packages
const needsInstall=Object.entries(engineDeps).some(([name,dep])=>{
  if(!name)return false
  const file=path.join(xg,name,'package.json')
  return !fs.existsSync(file)||JSON.parse(fs.readFileSync(file)).version!==dep.version
})
if(needsInstall){
  if(!process.env.npm_execpath)throw Error('Run npm ci --prefix engines/xunguang --ignore-scripts first')
  execFileSync(process.execPath,[process.env.npm_execpath,'ci','--ignore-scripts','--no-audit','--no-fund'],{cwd:xg,stdio:'inherit'})
}
for(const name of ['package.json','server.js','core','web','cad','sim','firmware','docs/firmware.md','docs/reproduce.md',
  'scripts/reproduce.py','scripts/prepare-fw.py','scripts/serial-reader.ps1','node_modules/three/LICENSE','node_modules/three/build',
  'node_modules/three/examples/jsm/controls/OrbitControls.js','node_modules/three/examples/jsm/geometries/RoundedBoxGeometry.js',
  'node_modules/fflate','node_modules/playwright-core']){
  fs.cpSync(path.join(xg,name),path.join(app,xg,name),{recursive:true,filter:f=>!/(?:__pycache__|\.pyc$|\.env$|\.local[\\/]|\.log$|\.pem$|providers\.json)/.test(f)})
}
stagePortableDemo(process.cwd(),dest)
fs.copyFileSync('docs/MENTOR_TRIAL.txt',path.join(dest,'START-HERE.txt'))
const lock=JSON.parse(fs.readFileSync('package-lock.json'))
for(const [p,meta] of Object.entries(lock.packages)){
  if(!p.startsWith('node_modules/')||meta.dev)continue
  fs.cpSync(p,path.join(app,p),{recursive:true,filter:f=>!['test','tests','examples','.github'].includes(path.basename(f))})
}
const executable=path.join(dest,'CircuiLab.exe')
const icoPath=path.resolve('desktop/icon.ico')
if(fs.existsSync(icoPath)){
  execFileSync('powershell.exe',['-NoProfile','-ExecutionPolicy','Bypass','-File',path.resolve('scripts/apply-exe-icon.ps1'),'-ExePath',executable,'-IcoPath',icoPath],{stdio:'inherit'})
}
for(const asset of ['core/mcp-builtin/ee-calc-server.mjs','web/js/viewer-3d.js','web/icon.svg','desktop/icon.ico',
  'node_modules/three/build/three.module.js','node_modules/three/build/three.core.js']){
  if(!fs.statSync(path.join(app,asset),{throwIfNoEntry:false})?.size)throw Error('桌面资源缺失 '+asset)
}
if(!fs.statSync(executable).size||JSON.parse(fs.readFileSync(path.join(app,'package.json'))).version!==pkg.version)
  throw Error('桌面程序或资源版本校验失败')
fs.writeFileSync('dist/active.txt',dir+'\n')
console.log(executable)
