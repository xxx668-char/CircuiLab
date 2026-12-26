import fs from 'node:fs'
import path from 'node:path'
import {execFile} from 'node:child_process'
import {promisify} from 'node:util'
import {sha256,transformEpcb} from './modular-edit.js'
import {parseBoardText,records} from './board-loader.js'
import {kicadStatus,runKicadDrc} from './kicad-bridge.js'
import {edaStatus,runNativeJlcDrc,openHeadlessSession,invokeSession,closeSession} from './jlc-bridge.js'
import {workspaceFile,safeCleanup} from '../runtime/project-store.js'

const nativeTools={kicadStatus,edaStatus,runNativeJlcDrc,runKicadDrc,
  async kicadVersion(exe,{signal,dataDir}){
    const {stdout}=await promisify(execFile)(exe,['version'],{
      windowsHide:true,signal,timeout:15000,cwd:dataDir,env:{...process.env,KICAD_CONFIG_HOME:dataDir}
    })
    return stdout.trim()
  }
}

const fileHash=f=>sha256(fs.readFileSync(f))
const finiteCount=n=>Number.isSafeInteger(n)&&n>=0
const version=v=>typeof v==='string'&&/^\d+\.\d+[\w.+-]{0,64}$/.test(v)?v:null
const invalid=(code,message)=>({code,message})
function kiRules(file,root){
  const stem=path.basename(file,path.extname(file))
  const pro=workspaceFile(root,stem+'.kicad_pro'),dru=workspaceFile(root,stem+'.kicad_dru')
  if(!fs.existsSync(pro))return invalid('RULES_MISSING','缺少与板图同名的 KiCad 工程规则文件 .kicad_pro')
  const settings=JSON.parse(fs.readFileSync(pro,'utf8').replace(/^\uFEFF/,'')).board?.design_settings
  if(!Number.isFinite(settings?.rules?.min_track_width)||settings.rules.min_track_width<0||
     !Number.isFinite(settings.rules.min_clearance)||settings.rules.min_clearance<0)
    return invalid('RULES_MISSING','KiCad 工程缺少最小线宽或铜间距约束')
  const custom=fs.existsSync(dru)
  return {rules:custom?'kicad_pro+kicad_dru':'kicad_pro',
    ruleFiles:[pro,...custom?[dru]:[]],minWidthMm:settings.rules.min_track_width,minClearanceMm:settings.rules.min_clearance}
}
function jlcRules(file,root,source){
  const entries=fs.readdirSync(root,{recursive:true,withFileTypes:true})
  if(entries.some(e=>e.isSymbolicLink()))throw Error('工程链接无效')
  const manifests=entries.filter(e=>e.isFile()&&/\.eprj3$/i.test(e.name)&&!path.relative(root,e.parentPath))
  if(!manifests.length)return invalid('PROJECT_MISSING','缺少嘉立创工程文件 .eprj3，请从完整工程生成修复副本')
  const boards=entries.filter(e=>e.isFile()&&/\.epcb2$/i.test(e.name))
  if(manifests.length!==1||boards.length!==1||path.relative(path.join(boards[0].parentPath,boards[0].name),file))
    return invalid('PROJECT_AMBIGUOUS','请使用仅包含当前板图的独立嘉立创工程')
  const manifest=workspaceFile(root,manifests[0].name)
  const project=JSON.parse(fs.readFileSync(manifest,'utf8').replace(/^\uFEFF/,''))
  const rows=records(source)
  const heads=rows.filter(r=>r.type==='DOCHEAD'&&r.data?.docType==='PCB')
  const doc=heads[0]?.data?.uuid
  const pcb=project.profile?.pcbs?.[doc],meta=rows.find(r=>r.index>heads[0]?.index&&r.type==='META')?.data
  if(heads.length!==1||!doc||!pcb?.board||pcb.uuid!==doc||!project.profile?.boards?.[pcb.board]||
    Object.keys(project.profile.pcbs).length!==1||meta?.board!==pcb.board||meta?.title!==pcb.title||
    path.relative(file,path.join(root,'pcb',pcb.title+'.epcb2')))
    return invalid('PROJECT_MISMATCH','板图标识与嘉立创工程不匹配，请重新生成副本')
  // JLCEDA stores local overrides inside the PCB. In their absence the native
  // engine uses its own version-specific defaults, not a board house profile.
  const explicit=rows.some(r=>r.index>heads[0].index&&r.type==='RULE')
  return {rules:explicit?'jlceda_project':'jlceda_native_defaults',ruleFiles:[manifest]}
}

