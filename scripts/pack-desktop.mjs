import fs from 'node:fs'
import path from 'node:path'
import {execFileSync} from 'node:child_process'
import electron from 'electron'
import {stagePortableDemo} from './stage-portable-demo.mjs'
const pkg=JSON.parse(fs.readFileSync('package.json'))
const dir='CircuiLab-win32-x64-v'+pkg.version
const dest=path.resolve('dist',dir),app=path.join(dest,'resources','app')
if(process.platform!=='win32'||process.arch!=='x64')throw Error('请使用 Windows x64 进行打包')
fs.mkdirSync(app,{recursive:true})
for(const f of fs.readdirSync(path.dirname(electron))){
  const source=path.join(path.dirname(electron),f)
  if(f==='resources')continue
  fs.cpSync(source,path.join(dest,f==='electron.exe'?'CircuiLab.exe':f),{recursive:true})
}
for(const dir of ['package.json','desktop','web','server','core','skills'])fs.cpSync(dir,path.join(app,dir),{recursive:true})
stagePortableDemo(process.cwd(),dest)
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
