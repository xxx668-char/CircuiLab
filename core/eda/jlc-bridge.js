import net from 'node:net'
import {setTimeout as sleep} from 'node:timers/promises'
// A loopback listener also releases the session lease on process exit.
async function acquireRenderer(signal){
  const until=Date.now()+480000
  while(true){
    signal?.throwIfAborted()
    const server=net.createServer(socket=>socket.destroy())
    try{
      await new Promise((resolve,reject)=>server.once('error',reject).listen({host:'127.0.0.1',port:49761,exclusive:true},resolve))
      return ()=>server.close()
    }catch(e){
      if(e.code!=='EADDRINUSE'||Date.now()>until)throw Error('后台会话被占用，请稍后再试')
      await sleep(350,null,{signal})
    }
  }
}
import fs from 'node:fs'
import path from 'node:path'
import {execFile} from 'node:child_process'
import {promisify} from 'node:util'
import {randomUUID} from 'node:crypto'
import JSZip from 'jszip'
import {makeBlank} from './auto-board/blank.js'
import {atomicWrite,safeCleanup,workspaceFile} from '../runtime/project-store.js'
import {records} from './board-loader.js'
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
async function cli(args,{dataDir,signal,timeoutMs=90000,maxBuffer=32*1024*1024}={}){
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
    output=(await run(exe,args,{signal,env,windowsHide:true,timeout:timeoutMs,maxBuffer})).stdout
  }catch(e){
    signal?.throwIfAborted()
    if(!e.stdout)throw Error('嘉立创 CLI 调用失败 '+(e.killed?'超时':e.code))
    output=e.stdout
  }
  const reply=JSON.parse(output.trim())
  if(!reply.ok)throw Error('嘉立创 CLI '+(reply.error?.code||'')+' '+String(reply.error?.message||'调用失败').slice(0,320))
  return reply.value
}
export async function openHeadlessSession(projectFile,options={}){
  const release=await acquireRenderer(options.signal)
  try{
    for(let attempt=0;attempt<3;attempt++){
      try{
        const session=await openOwned(projectFile,options)
        owned.get(session.sessionId).release=release
        return session
      }catch(e){
        if(!e.retryMount||attempt===2||options.signal?.aborted)throw e
        await sleep(1200*(attempt+1),null,{signal:options.signal})
      }
    }
  }catch(e){release();throw e}
}
async function openOwned(projectFile,{dataDir,signal}={}){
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
      // Wait for the renderer bootstrap before sending the first project API call.
      await sleep(1800,null,{signal})
      const ready=await invokeSession(id,`
        return await Promise.race([(async()=>{
        const deadline=Date.now()+15000;
        let project=await eda.dmt_Project.getCurrentProjectInfo();
        while(!project?.uuid&&Date.now()<deadline){
          await new Promise(r=>setTimeout(r,Math.min(400,deadline-Date.now())));
          project=await eda.dmt_Project.getCurrentProjectInfo();
        }
        if(!project?.uuid)return {ready:false,phase:'mount'};
        const ok=await eda.dmt_Project.waitForReady(project.uuid,20000);
        return {ready:ok===true,project,pcbs:await eda.dmt_Pcb.getAllPcbsInfo()};
        })(),new Promise(r=>setTimeout(()=>r({ready:false,phase:'mount timeout'}),65000))]);
      `,{},{timeoutMs:75000,signal}).catch(e=>{if(/REQUEST_TIMEOUT/.test(e.message))e.retryMount=true;throw e})
      if(!ready?.ready||!ready.project?.uuid)throw Object.assign(Error('无界面工程未就绪 · '+(ready?.phase||'ready')),{retryMount:true})
      session.project=ready.project
      session.pcbs=ready.pcbs
    }
    signal?.throwIfAborted()
    return {...session,sessionId:id,...policy}
  }catch(e){await closeSession(id);throw e}
}
export async function invokeSession(sessionId,code,args={},{timeoutMs=90000,signal,maxBuffer}={}){
  const id=String(sessionId),options=owned.get(id)
  if(!options)throw Error('禁止调用非本次创建的会话')
  const dir=path.resolve(options.dataDir||'tmp/jlc')
  fs.mkdirSync(dir,{recursive:true})
  const file=path.join(dir,randomUUID()+'.js')
  fs.writeFileSync(file,code,{flag:'wx'})
  try{return await cli(['invoke','--session',id,'--timeout',String(timeoutMs),'--args',JSON.stringify(args),'--code-file',file],{...options,timeoutMs:timeoutMs+5000,signal,maxBuffer})}
  finally{safeCleanup(file)}
}
export async function closeSession(sessionId){
  const id=String(sessionId),options=owned.get(id)
  if(!options)return false
  try{await cli(['session','close','--session',id,'--destroy'],options)}
  finally{owned.delete(id);options.release?.()}
  return true
}
export async function formatValidate(file,options){
  const value=await cli(['format','validate','--file',path.resolve(file)],options)
  return {...value,ok:true,valueOk:value.ok===true}
}
// This function is serialized into a CLI command. Keep it independent of Node globals.
export async function readCloudDevices(eda,queries){
  const positive=n=>Number.isFinite(n)&&n>0
  function envelope(box,pads){
    const w=box?.width??(box?.maxX-box?.minX),h=box?.height??(box?.maxY-box?.minY)
    if(positive(w)&&positive(h))return [w*.0254,h*.0254,'library']
    let left=Infinity,right=-Infinity,top=Infinity,bottom=-Infinity
    for(const {x,y,w,h,angle} of pads||[]){
      if(!Number.isFinite(x+y)||!positive(w)||!positive(h))continue
      const a=(angle||0)*Math.PI/180,c=Math.abs(Math.cos(a)),s=Math.abs(Math.sin(a))
      const dx=(w*c+h*s)/2,dy=(w*s+h*c)/2
      left=Math.min(left,x-dx);right=Math.max(right,x+dx)
      top=Math.min(top,y-dy);bottom=Math.max(bottom,y+dy)
    }
    return positive(right-left)&&positive(bottom-top)?[right-left,bottom-top]:[]
  }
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
        angle:-(a.rotation||0),shape:a.shape,drill:(a.holeDiameter||0)*.0254,slot:a.slotSize&&{length:a.slotSize.length*.0254,width:a.slotSize.width*.0254},layers:a.layerIds}))
      const heightMm=['Height','Height(Max)','Height (Max)','Package Height','高度','封装高度']
        .map(k=>typeof p[k]==='string'?Number(p[k].trim().replace(/\s*(mm|毫米)$/i,'')):p[k])
        .find(n=>positive(n)&&n<=100)
      const has3DModel=Boolean(d.model3dUuid||d.footprint?.model3dUuid||p['3D Model'])
      const [bodyWidthMm,bodyHeightMm,sizeSource='pads']=envelope(fp?.bbox,previewPads)
      const manufacturer=[p.Manufacturer,p['Manufacturer Name'],p['制造商'],d.manufacturer]
        .find(v=>typeof v==='string'&&v.trim()&&v.length<=100)?.trim()
      found.push({part,deviceUuid:d.uuid,name:d.name,libraryUuid:d.libraryUuid,footprint:d.footprintName||d.footprint?.name||p['Supplier Footprint']||fp?.name||'',
        ...(manufacturer?{manufacturer}:{}),
        ...(heightMm?{heightMm}:{}),...(has3DModel?{has3DModel}:{}),...(bodyWidthMm&&bodyHeightMm?{bodyWidthMm,bodyHeightMm,sizeSource}:{}),
        model3dUuid:d.model3dUuid||d.footprint?.model3dUuid||null,
        photoUrl:p.Image||p.Thumbnail||d.thumb||null,source:'LCSC / JLCEDA Cloud',
        footprintUuid:d.footprintUuid,symbolUuid:d.symbolUuid,value:p['LCSC Part Name']||p.Value||'',manufacturerPart,
        pins:geo.pins.map(({pinNumber,pinName,side,x,y})=>({pinNumber,pinName,side,x,y})),bounds:geo.fullBBox,previewPads})
    }
  }
  return found
}
const catalogCode='return await ('+readCloudDevices.toString()+')(eda,__CLI__.args.queries)'
// Only retry idempotent catalog reads. Never replay a timed-out edit.
export async function retryCatalogRead(read,{signal,wait=sleep}={}){
  for(let attempt=0;;attempt++){
    signal?.throwIfAborted()
    try{return await read(attempt)}
    catch(e){
      signal?.throwIfAborted()
      if(attempt>=2||!/REQUEST_TIMEOUT|Unexpected end of JSON|failed to fetch|networkerror|ECONNRESET|CLI 调用失败 超时/i.test(e.message))throw e
      await wait(900*2**attempt,null,{signal})
    }
  }
}
export async function lookupCatalog(queries,{withEdaLock=direct,dataDir='tmp/catalog',signal,onProgress}={}){
  const terms=[...new Set(queries.map(q=>String(q).trim()).filter(Boolean))]
  if(!terms.length)return []
  if(terms.length>48||terms.some(q=>q.length>180))throw Error('器件查询过长')
  return withEdaLock(async()=>{
    fs.mkdirSync(dataDir,{recursive:true})
    const dir=fs.mkdtempSync(path.resolve(dataDir,'lookup-'))
    try{
      makeBlank(dir)
      let session
      const close=async()=>{if(session){const id=session.sessionId;session=null;await closeSession(id)}}
      const items=new Map()
      try{
        for(let i=0;i<terms.length;i+=4){
          const group=terms.slice(i,i+4)
          const rows=await retryCatalogRead(async attempt=>{
            if(attempt)await close()
            session??=await openHeadlessSession(path.join(dir,'Circuit.eprj3'),{dataDir,signal})
            const fetchBatch=queries=>invokeSession(session.sessionId,catalogCode,{queries},{signal,timeoutMs:queries.length===1?45000:90000})
            if(!attempt)return fetchBatch(group)
            const rows=[]
            for(const query of group)rows.push(...await fetchBatch([query]))
            return rows
          },{signal})
          for(const d of rows){
            if(d.pins.every(p=>/^[\w+.-]{1,24}$/.test(p.pinNumber)&&Number.isFinite(p.x+p.y))&&
              new Set(d.pins.map(p=>p.pinNumber)).size===d.pins.length)items.set(d.part,d)
          }
          // Count only finished batches, after retries, validation and deduplication.
          onProgress?.({completed:i+group.length,total:terms.length,candidates:items.size})
        }
        return [...items.values()]
      }finally{await close()}
    }finally{safeCleanup(dir)}
  },signal)
}
// Serialized into the same headless session as PCB DRC.
export async function readNativeSchematicErc(eda){
  try{
    if(typeof eda.sch_Drc?.check==='function'){
      const schematics=await eda.dmt_Schematic?.getAllSchematicsInfo?.()
      const page=schematics?.find(s=>s?.page?.length)?.page[0]
      if(page?.uuid){
        const tab=await eda.dmt_EditorControl.openDocument(page.uuid)
        if(tab&&await eda.dmt_EditorControl.waitForDocumentReady(tab,20000)){
          const violations=await eda.sch_Drc.check(true,false,true)
          if(Array.isArray(violations)){
            const ercErrorCount=violations.filter(v=>['fatalError','error'].includes(v?.type)).length
            const ercPassed=ercErrorCount===0
            return {erc:ercPassed?'passed':'failed',ercPassed,ercErrorCount,ercWarningCount:violations.length-ercErrorCount}
          }
        }
      }
    }
  }catch{ /* PCB DRC can still run if the schematic API is unavailable. */ }
  return {erc:'not_run',ercPassed:null,ercErrorCount:null,ercWarningCount:null}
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
      const {passed,drc,rats,edaVersion,schematic}=await invokeSession(s.sessionId,`
        const schematic=await (${readNativeSchematicErc.toString()})(eda)
        const boards=await eda.dmt_Board.getAllBoardsInfo()
        const pcb=boards.find(b=>b.pcb)?.pcb
        const tab=await eda.dmt_EditorControl.openDocument(pcb.uuid)
        if(!tab||!await eda.dmt_EditorControl.waitForDocumentReady(tab,25000)||(await eda.dmt_SelectControl.getCurrentDocumentInfo())?.uuid!==pcb.uuid)throw Error('PCB 未就绪')
        await eda.pcb_Document.startCalculatingRatline()
        const drc=await eda.pcb_Drc.checkDetailed({includeGroups:true})
        const passed=await eda.pcb_Drc.check(true,false,false)
        const rats=typeof eda.pcb_Net?.getAllRatlines==='function'?await eda.pcb_Net.getAllRatlines():await eda.pcb_Document.getRatlines({limit:500})
        let edaVersion='unknown'
        try{if(typeof eda.sys_Environment?.getEditorCurrentVersion==='function'){const v=await eda.sys_Environment.getEditorCurrentVersion();if(v)edaVersion=String(v)}}catch{}
        return {passed,drc,rats,edaVersion,schematic}`,{},{signal})
      const drcCount=drc.totalCount,ratlineCount=Array.isArray(rats)?rats.length:rats.total
      const groups=(drc.groups||[]).filter(g=>g.count)
      const sampleViolations=[drc.violations,drc.items,drc.errors,...groups.map(g=>g.items),Array.isArray(rats)?rats:rats.items].filter(Array.isArray).flat().slice(0,12)
        .map(v=>v.position?{...v,xMm:v.position.x*.0254,yMm:v.position.y*.0254}:v)
      return {passed:passed===true&&drc.failedItems===0&&drc.state==='passed'&&drcCount===0&&ratlineCount===0&&!rats.hasMore,drcCount,ratlineCount,groups,sampleViolations,edaVersion:edaVersion||'unknown',...schematic}
    }finally{await closeSession(s.sessionId)}
  },signal)
}
export function decodeJlcText(buf){
  return (buf[0]===0xff&&buf[1]===0xfe?buf.subarray(2).toString('utf16le'):buf.toString('utf8')).replace(/^\uFEFF/,'')
}

