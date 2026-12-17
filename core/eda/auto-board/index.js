import fs from 'node:fs'
import path from 'node:path'
import {atomicWrite,redact,safeCleanup} from '../../runtime/project-store.js'
import {parseBoardText,validateSchematic,sexpr} from '../board-loader.js'
import * as cli from '../jlc-bridge.js'
import {runKicadDrc} from '../kicad-bridge.js'
import {makeBlank} from './blank.js'
import {member,digest} from './native.js'
import {runSchematicErc} from './erc.js'
import {createSheet,importSheet} from './sheet.js'
import {importedBoard,encodeBoard} from './format.js'
import {placeBoard} from './placement.js'
import {routeBoard,LayoutConflict} from './router.js'
import {checkLayout} from './measure.js'
import {localCatalog,synthesizeKicad} from './kicad.js'
import {signoff} from './accept.js'
import {parseDrcFeedback,buildRepairAttempt} from './drc-repair.js'

const save=(workspace,name,value)=>atomicWrite(path.join(workspace,'agent',name),
  typeof value==='string'?value:JSON.stringify(redact(value),null,2))
const direct=fn=>fn()
const model=async(client,prompt,signal)=>{
  if(!client)throw Error('需要模型或完整的结构化设计方案')
  const response=await client({prompt,signal})
  return redact(response.design||response)
}
function normalize(input,catalog,layers){
  const refs=new Set(),nets=new Set()
  let pinCount=0
  if(!Array.isArray(input.parts)||!input.parts.length||input.parts.length>100)throw Error('请提供 1 至 100 个器件')
  const parts=input.parts.map((c,i)=>{
    const item=catalog.find(d=>d.part===c.part)
    if(!item)throw Error(c.ref+' 未找到已核验料号 '+c.part)
    if(!/^[A-Z][A-Z0-9_]{0,12}\d$/.test(c.ref)||refs.has(c.ref))throw Error('位号重复或无效 '+c.ref)
    refs.add(c.ref)
    const pins=Object.fromEntries(item.pins.map(({pinNumber},j)=>{
      const net=String(c.pins?.[pinNumber]??c.nets?.[j]??'')
      if(net&&!/^[A-Za-z0-9_+.\/-]{1,40}$/.test(net))throw Error(c.ref+' 网络名称无效')
      if(net)nets.add(net)
      pinCount++
      return [pinNumber,net]
    }))
    if(Object.keys(c.pins||{}).some(k=>!Object.hasOwn(pins,k)))throw Error(c.ref+' 引脚与器件库不符')
    const x=c.x??(i%4-1.5)*6,y=c.y??(1-Math.floor(i/4))*5,rotation=c.rotation??0
    if(![x,y,rotation].every(Number.isFinite)||rotation%90)throw Error('布局参数无效')
    return {...c,x,y,rotation,role:String(c.role||item.name),group:String(c.group||'电路'),device:item.name,
      footprint:item.footprint,pins,pinNames:Object.fromEntries(item.pins.map(p=>[p.pinNumber,p.pinName]))}
  })
  const {width=40,height=30}=input
  if(![2,4].includes(input.layers??2))throw Error('板层数仅支持 2 或 4')
  if(![width,height].every(n=>Number.isFinite(n)&&n>=6&&n<=200))throw Error('板框尺寸无效')
  return {...input,layers:layers===4||input.layers===4?4:2,name:String(input.name||'Circuit'),width,height,parts,pinCount,netCount:nets.size}
}
function kicadPlan(source){
  validateSchematic(source.schematic||'')
  const board=parseBoardText(source.pcb||'','module.kicad_pcb')
  const instances=sexpr(source.schematic,'kicad_sch').filter(o=>o[0]==='symbol')
  if(!board.components.length||board.components.length!==instances.length)throw Error('KiCad 原理图与 PCB 器件数量不符')
  const catalogPreview=board.components.map((c,i)=>{
    const pads=board.pads.filter(p=>p.ref===c.ref)
    const symbol=instances.find(o=>o.some(a=>a[0]==='property'&&a[1]==='Reference'&&a[2]===c.ref))||instances[i]
    const ref=symbol.find(a=>a[0]==='property'&&a[1]==='Reference')?.[2]
    if(ref&&ref!==c.ref||!pads.length||pads.some(p=>!Number.isFinite(p.x+p.y+p.w+p.h)||p.w<=0||p.h<=0))throw Error('KiCad 位号或焊盘校验失败')
    return {ref:c.ref,role:c.value,footprint:c.footprint,part:'KiCad',pins:pads.map(p=>({pinNumber:p.num,pinName:p.net})),previewPads:pads}
  })
  return {source,board,catalogPreview,backend:'KiCad'}
}
export async function prepareDesign({prompt,client,componentPlan,lookup=cli.lookupCatalog,withEdaLock=direct,
  workspace,signal,target='auto',layers,emit=()=>{}}){
  signal?.throwIfAborted()
  const request=typeof prompt==='string'?prompt:JSON.stringify(prompt)
  const structured=componentPlan||(typeof prompt==='object'?prompt:null)
  const offline=target.toLowerCase()==='kicad'||lookup===cli.lookupCatalog&&!cli.edaStatus().available
  const initial=structured||await model(client,(offline?
    '优先返回 design 对象，含 width,height (mm) 和 parts 数组，每项有 ref,value,footprint,pins (引脚号到网络名映射),x,y（板中心为原点）。支持常规两端 R/C/L/D 的 0402 至 1206 封装。其他元件需提供可靠的 footprintSource 或 pads 数组 (num,x,y,w,h 毫米)，否则给出含嵌入符号库与完整封装的 KiCad schematic 和 pcb 源码。':
    '为嘉立创电路设计提供 queries 字符串数组，含所有所需器件的 C 编号或精确型号。')+request,signal)
  let prepared
  if(offline&&initial.parts?.length){
    const parts=initial.parts.map(c=>({...c,part:c.part||c.ref}))
    const catalog=localCatalog(parts)
    const design=normalize({...initial,parts},catalog,layers)
    const erc=runSchematicErc(design,catalog)
    if(!erc.ok)throw Error('ERC 未通过 '+erc.errors.join('，'))
    prepared={design,catalog,backend:'KiCad',catalogPreview:design.parts.map(({ref,role,part})=>({...catalog.find(d=>d.part===part),ref,role}))}
  }else if(offline||target==='auto'&&initial.pcb&&initial.schematic){
    prepared=kicadPlan(initial.pcb?initial:await model(client,'按此方案生成完整 KiCad schematic 和 pcb 源码 '+JSON.stringify(initial),signal))
  }else{
    const queries=initial.queries||initial.parts?.map(p=>p.part)
    if(!queries?.length)throw Error('缺少器件检索条件')
    emit('step',{steps:[{node:'library',label:'核验云端器件与焊盘',status:'active'}]})
    const catalog=await lookup([...new Set(queries)],{withEdaLock,dataDir:path.join(workspace,'agent','catalog'),signal})
    if(!catalog.length)throw Error('未检索到具备完整制造商和符号信息的器件')
    const spec='返回 design 对象，含 name,width,height (mm),parts 数组，可选 layers (2 或 4，默认 2) 和 innerPowerNet (如 3V3、5V)。每项 ref,part (仅选已核验 C 编号),role,group,x,y (板中心为原点),rotation (90度倍数),pins (引脚号到网络名的映射，未接用空字符串，公共地 GND)。'+request+
      JSON.stringify(catalog.map(({part,name,footprint,pins})=>({part,name,footprint,pins:pins.map(p=>[p.pinNumber,p.pinName])})))
    let input=initial.parts?.every(p=>p.pins||p.nets)?initial:await model(client,spec,signal)
    let design
    for(let i=0;i<3;i++){
      try{
        design=normalize(input,catalog,layers)
        const erc=runSchematicErc(design,catalog)
        if(!erc.ok)throw Error('ERC 未通过 '+erc.errors.join('，'))
        break
      }catch(e){
        if(i===2||!client)throw e
        input=await model(client,spec+' 修正以下问题 '+e.message+JSON.stringify(input),signal)
      }
    }
    const catalogPreview=design.parts.map(({ref,role,part})=>({...catalog.find(d=>d.part===part),ref,role}))
    prepared={design,catalog,catalogPreview,backend:'JLCEDA'}
  }
  const {catalogPreview,backend}=prepared
  const plan={title:request.split('\n')[0].slice(0,100),summary:backend+' · '+catalogPreview.length+' 个器件',
    catalogPreview,backend,layers:prepared.design?.layers??prepared.board?.layers.length}
  save(workspace,'bom.json',catalogPreview)
  save(workspace,'plan.md','# '+redact(plan.title)+'\n\n'+plan.summary+'\n\n'+catalogPreview.map(p=>[p.ref,p.role,p.part,p.footprint,p.pins.length+' 引脚'].join(' · ')).join('\n'))
  return {...prepared,plan}
}
function kicadSvg(board){
  const esc=v=>String(v).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('"','&quot;')
  let y=20
  const cells=board.components.map((c,i)=>{
    const pins=board.pads.filter(p=>p.ref===c.ref),h=46+22*pins.length
    const x=20+(i%3)*260
    if(i&&i%3===0)y+=65+22*Math.max(...board.components.slice(i-3,i).map(a=>board.pads.filter(p=>p.ref===a.ref).length))
    return '<g data-ref="'+esc(c.ref)+'" x="'+x+'" y="'+y+'" width="225" height="'+h+'" transform="translate('+x+' '+y+')"><rect width="158" height="'+h+'" fill="#ecf5ff" stroke="#24588b"/><text x="10" y="23">'+esc(c.ref+'  '+c.value)+'</text>'+
      pins.map((p,j)=>'<g transform="translate(0 '+(46+22*j)+')"><path d="M135 0h40" stroke="#057765"/><text x="112" y="4">'+esc(p.num)+'</text><text x="179" y="4">'+esc(p.net||'NC')+'</text></g>').join('')+'</g>'
  })
  return '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 800 '+(y+85+22*Math.max(...board.components.map(c=>board.pads.filter(p=>p.ref===c.ref).length)))+'">'+cells.join('')+'</svg>'
}
export async function designBoardOnJlc(options){
  const {workspace,emit=()=>{},signal=new AbortController().signal,withEdaLock=direct,requireApproval,waitApproval}=options
  const prepared=options.prepared||await prepareDesign({...options,signal})
  const {design,catalog,backend,plan}=prepared
  if(!options.prepared)emit('plan',{...plan,plan})
  if(requireApproval){
    if(!waitApproval)throw Error('需要确认器件清单')
    if(await waitApproval(plan)===false)throw Error('已取消设计')
  }
  signal.throwIfAborted()
  const dir=path.join(options.revision>1?options.revisionDir:workspace,'board'),steps=[]
  fs.mkdirSync(dir,{recursive:true})
  const progress=(stage,label,summary)=>{
    steps.push({node:'board_'+stage,label,summary,status:'done',matchedSkills:plan?.matchedSkills})
    emit('step',{steps,progress:Math.min(96,stage*8)})
  }
  let report,board,artifact,svg
  const repairHistory=[]
  if(backend==='KiCad'){
    let geometry
    if(!prepared.source){
      const synthesized=await synthesizeKicad(design,catalog,signal)
      geometry=synthesized.geometry
      Object.assign(prepared,kicadPlan(synthesized))
    }
    board=prepared.board
    artifact=['pcb','schematic'].map((k,i)=>{
      const file=path.join(dir,i?'module.kicad_sch':'module.kicad_pcb')
      atomicWrite(file,prepared.source[k])
      return file
    })
    svg=kicadSvg(board)
    report=await withEdaLock(()=>runKicadDrc(artifact[0],{signal}),signal)
    if(geometry)report.geometry=geometry
  }else{
    const erc=runSchematicErc(design,catalog)
    if(!erc.ok)throw Error(erc.errors.join('，'))
    const ids=makeBlank(dir)
    const ctx={cli,ids,dir,signal,progress,frame:({stage,title,detail})=>progress(stage,title,detail)}
    const {finalSheet,schHash}=await withEdaLock(async()=>{
      const layout=await createSheet(ctx,design,catalog)
      return importSheet(ctx,design,layout)
    },signal)
    svg=finalSheet.svg
    const pcb=path.join(dir,member),input=fs.readFileSync(pcb,'utf8'),original=importedBoard(input,design)
    const attempts=[]
    let prevFeedback
    for(let attempt=0;attempt<4;attempt++){
      signal.throwIfAborted()
      const repair=buildRepairAttempt(prevFeedback,attempt)
      let layout,geometry
      const trial=path.join(fs.mkdtempSync(path.join(workspace,'agent','layout-')),'board')
      try{
        layout=placeBoard(original,design,attempt,repair)
        Object.assign(layout,{diffPairs:design.diffPairs,repairAvoid:repair.repairAvoid,
          priorityNets:repair.priorityNets,clearanceBoostMm:repair.clearanceBoostMm,stitchGnd:design.stitchGnd})
        await routeBoard(layout,{attempt,signal,onNet:({net,lines})=>progress(7,'布线 '+net,lines+' 段')})
        geometry=checkLayout(layout)
        if(!layout.paths.length||geometry.errors.length)throw new LayoutConflict('几何预检失败 '+JSON.stringify(geometry.errors.slice(0,3)),{errors:geometry.errors.slice(0,12)})
        fs.cpSync(dir,trial,{recursive:true})
        atomicWrite(path.join(trial,member),encodeBoard(original,layout))
        const proof=await withEdaLock(()=>signoff({...ctx,dir:trial},layout,design,original,schHash),signal)
        const drc=await cli.runNativeJlcDrc(trial,{withEdaLock,signal,dataDir:path.dirname(trial)})
        if(!drc.passed)throw new LayoutConflict('原生 DRC 复核失败',drc)
        board=parseBoardText(proof.text,member)
        if(layout.layers===4&&!['TOP','BOTTOM','INNER_1','INNER_2'].every(layer=>board.layers.includes(layer)))
          throw Error('四层铜箔读回不完整')
        if(board.components.length!==design.parts.length||board.tracks.length!==layout.paths.length||board.vias.length!==layout.vias.length)
          throw Error('PCB 图元读回不符')
        if(digest(fs.readFileSync(pcb))!==digest(input)||digest(fs.readFileSync(path.join(trial,member)))!==proof.sha)throw Error('板图校验失败')
        fs.cpSync(trial,dir,{recursive:true})
        artifact={file:pcb,sha256:proof.sha,project:path.join(dir,'Circuit.eprj3')}
        repairHistory.push({attempt,repair,passed:true})
        save(workspace,'drc-repair-log.json',repairHistory)
        report={...drc,geometry,attempts,readback:true,schHash,pcbHash:proof.sha,innerPowerNet:layout.innerPowerNet}
        break
      }catch(e){
        attempts.push({error:e.message,...e.diagnostics})
        prevFeedback=parseDrcFeedback(e,layout)
        repairHistory.push({attempt,repair,passed:false,feedback:prevFeedback})
        save(workspace,'drc-repair-log.json',repairHistory)
        save(workspace,'drc-report.json',{backend,passed:false,attempts,repairHistory,layers:design.layers||2,
          geometry,diffPairs:geometry?.diffPairs||[]})
        if(!(e instanceof LayoutConflict)||attempt===3)throw e
        progress(5,'调整布局并重试',prevFeedback.summary)
      }finally{safeCleanup(path.dirname(trial))}
    }
  }
  Object.assign(report,{repairHistory,diffPairs:report.geometry?.diffPairs||[],layers:design?.layers||Math.max(2,board.layers?.length||0)})
  save(workspace,'schematic-preview.svg',svg)
  save(workspace,'drc-report.json',{backend,...report})
  const summary=backend+' · '+board.components.length+' 个器件 · '+(report.available===false?'仅通过结构检查，未运行原生 DRC':
    'DRC '+report.drcCount+' 项，飞线 '+report.ratlineCount+' 条'+(report.passed?'，复核通过':'，需修复'))
  save(workspace,'report.md','# '+summary)
  return {summary,board,artifact,backend,report,plan,...report}
}
