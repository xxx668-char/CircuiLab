import fs from 'node:fs'
import path from 'node:path'
import {execFile} from 'node:child_process'
import {promisify} from 'node:util'
import {randomUUID} from 'node:crypto'
import {makeBlank} from './auto-board/blank.js'
import {safeCleanup} from '../runtime/project-store.js'
const run=promisify(execFile)
const policy=Object.freeze({headless:true,fallbackToVisible:false})
const owned=new Map()
const direct=fn=>fn()
export function edaStatus(){
  const win=process.platform==='win32'
  const paths=(process.env.PATH||'').split(path.delimiter).filter(path.isAbsolute)
  const files=['lceda-pro','easyeda-pro'].flatMap(name=>{
    const bin=win?name+'.exe':name
    const desktop=name==='lceda-pro'?'JLCEDA Pro':'EasyEDA Pro'
    return [...paths.map(dir=>path.join(dir,bin)),
      ...['D:/Program Files','C:/Program Files','C:/Program Files (x86)',process.env.LOCALAPPDATA&&path.join(process.env.LOCALAPPDATA,'Programs')].filter(Boolean).map(dir=>path.join(dir,name,bin)),
      '/Applications/'+desktop+'.app/Contents/MacOS/'+desktop, '/Applications/'+name+'.app/Contents/MacOS/'+name,
      '/opt/'+name+'/'+name,'/usr/bin/'+name,'/usr/local/bin/'+name]
  })
  const exe=[process.env.JLCEDA_CLI_PATH,...files].find(f=>f&&fs.statSync(f,{throwIfNoEntry:false})?.isFile())
  return {available:!!exe,exe,...policy}
}
async function cli(args,{dataDir,signal,timeoutMs=90000}={}){
  const {exe}=edaStatus()
  if(!exe)throw Error('未检测到嘉立创专业版 CLI')
  const env={...process.env}
  delete env.ELECTRON_RUN_AS_NODE
  if(dataDir){
    const dir=path.resolve(dataDir)
    fs.mkdirSync(dir,{recursive:true})
    Object.assign(env,{TEMP:dir,TMP:dir,TMPDIR:dir})
  }
  let output
  try{
    output=(await run(exe,args,{signal,env,windowsHide:true,timeout:timeoutMs,maxBuffer:32*1024*1024})).stdout
  }catch(e){
    signal?.throwIfAborted()
    if(!e.stdout)throw Error('嘉立创 CLI 调用失败 '+(e.killed?'超时':e.code))
    output=e.stdout
  }
  const reply=JSON.parse(output.trim())
  if(!reply.ok)throw Error('嘉立创 CLI '+(reply.error?.code||'')+' '+String(reply.error?.message||'调用失败').slice(0,320))
  return reply.value
}
export async function openHeadlessSession(projectFile,{dataDir,signal}={}){
  signal?.throwIfAborted()
  const file=projectFile&&fs.realpathSync.native(projectFile)
  const prior=await cli(['session','list'],{dataDir,signal})
  if(!Array.isArray(prior)||file&&prior.some(p=>p.status!=='closed'&&p.path&&!path.relative(p.path,file)))throw Error('工程已打开或无法确认会话归属')
  // Let open return its ID even if cancellation arrives while the renderer starts.
  const session=await cli(['open','--headless','true',...file?['--path',file]:[]],{dataDir})
  const id=String(session?.sessionId||'')
  if(!id||prior.some(s=>String(s.sessionId??s.id)===id)||owned.has(id)||session.origin==='user')
    throw Error('未取得独立的 CLI 会话')
  owned.set(id,{dataDir})
  try{
    if(session.headless!==true||file&&session.path&&path.relative(file,session.path))throw Error('无法确认无界面工程')
    if(file){
      const ready=await invokeSession(id,`
        const deadline=Date.now()+20000;
        let project=await eda.dmt_Project.getCurrentProjectInfo();
        while(!project?.uuid&&Date.now()<deadline){
          await new Promise(r=>setTimeout(r,Math.min(400,deadline-Date.now())));
          project=await eda.dmt_Project.getCurrentProjectInfo();
        }
        if(!project?.uuid)return {ready:false,phase:'mount'};
        const ok=await eda.dmt_Project.waitForReady(project.uuid,20000);
        return {ready:ok===true,project,pcbs:await eda.dmt_Pcb.getAllPcbsInfo()};
      `,{},{timeoutMs:45000,signal})
      if(!ready?.ready||!ready.project?.uuid)throw Error('无界面工程未就绪 · '+(ready?.phase||'ready'))
      session.project=ready.project
      session.pcbs=ready.pcbs
    }
    signal?.throwIfAborted()
    return {...session,sessionId:id,...policy}
  }catch(e){await closeSession(id);throw e}
}
export async function invokeSession(sessionId,code,args={},{timeoutMs=90000,signal}={}){
  const id=String(sessionId),options=owned.get(id)
  if(!options)throw Error('禁止调用非本次创建的会话')
  const dir=path.resolve(options.dataDir||'tmp/jlc')
  fs.mkdirSync(dir,{recursive:true})
  const file=path.join(dir,randomUUID()+'.js')
  fs.writeFileSync(file,code,{flag:'wx'})
  try{return await cli(['invoke','--session',id,'--timeout',String(timeoutMs),'--args',JSON.stringify(args),'--code-file',file],{...options,timeoutMs:timeoutMs+5000,signal})}
  finally{safeCleanup(file)}
}
export async function closeSession(sessionId){
  const id=String(sessionId),options=owned.get(id)
  if(!options)return false
  await cli(['session','close','--session',id,'--destroy'],options)
  owned.delete(id)
  return true
}
export async function formatValidate(file,options){
  const value=await cli(['format','validate','--file',path.resolve(file)],options)
  return {...value,ok:true,valueOk:value.ok===true}
}
// This function is serialized into a CLI command. Keep it independent of Node globals.
export async function readCloudDevices(eda,queries){
  const found=[]
  for(const key of queries){
    const exact=/^C[0-9]+$/i.test(key)
    let devices
    for(let attempt=0;attempt<2;attempt++){
      try{
        devices=exact?[await eda.lib_Device.getByLcscIds(key.toUpperCase())]:
          await eda.lib_Device.search(key,undefined,undefined,undefined,8,1)
        break
      }catch(e){
        if(attempt||!String(e.code+' '+e.message).includes('DOCUMENT_NOT_READY'))throw e
        await new Promise(resolve=>setTimeout(resolve,2100))
      }
    }
    for(const d of devices||[]){
      const p=d?.otherProperty||{},part=p['Supplier Part'],manufacturerPart=p['Manufacturer Part']
      if(!/^C[0-9]+$/.test(part)||!String(manufacturerPart||'').trim()||!String(p.Supplier||'').trim()||
        !d.footprintUuid||!d.symbolUuid||!d.libraryUuid||!d.name||exact&&part!==key.toUpperCase())continue
      const geo=await eda.lib_Symbol.getGeometry(d.symbolUuid,d.libraryUuid)
      if(!geo?.pins?.length||!geo.fullBBox)continue
      let fp
      try{fp=await eda.lib_Footprint?.getGeometry?.(d.footprintUuid,d.libraryUuid)}
      catch{ /* The UI labels the fallback as a pin diagram. */ }
      const previewPads=fp?.pads?.map(a=>({num:a.padNumber,x:a.x*.0254,y:-a.y*.0254,w:a.width*.0254,h:a.height*.0254,
        angle:-a.rotation,shape:a.shape,drill:(a.holeDiameter||0)*.0254,slot:a.slotSize&&{length:a.slotSize.length*.0254,width:a.slotSize.width*.0254},layers:a.layerIds}))
      found.push({part,name:d.name,libraryUuid:d.libraryUuid,footprint:d.footprintName||d.footprint?.name||p['Supplier Footprint']||fp?.name||'',
        footprintUuid:d.footprintUuid,symbolUuid:d.symbolUuid,value:p['LCSC Part Name']||p.Value||'',manufacturerPart,
        pins:geo.pins.map(({pinNumber,pinName,side,x,y})=>({pinNumber,pinName,side,x,y})),bounds:geo.fullBBox,previewPads})
    }
  }
  return found
}
const catalogCode='return await ('+readCloudDevices.toString()+')(eda,__CLI__.args.queries)'
export async function lookupCatalog(queries,{withEdaLock=direct,dataDir='tmp/catalog',signal}={}){
  const terms=[...new Set(queries.map(q=>String(q).trim()).filter(Boolean))]
  if(!terms.length)return []
  if(terms.length>48||terms.some(q=>q.length>180))throw Error('器件查询过长')
  return withEdaLock(async()=>{
    fs.mkdirSync(dataDir,{recursive:true})
    const dir=fs.mkdtempSync(path.resolve(dataDir,'lookup-'))
    try{
      makeBlank(dir)
      const s=await openHeadlessSession(path.join(dir,'Circuit.eprj3'),{dataDir,signal})
      const items=new Map()
      try{
        for(let i=0;i<terms.length;i+=4){
          const rows=await invokeSession(s.sessionId,catalogCode,{queries:terms.slice(i,i+4)},{signal})
          for(const d of rows){
            if(d.pins.every(p=>/^[\w+.-]{1,24}$/.test(p.pinNumber)&&Number.isFinite(p.x+p.y))&&
              new Set(d.pins.map(p=>p.pinNumber)).size===d.pins.length)items.set(d.part,d)
          }
        }
        return [...items.values()]
      }finally{await closeSession(s.sessionId)}
    }finally{safeCleanup(dir)}
  },signal)
}
export async function runNativeJlcDrc(projectDir,{withEdaLock=direct,signal,dataDir}={}){
  return withEdaLock(async()=>{
    const dir=path.resolve(projectDir)
    const manifest=fs.readdirSync(dir).find(f=>/\.eprj3$/i.test(f))
    const files=fs.readdirSync(dir,{recursive:true}).filter(f=>/\.epcb2$/i.test(f))
    if(!manifest||files.length!==1)throw Error('需提供独立的单板嘉立创工程')
    const format=await formatValidate(path.join(dir,files[0]),{signal,dataDir})
    if(!format.valueOk||format.summary?.error!==0||format.summary.warning)throw Error('PCB 格式校验未通过')
    const s=await openHeadlessSession(path.join(dir,manifest),{signal,dataDir})
    try{
      const {passed,drc,rats}=await invokeSession(s.sessionId,`
        const boards=await eda.dmt_Board.getAllBoardsInfo()
        const pcb=boards.find(b=>b.pcb)?.pcb
        const tab=await eda.dmt_EditorControl.openDocument(pcb.uuid)
        if(!tab||!await eda.dmt_EditorControl.waitForDocumentReady(tab,25000)||(await eda.dmt_SelectControl.getCurrentDocumentInfo())?.uuid!==pcb.uuid)throw Error('PCB 未就绪')
        await eda.pcb_Document.startCalculatingRatline()
        const drc=await eda.pcb_Drc.checkDetailed({includeGroups:true})
        const passed=await eda.pcb_Drc.check(true,false,false)
        const rats=typeof eda.pcb_Net?.getAllRatlines==='function'?await eda.pcb_Net.getAllRatlines():await eda.pcb_Document.getRatlines({limit:500})
        return {passed,drc,rats}`,{},{signal})
      const drcCount=drc.totalCount,ratlineCount=Array.isArray(rats)?rats.length:rats.total
      const groups=(drc.groups||[]).filter(g=>g.count)
      const sampleViolations=[drc.violations,drc.items,drc.errors,...groups.map(g=>g.items),Array.isArray(rats)?rats:rats.items].filter(Array.isArray).flat().slice(0,12)
        .map(v=>v.position?{...v,xMm:v.position.x*.0254,yMm:v.position.y*.0254}:v)
      return {passed:passed===true&&drc.failedItems===0&&drc.state==='passed'&&drcCount===0&&ratlineCount===0&&!rats.hasMore,drcCount,ratlineCount,groups,sampleViolations}
    }finally{await closeSession(s.sessionId)}
  },signal)
}
export async function convertAltium(bytes,{dataDir,converter,withEdaLock=direct}={}){
  if(!edaStatus().available||!converter)throw Error('需要嘉立创 EDA 专业版和无界面 Altium 转换器，请先导出 KiCad 或 EPCB2 文件')
  const dir=path.join(dataDir,'conversion',randomUUID())
  fs.mkdirSync(dir,{recursive:true})
  const file=path.join(dir,'source.PcbDoc')
  fs.writeFileSync(file,bytes)
  return withEdaLock(async()=>{
    const {sessionId}=await openHeadlessSession(null,{dataDir:dir})
    try{
      const out=await converter({file,dir,...policy,invoke:code=>invokeSession(sessionId,code)})
      if(!fs.realpathSync(out).startsWith(fs.realpathSync(dir)+path.sep)||! /\.epcb2$/i.test(out))throw Error('转换结果不在隔离目录内')
      return out
    }finally{await closeSession(sessionId)}
  })
}