// Serialized for the headless renderer. Keep binary conversion independent of Node.
export async function readManufactureData(eda,{includeNativeGerber=true,includeStep3D=false}={}){
  const boards=await eda.dmt_Board.getAllBoardsInfo()
  const pcb=boards.find(b=>b.pcb)?.pcb
  if(!pcb)throw Error('未找到 PCB 文档')
  const tab=await eda.dmt_EditorControl.openDocument(pcb.uuid)
  if(!tab||!await eda.dmt_EditorControl.waitForDocumentReady(tab,25000))throw Error('PCB 未就绪')
  if(eda.dmt_SelectControl?.getCurrentDocumentInfo&&(await eda.dmt_SelectControl.getCurrentDocumentInfo())?.uuid!==pcb.uuid)
    throw Error('当前文档与目标 PCB 不匹配')
  async function base64(file){
    if(!file?.arrayBuffer)throw Error('未生成制造文件')
    const bytes=new Uint8Array(await file.arrayBuffer()),chunks=[]
    if(!bytes.length)throw Error('制造文件为空')
    // All but the last chunk must be a multiple of three bytes for base64.
    const size=3*8192
    for(let i=0;i<bytes.length;i+=size)chunks.push(btoa(String.fromCharCode(...bytes.subarray(i,i+size))))
    return chunks.join('')
  }
  const result={}
  if(includeNativeGerber){
    const gerber=await eda.pcb_ManufactureData.getGerberFile('Gerber',false,'mm')
    const pnp=await eda.pcb_ManufactureData.getPickAndPlaceFile('PickAndPlace','csv','mm')
    const bom=await eda.pcb_ManufactureData.getBomFile('BOM','csv')
    Object.assign(result,{gerberBase64:await base64(gerber),gerberName:gerber?.name,pnpBase64:await base64(pnp),bomBase64:await base64(bom)})
  }
  if(includeStep3D){
    try{
      for(let attempt=0;attempt<3;attempt++){
        try{
          const stepFile=await eda.pcb_ManufactureData.get3DFile('Board_3D','step',
            ['Component Model','Via','Silkscreen','Wire In Signal Layer'],'Outfit',true)
          result.stepBase64=await base64(stepFile)
          break
        }catch(e){
          if(attempt===2)throw e
          await new Promise(resolve=>setTimeout(resolve,1200*(attempt+1)))
        }
      }
    }catch{
      // Optional model export must not discard an already generated Gerber.
      if(!includeNativeGerber)throw Error('未生成 STEP 模型')
    }
  }
  return result
}

