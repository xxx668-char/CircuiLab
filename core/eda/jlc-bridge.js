import fs from 'node:fs'
import path from 'node:path'
import {execFile} from 'node:child_process'
import {promisify} from 'node:util'
import {randomUUID} from 'node:crypto'
const run=promisify(execFile)
const policy=Object.freeze({headless:true,fallbackToVisible:false})
export function edaStatus(){
  const exe=(process.env.PATH||'').split(path.delimiter).filter(path.isAbsolute)
    .map(p=>path.join(p,process.platform==='win32'?'lceda-pro.exe':'lceda-pro')).find(p=>fs.existsSync(p))
  return {available:!!exe,exe,...policy}
}
export async function convertAltium(bytes,{dataDir,converter,withEdaLock=fn=>fn()}={}){
  const {exe}=edaStatus()
  if(!exe||!converter)throw Error('需要嘉立创 EDA 专业版和无界面 Altium 转换器，请先导出 KiCad 或 EPCB2 文件')
  const dir=path.join(dataDir,'conversion',randomUUID())
  fs.mkdirSync(dir,{recursive:true})
  const file=path.join(dir,'source.PcbDoc')
  fs.writeFileSync(file,bytes)
  return withEdaLock(async()=>{
    async function cli(...args){
      const {stdout}=await run(exe,args,{cwd:dir,windowsHide:true,timeout:90000,
        env:{...process.env,TMP:dir,TEMP:dir,APPDATA:dir,LOCALAPPDATA:dir,USERPROFILE:dir}})
      const res=JSON.parse(stdout)
      if(!res.ok)throw Error('无界面 EDA 调用失败')
      return res.value
    }
    const owned=await cli('open','--headless','true')
    if(!owned.sessionId||owned.headless!==true)throw Error('无法确认无界面会话')
    const sid=String(owned.sessionId)
    try{
      const out=await converter({file,dir,...policy,invoke:code=>cli('invoke','--session',sid,'--code',code)})
      if(!fs.realpathSync(out).startsWith(fs.realpathSync(dir)+path.sep)||!/\.epcb2$/i.test(out))throw Error('转换结果不在隔离目录内')
      return out
    }finally{await cli('session','close','--session',sid)}
  })
}