// A native save can also rewrite editor metadata and round coordinates. Only
// accept computed fill data tied to the same unlocked copper boundaries.
export function mergeJlcFills(original,saved){
  const pathValid=paths=>Array.isArray(paths)&&paths.length>0&&paths.every(points=>
    Array.isArray(points)&&points.length>=4&&Number.isFinite(points[0])&&Number.isFinite(points[1])&&
    points.every(v=>Number.isFinite(v)||v==='L'||v==='ARC'))
  function index(text){
    const all=records(text),start=all.findIndex(r=>r.type==='DOCHEAD'&&r.data?.docType==='PCB')
    if(start<0||all.slice(start+1).some(r=>r.type==='DOCHEAD'))throw Error('需要唯一的 PCB 文档')
    const rows=all.slice(start),pours=new Map(),fills=new Map()
    for(const {type,id,data} of rows){
      if(type==='POUR'){
        if(!id||data.locked||data.groupId||pours.has(id))throw Error('不支持重建锁定、分组或标识不清的铺铜')
        if(typeof data.netName!=='string'||!data.netName.trim()||!Number.isInteger(data.layerId)||
           data.layerId<=0||!pathValid(data.path)||!Number.isFinite(data.width)||data.width<0)
          throw Error('铺铜边界、网络或层信息不完整')
        pours.set(id,data)
      }
      if(type==='POURED'){
        const key=JSON.parse(id)
        if(!Array.isArray(key)||key.length!==2||key[0]!=='POURED'||fills.has(key[1])||
          !Array.isArray(data.pourFill)||!data.pourFill.length||
          data.pourFill.some(f=>!pathValid(f?.path)||typeof f.fill!=='boolean'||
            !Number.isFinite(f.strokeWidth)||f.strokeWidth<0))throw Error('铺铜填充记录不完整')
        fills.set(key[1],data.pourFill)
      }
    }
    if(!pours.size||pours.size!==fills.size||[...pours.keys()].some(id=>!fills.has(id)))
      throw Error('铺铜与填充数量或标识不匹配')
    return {pours,fills,doc:all[start].data.uuid,start:all[start].index}
  }
  const old=index(original),next=index(saved)
  if(!old.doc||old.doc!==next.doc||old.pours.size!==next.pours.size)throw Error('重铺铜后文档或铜区不匹配')
  for(const [id,p] of old.pours){
    const q=next.pours.get(id)
    if(!q||['partitionId','netName','layerId','path','width','order','keepIsland','pourType'].some(k=>JSON.stringify(p[k])!==JSON.stringify(q[k])))
      throw Error('重铺铜后铜区边界、规则或网络发生变化')
  }
  const text=transformEpcb(original,r=>{
    if(r.index>old.start&&r.type==='POURED')return {...r.data,pourFill:next.fills.get(JSON.parse(r.id)[1])}
  })
  return {text,count:old.pours.size}
}

// The caller creates a dedicated, disposable clone for the editor and opens
// another byte-exact copy for DRC after this session has closed.
export async function rebuildMentorFills({projectRoot,file,signal,withEdaLock}){
  if(!edaStatus().available)return {status:'pending',code:'TOOL_MISSING',message:'缺少嘉立创 CLI，未执行重铺铜或检查'}
  const original=fs.readFileSync(file,'utf8')
  const config=jlcRules(file,projectRoot,original)
  if(config.code)return {status:config.code==='PROJECT_MISMATCH'?'failed':'pending',...config}
  const {count}=mergeJlcFills(original,original)
  return withEdaLock(async()=>{
    const session=await openHeadlessSession(config.ruleFiles[0],{dataDir:projectRoot,signal})
    try{
      const result=await invokeSession(session.sessionId,`
        const pcb=(await eda.dmt_Board.getAllBoardsInfo()).find(b=>b.pcb)?.pcb
        const tab=await eda.dmt_EditorControl.openDocument(pcb.uuid)
        if(!tab||!await eda.dmt_EditorControl.waitForDocumentReady(tab,25000)||
           (await eda.dmt_SelectControl.getCurrentDocumentInfo())?.uuid!==pcb.uuid)throw Error('PCB 未就绪')
        const fills=await eda.pcb_PrimitivePour.rebuildAllCopperRegions()
        return {count:fills.length,saved:await eda.pcb_Document.save()}`,{},{signal})
      if(!result.saved||result.count!==count)throw Error('原生重铺铜结果不完整')
    }finally{await closeSession(session.sessionId)}
    return mergeJlcFills(original,fs.readFileSync(file,'utf8'))
  },signal)
}