function manufactureDestination(outDir){
  const out=path.resolve(outDir),parent=path.dirname(out)
  if(path.basename(parent)!=='exports'||!/^pack-[\w-]+$/.test(path.basename(out)))throw Error('制造包目录无效')
  const workspace=path.dirname(parent)
  workspaceFile(workspace,out)
  return name=>workspaceFile(workspace,out,name)
}

export async function exportJlcManufactureFiles(projectDir,outDir,{withEdaLock=direct,signal,dataDir,pcbText,includeNativeGerber=true,includeStep3D=false}={}){
  const dir=path.resolve(projectDir),out=path.resolve(outDir),parent=path.dirname(out)
  manufactureDestination(out)
  const manifests=fs.readdirSync(dir,{withFileTypes:true}).filter(e=>e.isFile()&&/\.eprj3$/i.test(e.name))
  if(manifests.length!==1||path.relative(dir,fs.realpathSync.native(dir)))throw Error('需提供单个嘉立创工程清单')
  const tempRoot=path.resolve(dataDir||parent)
  for(const target of [tempRoot,out]){
    const rel=path.relative(dir,target)
    if(!path.isAbsolute(rel)&&rel!=='..'&&!rel.startsWith('..'+path.sep))throw Error('导出目录不能位于源工程内')
  }
  return withEdaLock(async()=>{
    signal?.throwIfAborted()
    fs.mkdirSync(tempRoot,{recursive:true})
    const work=fs.mkdtempSync(path.join(tempRoot,'jlc-export-')),copy=path.join(work,'board')
    try{
      fs.cpSync(dir,copy,{recursive:true,filter:f=>{
        if(fs.lstatSync(f).isSymbolicLink())throw Error('工程包含链接，无法导出')
        return !/^source\.epcb2$/i.test(path.relative(dir,f))
      }})
      let expectedPcb
      if(pcbText!=null){
        const pcb=path.join(copy,'pcb','PCB1.epcb2')
        const uuid=text=>records(text).findLast(r=>r.type==='DOCHEAD'&&r.data.docType==='PCB')?.data.uuid
        const original=fs.readFileSync(pcb,'utf8'),id=uuid(original)
        if(fs.readdirSync(path.dirname(pcb)).filter(n=>/\.epcb2$/i.test(n)).length!==1||
          (original!==pcbText&&(!id||id!==uuid(pcbText))))throw Error('当前修订与工程 PCB 不匹配')
        expectedPcb=id
        atomicWrite(pcb,pcbText)
      }
      const session=await openHeadlessSession(path.join(copy,manifests[0].name),{dataDir:work,signal})
      let result
      try{
        if(expectedPcb&&(session.pcbs?.length!==1||session.pcbs[0].uuid!==expectedPcb))throw Error('导出工程与目标 PCB 不匹配')
        result=await invokeSession(session.sessionId,'return await ('+readManufactureData.toString()+')(eda,__CLI__.args)',
          {includeNativeGerber,includeStep3D},{signal,timeoutMs:150000,maxBuffer:includeStep3D?128*1024*1024:undefined})
      }finally{await closeSession(session.sessionId)}
      return await writeManufactureData(result,out,{includeNativeGerber,includeStep3D,signal})
    }finally{safeCleanup(work)}
  },signal)
}

