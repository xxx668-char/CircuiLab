import {app,BrowserWindow,dialog,ipcMain,session,shell} from 'electron'
import path from 'node:path'
import fs from 'node:fs'
import {fileURLToPath} from 'node:url'
import {startServer} from '../server/index.js'
import {atomicWrite} from '../core/runtime/project-store.js'

const here=path.dirname(fileURLToPath(import.meta.url))
const root=app.isPackaged?path.resolve(path.dirname(process.execPath),'..'):path.dirname(here)
const smoke=process.env.CIRCUILAB_SMOKE==='1'||process.argv.includes('--circuilab-smoke')
const base=smoke?process.env.CIRCUILAB_SMOKE_DIR||path.join(root,'tmp','smoke'):path.join(root,'data')
const profile=path.join(base,'profile')
fs.mkdirSync(profile,{recursive:true})
app.setName('CircuiLab')
app.setPath('userData',profile)
if(!smoke){
  if(!app.requestSingleInstanceLock()){
    app.quit()
    process.exit(0)
  }
  app.on('second-instance',()=>{
    if(!win)return
    if(win.isMinimized())win.restore()
    win.show()
    win.focus()
  })
}
app.setPath('sessionData',profile)
app.setPath('crashDumps',path.join(base,'crashes'))
app.setPath('logs',path.join(base,'logs'))
const preferences=path.join(base,'appearance.json')
const pageErrors=[]
let server,win
async function launch(){
  await app.whenReady()
  session.defaultSession.setPermissionRequestHandler((_,__,cb)=>cb(false))
  const runtime=await startServer({dataDir:base,smoke})
  server=runtime.server
  win=new BrowserWindow({width:1500,height:960,minWidth:980,minHeight:680,title:'CircuiLab',
    autoHideMenuBar:true,show:false,backgroundColor:'#0D1117',webPreferences:{
      preload:path.join(here,'preload.cjs'),nodeIntegration:false,contextIsolation:true,sandbox:true}})
  win.removeMenu()
  const web=win.webContents
  web.setWindowOpenHandler(()=>({action:'deny'}))
  web.on('will-navigate',e=>e.preventDefault())
  web.on('console-message',(_,d)=>{if(d.level==='error')pageErrors.push(d.message)})
  ipcMain.on('page-error',(_,message)=>pageErrors.push(message))
  ipcMain.on('read-theme',e=>{e.returnValue=fs.existsSync(preferences)?JSON.parse(fs.readFileSync(preferences,'utf8')).theme:'dark'})
  ipcMain.on('set-theme',(_,theme)=>atomicWrite(preferences,JSON.stringify({theme:theme==='light'?'light':'dark'})))
  ipcMain.handle('open-path',async(event,target)=>{
    if(event.sender!==web||event.senderFrame!==web.mainFrame)throw Error('请求来源无效')
    const dir=runtime.resolveFolder(target)
    if(smoke)return {ok:true,path:dir,headless:true}
    const error=await shell.openPath(dir)
    if(error)throw Error('无法打开目录')
    return {ok:true,path:dir,opened:true}
  })
  ipcMain.handle('project',async(event,dir)=>{
    if(event.sender!==web||event.senderFrame!==web.mainFrame)return
    const files=await dialog.showOpenDialog(win,dir?{title:'打开 .eprj3 工程目录',properties:['openDirectory']}:
      {title:'打开本地工程',properties:['openFile'],filters:[{name:'PCB 工程',extensions:['eprj3','epcb2','kicad_pcb','epro2','zip','PcbDoc']}]})
    return files.filePaths[0]
  })
  await win.loadURL(runtime.url)
  if(!smoke){win.show();return}
  const info=await web.executeJavaScript('('+async function(){
    async function waitFor(fn){
      for(let i=0;i<160;i++){
        if(fn())return
        await new Promise(r=>setTimeout(r,50))
      }
      throw Error('桌面启动验证超时')
    }
    const get=s=>document.querySelector(s)
    await waitFor(()=>get('#runtime .row'))
    const config=await (await fetch('/api/workspace/config')).json()
    if(!(await window.circuilab.openPath(config.projectsRoot)).headless)throw Error('测试目录验证失败')
    get('#fixture').click()
    await waitFor(()=>get('#metrics').textContent.includes('150 器件')&&get('#lod').textContent)
    return {sandbox:typeof require==='undefined'&&typeof process==='undefined',bridge:Object.isFrozen(window.circuilab)&&typeof window.circuilab.openProject==='function',
      title:document.title,metrics:get('#metrics').textContent,lod:get('#pcbCanvas').getLodLevel()}
  }+')()')
  const ok=info.sandbox&&info.bridge&&info.title==='CircuiLab'&&!pageErrors.length
  console.log('CIRCUILAB_SMOKE_JSON:'+JSON.stringify({...info,packed:app.isPackaged,ok,pageErrors}))
  app.quit()
}
app.on('window-all-closed',()=>app.quit())
app.on('before-quit',()=>{server?.closeAllConnections?.();server?.close()})
launch().catch(e=>{
  console.error('CIRCUILAB_SMOKE_JSON:'+JSON.stringify({ok:false,pageErrors:[...pageErrors,e.message]}))
  app.exit(1)
})
