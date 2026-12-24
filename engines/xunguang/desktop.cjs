'use strict'
const {app,BrowserWindow,session,Menu,dialog,nativeImage}=require('electron')
const fs=require('node:fs')
const path=require('node:path')
const {randomUUID}=require('node:crypto')
const {setTimeout:delay}=require('node:timers/promises')
const smokeArg=process.argv.find(arg=>/^--smoke(?:=(?:seed|restore|full))?$/.test(arg))
const smoke=!!smokeArg
const stage=smokeArg?.split('=')[1]||'seed'
const runId=process.argv.find(s=>/^--run=[0-9a-f-]{36}$/.test(s))?.slice(6)||randomUUID()
const installation=app.isPackaged?path.dirname(process.execPath):__dirname
const workspace=app.isPackaged?path.resolve(installation,'../..'):__dirname
const localBuild=!app.isPackaged||(path.basename(installation)==='XunGuang-win32-x64'&&
 path.basename(path.dirname(installation))==='dist'&&fs.existsSync(path.join(workspace,'scripts','pack.mjs'))&&
 fs.existsSync(path.join(workspace,'package.json'))&&JSON.parse(fs.readFileSync(path.join(workspace,'package.json'))).name==='xunguang-workshop')
function folder(root,...names){
 for(const name of names){
  root=path.join(root,name)
  if(!fs.existsSync(root))fs.mkdirSync(root)
  const stat=fs.lstatSync(root)
  if(!stat.isDirectory()||stat.isSymbolicLink())throw Error('Unsafe application data location')
 }
 return root
}
const base=localBuild?folder(workspace,'.local','desktop'):folder(installation,'xg-local')
const user=folder(base,smoke?'smoke-'+runId:'personal')
const profile=folder(user,'profile')
const temp=folder(user,'temp')
process.env.TEMP=process.env.TMP=temp
app.setName('循光工坊')
for(const [k,v] of Object.entries({appData:user,userData:profile,sessionData:profile,temp,crashDumps:folder(user,'crashes'),logs:folder(user,'logs')}))app.setPath(k,v)
app.setAppLogsPath(folder(user,'logs'))
app.commandLine.appendSwitch('disable-background-networking')
app.commandLine.appendSwitch('disable-component-update')
if(localBuild){
 const fw=path.join(workspace,'.local','fw')
 if(!process.env.XG_FW_ROOT&&fs.existsSync(fw))process.env.XG_FW_ROOT=fw
}
if(smoke)app.commandLine.appendSwitch('enable-unsafe-swiftshader')
const errors=[]
let backend,win,closing=false,archive=false
const reportFile=path.join(user,stage+'.json')
const home=()=>path.join(user,'projects')
function brief(msg){
 return String(msg).replace(/\bsk-[\w-]+|Bearer\s+[\w.-]+|[A-Z]:[\\/][^"'\n]*/ig,'[hidden]').slice(0,220)
}
function lock(contents){
 contents.setWindowOpenHandler(()=>({action:'deny'}))
 contents.on('will-navigate',event=>event.preventDefault())
 contents.on('will-attach-webview',event=>event.preventDefault())
 contents.on('render-process-gone',(_,d)=>errors.push('Renderer '+d.reason))
 contents.on('console-message',(_,details)=>{
  if(details.level==='error'||details.level===3)errors.push(brief(details.message))
 })
}
function restrict(s,origin){
 s.setPermissionRequestHandler((_wc,_perm,reply)=>reply(false))
 s.setPermissionCheckHandler(()=>false)
 s.webRequest.onBeforeRequest((d,reply)=>{
  const allowed=origin?d.url.startsWith(origin+'/')||d.url.startsWith('blob:'+origin+'/'):d.url.startsWith('data:')
  reply({cancel:!allowed})
 })
}
const prefs={sandbox:true,contextIsolation:true,nodeIntegration:false,webSecurity:true,webviewTag:false,spellcheck:false}
async function printPDF(html){
 const printer=session.fromPartition('xg-print')
 restrict(printer,null)
 const w=new BrowserWindow({show:false,webPreferences:{...prefs,session:printer,javascript:false}})
 lock(w.webContents)
 try{
  await w.loadURL('data:text/html;charset=UTF-8;base64,'+Buffer.from(html).toString('base64'))
  return await w.webContents.printToPDF({pageSize:'A4',preferCSSPageSize:true,printBackground:true})
 }finally{w.destroy()}
}
function listenForDownloads(s){
 s.on('will-download',(event,item,contents)=>{
  if(contents!==win.webContents||!item.getURL().startsWith('blob:'+backend.url+'/')||!/^XunGuang-V\d+\.zip$/.test(item.getFilename())){
   event.preventDefault();return
  }
  if(smoke)item.setSavePath(path.join(user,'verified.zip'))
  else item.setSaveDialogOptions({title:'保存工程包和制作指导书',defaultPath:path.join(folder(user,'exports'),item.getFilename()),filters:[{name:'ZIP',extensions:['zip']}]})
  item.once('done',(_,result)=>{
   if(result==='completed')archive=true
   else if(result!=='cancelled')errors.push('Download '+result)
  })
 })
}
async function close(code=0,report={}){
 if(closing)return
 closing=true
 try{if(backend)await backend.close()}
 catch(e){errors.push(brief(e.message))}
 if(smoke)fs.writeFileSync(reportFile,JSON.stringify({stage,ok:!code&&!errors.length,electron:process.versions.electron,packaged:app.isPackaged,errors,...report},null,2))
 if(win&&!win.isDestroyed())win.destroy()
 app.exit(errors.length?1:code)
}
async function verify(){
 const evalUI=script=>win.webContents.executeJavaScript(script,true)
 async function waitFor(expr,label,ms=15000){
  const until=Date.now()+ms
  while(Date.now()<until){
   if(await evalUI('Boolean('+expr+')'))return
   await delay(110)
  }
  throw Error('Timed out at '+label+' '+await evalUI('document.getElementById("toast")?.innerText?.slice(0,110)'))
 }
 await waitFor('document.querySelector("#hero canvas")','landing')
 if(await evalUI('typeof process !== "undefined" || typeof require !== "undefined"'))throw Error('Unsafe renderer')
 if(win.isVisible())throw Error('Smoke unexpectedly visible')
 if(stage==='seed'){
  await evalUI('document.querySelector("#provider").value="local";document.querySelector("#auto").value="no";document.querySelector("#prompt").value="从零做光电循迹小车，预算 330 元";document.querySelector("#send").click()')
 }else{
  await waitFor('document.querySelector("#last [data-id]")','recent card')
  await evalUI('document.querySelector("#last [data-id]").click()')
 }
 await waitFor('!document.querySelector("#desk").hidden && document.querySelector("#viewer canvas") && document.querySelector("#busy").hidden','assembly')
 if(stage==='seed'){
  await evalUI('document.querySelector("#prompt").value="将探头前移 10 mm";document.querySelector("#send").click()')
  await waitFor('document.querySelector("#versions").value==="2" && document.querySelector("#busy").hidden','design change')
 }
 const list=backend.store.list()
 if(list.length!==1)throw Error('Expected exactly one project')
 let active=backend.store.get(list[0].id)
 if(active.head!==2||active.versions[1].spec.probeMm!==60||active.versions[0].spec.probeMm!==50)throw Error('Revision recovery failed')
 const report={project:active.id,revision:active.head,probeMm:active.versions[1].spec.probeMm,
  webgl:await evalUI('!document.getElementById("explode").disabled'),restored:stage!=='seed',hidden:!win.isVisible()}
 if(stage==='full'){
  await evalUI('document.getElementById("run").click()')
  await waitFor('document.querySelector("#busy").hidden','toolchain',220000)
  active=backend.store.get(list[0].id)
  const steps=active.versions[active.head-1].steps
  report.steps=Object.fromEntries(Object.entries(steps).map(([id,value])=>[id,value.ok||value.error||false]))
  if(!['cad','build','wave','full','mcuFull'].every(k=>steps[k]?.ok))errors.push('Incomplete toolchain')
 }
 if(stage!=='seed'){
  await evalUI('document.querySelector("[data-tab=guide]").click()')
  await waitFor('document.querySelector("#guide h1,#guide h2,#guide h3")','guide')
  await evalUI('document.getElementById("download").click()')
  await waitFor('document.getElementById("busy").hidden','export',30000)
  for(let i=0;i<50&&!archive;i++)await delay(100)
  if(!archive)throw Error('No ZIP downloaded '+await evalUI('document.getElementById("toast").innerText'))
  report.zip=true
 }
 await close(0,report)
}
async function launch(){
 const {start}=await import('./server.js')
 backend=await start({dir:home(),printPDF})
 Menu.setApplicationMenu(null)
 const s=session.defaultSession
 restrict(s,backend.url)
 listenForDownloads(s)
 win=new BrowserWindow({show:false,width:1420,height:910,minWidth:760,minHeight:620,title:'循光工坊',backgroundColor:'#edf4f3',webPreferences:{...prefs,backgroundThrottling:!smoke}})
 lock(win.webContents)
 win.on('close',e=>{if(!closing){e.preventDefault();void close()}})
 win.once('ready-to-show',()=>{if(!smoke)win.show()})
 await win.loadURL(backend.url)
 if(smoke)await verify()
}
if(!app.requestSingleInstanceLock())app.quit()
else {
 app.on('second-instance',()=>{if(!smoke&&win){if(win.isMinimized())win.restore();win.focus()}})
 app.on('before-quit',e=>{if(!closing&&backend){e.preventDefault();void close()}})
 app.whenReady().then(launch).catch(e=>{
  errors.push(brief(e.message))
  if(!smoke)dialog.showErrorBox('循光工坊无法启动',brief(e.message))
  void close(1)
 })
}
