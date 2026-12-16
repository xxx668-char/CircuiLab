import {spawn} from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import electron from 'electron'
const packed=process.argv.includes('--packed')
const exe=packed?path.resolve('dist',fs.readFileSync('dist/active.txt','utf8').trim(),'CircuiLab.exe'):electron
fs.mkdirSync('tmp',{recursive:true})
const temp=fs.mkdtempSync(path.resolve('tmp/desktop-'))
const env={...process.env,TMP:temp,TEMP:temp,APPDATA:temp,LOCALAPPDATA:temp,CIRCUILAB_SMOKE_DIR:temp,CIRCUILAB_SMOKE:'1'}
delete env.ELECTRON_RUN_AS_NODE
const proc=spawn(exe,[...packed?[]:['.'],'--circuilab-smoke','--user-data-dir='+temp,'--disable-crash-reporter'],{windowsHide:true,env})
let output=''
proc.stdout.on('data',s=>output+=s)
proc.stderr.on('data',s=>output+=s)
const timer=setTimeout(()=>proc.kill(),35000)
const status=await new Promise((resolve,reject)=>proc.on('error',reject).on('close',resolve))
clearTimeout(timer)
const match=output.match(/CIRCUILAB_SMOKE_JSON:(\{[^\r\n]*\})/)
if(!match){
  console.error('CIRCUILAB_SMOKE_JSON:'+JSON.stringify({ok:false,packed,stage:'startup',pageErrors:null,error:output.trim()||'未收到启动结果，退出码 '+status}))
  process.exit(1)
}
console.log(match[0])
const report=JSON.parse(match[1])
if(status!==0||!report.ok||report.packed!==packed)process.exitCode=1