export async function writeManufactureData(result,outDir,{includeNativeGerber=true,includeStep3D=false,signal}={}){
  const destination=manufactureDestination(outDir),files={ok:true,gerberFiles:[]}
  if(includeNativeGerber){
    const bytes=Buffer.from(result.gerberBase64,'base64')
    const zip=await JSZip.loadAsync(bytes)
    const gerberFiles=Object.keys(zip.files).filter(k=>!zip.files[k].dir)
    if(!gerberFiles.length)throw Error('Gerber 压缩包为空')
    const csv=encoded=>'\uFEFF'+decodeJlcText(Buffer.from(encoded,'base64'))
    signal?.throwIfAborted()
    const gerberZip=destination('Gerber_JLCEDA.zip'),bomFile=destination('BOM_JLCEDA.csv'),cplFile=destination('CPL_JLCEDA.csv')
    atomicWrite(gerberZip,bytes)
    atomicWrite(bomFile,csv(result.bomBase64))
    atomicWrite(cplFile,csv(result.pnpBase64))
    Object.assign(files,{gerberZip,gerberFiles,bomFile,cplFile})
  }
  if(includeStep3D){
    signal?.throwIfAborted()
    const step=Buffer.from(result.stepBase64||'','base64')
    if(!step.length||!step.includes('ISO-10303-21;')){
      if(!includeNativeGerber)throw Error('STEP 模型为空或格式无效')
      files.stepNote='STEP 模型缺失或格式无效'
    }else{
      const file=destination('Board_3D.step')
      atomicWrite(file,step)
      files.step3DFile=file
    }
  }
  return files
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