// Only called with a disposable project clone. The caller separately verifies
// the persistent source, candidate and rule snapshots around this operation.
export async function verifyMentorNative({file,projectRoot,withEdaLock,signal},tools=nativeTools){
  signal?.throwIfAborted()
  const root=path.resolve(projectRoot),board=workspaceFile(root,file),name=path.basename(board)
  const ki=/\.kicad_pcb$/i.test(name)
  const base={tool:ki?'kicad':'jlceda',toolVersion:null,drcCount:null,unconnected:null,readback:false,
    erc:'not_run',ercErrorCount:null,ercWarningCount:null}
  const result=(status,code,message)=>({...base,status,code,message,checkedAt:new Date().toISOString()})
  if((ki&&path.relative(root,path.dirname(board)))||(!ki&&!/\.epcb2$/i.test(name)))throw Error('板图类型或位置无效')
  const bytes=fs.readFileSync(board),source=bytes.toString('utf8')
  base.pcbHash=sha256(bytes)
  const tool=ki?tools.kicadStatus():tools.edaStatus()
  let config
  try{config=ki?kiRules(board,root):jlcRules(board,root,source)}
  catch{return result('failed','RULES_INVALID','工程或规则文件无法解析，请重新检查副本')}
  if(config.code)base.contextIssue=config.code
  if(!tool.available)return result('pending','TOOL_MISSING','未检测到 '+(ki?'KiCad CLI':'嘉立创专业版 CLI')+'，原生 DRC 待验证'+(config.code?'。'+config.message:''))
  if(config.code)return result(config.code==='PROJECT_MISMATCH'?'failed':'pending',config.code,config.message)
  const {ruleFiles,...profile}=config
  Object.assign(base,profile)
  const rules=ruleFiles.map(fileHash)
  base.rulesHash=sha256(JSON.stringify(rules))
  const dataDir=fs.mkdtempSync(path.join(root,'mentor-drc-'))
  try{
    const opts={signal,dataDir,withEdaLock}
    if(ki)base.toolVersion=version(await tools.kicadVersion(tool.exe,opts))
    const check=ki?await tools.runKicadDrc(board,opts):await tools.runNativeJlcDrc(root,opts)
    signal?.throwIfAborted()
    if(check?.available===false)return result('pending','TOOL_MISSING','未检测到原生检查工具，DRC 待验证')
    if(!ki){
      base.toolVersion=version(check?.edaVersion)
      if(finiteCount(check?.ercErrorCount)&&finiteCount(check?.ercWarningCount)){
        base.ercErrorCount=check.ercErrorCount
        base.ercWarningCount=check.ercWarningCount
        base.erc=check.ercErrorCount||check.erc==='failed'?'failed':check.erc==='passed'?'passed':'not_run'
      }
    }
    const after=fs.readFileSync(board)
    if(sha256(after)!==base.pcbHash||ruleFiles.some((f,i)=>fileHash(f)!==rules[i]))
      return result('failed','INPUT_CHANGED','原生检查期间板图或工程文件发生变化，检查结果无效')
    const read=parseBoardText(after.toString('utf8'),name)
    base.readback=true
    base.counts={components:read.components.length,tracks:read.tracks.length,vias:read.vias.length,pads:read.pads.length,layers:read.layers.length}
    if(!finiteCount(check?.drcCount)||!finiteCount(check?.ratlineCount)||typeof check?.passed!=='boolean')
      return result('failed','CHECK_INCOMPLETE','原生 DRC 或未连接统计不完整，请重新检查')
    base.drcCount=check.drcCount
    base.unconnected=check.ratlineCount
    if(!check.passed||base.drcCount||base.unconnected)
      return result('failed','CHECK_FAILED','原生 DRC 未通过，违规 '+base.drcCount+' 项，未连接 '+base.unconnected+' 条')
    if(!base.toolVersion)return result('failed','VERSION_MISSING','原生检查缺少工具版本，无法绑定结果')
    return result('passed','CHECK_PASSED','原生 DRC 通过，未连接 0 条，已回读板图'+
      (base.rules==='jlceda_native_defaults'?'。采用当前嘉立创版本的默认规则':'')+
      (base.erc==='failed'?'。原理图 ERC 仍有错误，请单独检查':''))
  }catch(error){
    signal?.throwIfAborted()
    if(error.name==='AbortError')throw error
    return result('failed','CHECK_ERROR','原生检查未能完成，请检查工程格式、工具版本及后台会话后重试')
  }finally{safeCleanup(dataDir)}
}
