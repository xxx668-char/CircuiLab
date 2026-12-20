import {restoreLayoutBoard} from './transfer-checkpoint.js'
import {assertRoutingHashes,hashRoutingInputs,sealRoutingCheckpoint} from './routing-checkpoint.js'
import {designAttemptSummary,DESIGN_ATTEMPTS} from '../../agent/task-summary.js'
import {tidyRoutes,layoutReview,widenPowerRoutes} from './layout-review.js'
import {signalReview,profiles} from './signal-review.js'
import {searchTerms,requirements,verifyRequest,circuitGraph,localDesignTarget} from './circuit-ir.js'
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
import {routeBoard,LayoutConflict,routePolicy} from './router.js'
import {checkLayout} from './measure.js'
import {localCatalog,synthesizeKicad} from './kicad.js'
import {synthesizeAltium} from './altium.js'
import {planSchematicTopology,renderSchematicSvg} from './schematic-layout.js'
import {signoff} from './accept.js'
import {parseDrcFeedback,buildRepairAttempt} from './drc-repair.js'
import {checkDip40Pads,dip40Pitch,dip40Spacing,stm32PackageSource} from './package-fit.js'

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
    const autoCoord=c.x==null||c.y==null,autoRotation=c.rotation==null
    const x=c.x??(i%4-1.5)*6,y=c.y??(1-Math.floor(i/4))*5,rotation=c.rotation??0
    if(![x,y,rotation].every(Number.isFinite)||rotation%90)throw Error('布局参数无效')
    return {...c,x,y,rotation,autoCoord,autoRotation,role:String(c.role||item.name),group:String(c.group||'电路'),device:item.name,
      footprint:item.footprint,pins,pinNames:Object.fromEntries(item.pins.map(p=>[p.pinNumber,p.pinName]))}
  })
  const {width=40,height=30}=input
  if(![2,4].includes(input.layers??2))throw Error('板层数仅支持 2 或 4')
  if(![width,height].every(n=>Number.isFinite(n)&&n>=6&&n<=200))throw Error('板框尺寸无效')
  return {...input,moduleFit:undefined,layers:layers===4||input.layers===4?4:2,name:String(input.name||'Circuit'),width,height,parts,pinCount,netCount:nets.size}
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
const DESIGN_MILESTONES=[
  ['selection','解析需求与选型'],
  ['library','核验器件库与封装'],
  ['wiring','引脚分配与原理图 ERC'],
  ['sheet','绘制原理图与网络'],
  ['transfer','原理图转 PCB'],
  ['route','自动布局与布线'],
  ['drc','几何预检与原生 DRC 验收'],
]
const seedMilestones=(active='selection')=>DESIGN_MILESTONES.map(([node,label],i)=>{
  const activeIdx=DESIGN_MILESTONES.findIndex(([n])=>n===active)
  return {node,label,milestone:true,status:i<activeIdx?'done':i===activeIdx?'active':'pending'}
})
export async function prepareDesign({prompt,client,componentPlan,lookup=cli.lookupCatalog,withEdaLock=direct,
  workspace,revisionDir,userRequest,profile,lockedLayers=false,signal,target='auto',layers,emit=()=>{}}){
  signal?.throwIfAborted()
  const constraints=requirements(userRequest??(typeof prompt==='string'?prompt:''))
  const rule=Object.hasOwn(profiles,profile)?profiles[profile]:null
  const request=(typeof prompt==='string'?prompt:JSON.stringify(prompt))+(rule?'\n四层设计策略 '+rule.title+' · '+rule.hint:'')+
    (constraints.dip40?'\n机械约束：DIP40 模块，两条 C50981 单排直插排针 J1、J2，各20脚。J1下排自左向右、J2上排自右向左，排距15.24mm，脚距2.54mm。主控使用 STM32F103C8T6 的 LQFP-48，逐脚使用数据手册引脚名称。未指定引出顺序时按主控物理脚序就近扇出，减少交叉。禁止改用四条10脚或双排座。KiCad 也必须提供结构化 parts 和可核对的封装焊盘、pinNames。':'')
  const structured=componentPlan||(typeof prompt==='object'?prompt:null)
  target=localDesignTarget(constraints,structured,target)
  const normTarget=String(target||'auto').toLowerCase()
  const isAltium=normTarget==='altium'
  const isKicad=normTarget==='kicad'
  if(normTarget==='jlc'&&lookup===cli.lookupCatalog&&!cli.edaStatus().available)throw Error('指定嘉立创不可用，请检查后台服务')
  const offline=isKicad||isAltium||lookup===cli.lookupCatalog&&!cli.edaStatus().available
  if(!structured)emit('step',{progress:1,steps:seedMilestones('selection')})
  let initial=structured||await model(client,(offline?
    '优先返回 design 对象，含 width,height (mm) 和 parts 数组，每项有 ref,value,footprint,pins (引脚号到网络名映射),x,y（板中心为原点）。支持常规两端 R/C/L/D 的 0402 至 1206 封装。其他元件需提供可靠的 footprintSource 或 pads 数组 (num,x,y,w,h 毫米)，否则给出含嵌入符号库与完整封装的 KiCad schematic 和 pcb 源码。':
    '仅返回 {summary,queries}。为嘉立创提供所需器件的 queries 数组，请严格使用检索字符串而非猜测料号，优先精确型号及常用阻容规格（如 10uF 0805），C编号需有把握。每项尽量短，避免重复和泛词。包括电源、端口及外围器件。需求：')+request,signal)
  let prepared
  if(offline&&initial.parts?.length){
    const parts=initial.parts.map(c=>({...c,part:c.part||c.ref}))
    const catalog=localCatalog(parts)
    const design=normalize({...initial,parts},catalog,layers)
    if(lockedLayers)design.layers=layers
    if(!structured||constraints.dip40||constraints.localOnly)verifyRequest(design,catalog,constraints)
    const erc=runSchematicErc(design,catalog)
    if(!erc.ok)throw Error('ERC 未通过 '+erc.errors.join('，'))
    const backendName=isAltium?'Altium Designer':'KiCad'
    prepared={design,catalog,backend:backendName,catalogPreview:design.parts.map(({ref,role,part})=>({...catalog.find(d=>d.part===part),ref,role}))}
  }else if(offline||target==='auto'&&initial.pcb&&initial.schematic){
    if(constraints.dip40)throw Error('DIP40 需要结构化设计以核对 STM32 引脚和两排直插封装，请提交包含 parts、pinNames 和焊盘的方案')
    prepared=kicadPlan(initial.pcb?initial:await model(client,'按此方案生成完整 KiCad schematic 和 pcb 源码 '+JSON.stringify(initial),signal))
  }else{
    let catalog=[]
    const searched=new Set()
    const add=async queries=>{
      if(!Array.isArray(queries)||!queries.length||queries.length>48||queries.some(q=>typeof q!=='string'||!q.trim()))throw Error('缺少器件检索条件')
      emit('step',{progress:catalog.length?4:2,steps:[{node:'library',label:'核验云端器件与焊盘',status:'active'}]})
      const terms=structured?[...new Set(queries)]:searchTerms(queries)
      if((constraints.dip40||initial.dip40)&&!catalog.length){
        // Some regional libraries only return this header on name search.
        terms.unshift('C50981','2.54-1*20P直针')
        terms.length=Math.min(48,terms.length)
      }
      const fresh=[...new Set(terms)].filter(q=>!searched.has(q.trim().toLowerCase()))
      if(!fresh.length)return false
      const items=await lookup(fresh,{withEdaLock,dataDir:path.join(workspace,'agent','catalog'),signal})
      const before=catalog.length
      for(const term of fresh)searched.add(term.trim().toLowerCase())
      if(!structured)items.sort((a,b)=>Number(!terms.includes(a.part))-Number(!terms.includes(b.part)))
      catalog=[...new Map([...catalog,...items].map(d=>[d.part,d])).values()]
      return catalog.length>before
    }
    for(let n=0;n<3;n++){
      try{
        await add(initial.queries||initial.parts?.map(p=>p.part))
        if(catalog.length)break
        throw Error('未检索到具备完整制造商和符号信息的器件')
      }catch(e){
        if(n===2||!client||structured||signal?.aborted||!/检索|查询过长/.test(e.message))throw e
        initial=await model(client,'重新选型，返回 summary 和 queries 字符串数组，换用精确型号。'+request,signal)
      }
    }
    const spec=()=>('目标 '+(lockedLayers?layers+'层':'按需求决定层数')+'。必须覆盖需求。缺件时仅返回 summary 和 queries 追加检索。否则返回 summary 和 design。逐脚填写，未连接用空串。差分网络使用 diffPairs:[{pos,neg}]。有固定尺寸时 fixedSize:true。优先选目录最前的真实常用料号，阻容只用0603或0805贴片，LED选0603，避免插件和非标准大封装。使用C开头的电容位号和R开头的电阻位号。按引脚功能核对二极管方向。设计 MCU 最小系统板时，将 GPIO 排针合并为 1～2 条多针排针（如 1×20 或 2×10）加 1 个 SWD 口与 1 个电源口，避免拆成十几个 1×4 碎排针；48 脚主控板宽建议不小于 36 mm。布局时主控放在板中心 (0,0) 附近，接插件贴近板边，去耦电容紧贴主控对应电源脚，电阻/LED 沿信号流正交对齐排布，并按器件数量选择紧凑合理的板框尺寸。')+'返回 design 对象，含 name,width,height (mm),parts 数组，可选 layers (2 或 4，默认 2) 和 innerPowerNet (如 3V3、5V)。每项 ref,part (仅选已核验 C 编号),role,group,x,y (板中心为原点),rotation (90度倍数),pins (引脚号到网络名的映射，未接用空字符串，公共地 GND)。'+request+
      JSON.stringify(catalog.map(({part,name,manufacturerPart,footprint,pins})=>({part,name,manufacturerPart,footprint,pins:pins.map(p=>[p.pinNumber,p.pinName])})))
    const planning=(label,progress)=>emit('step',{progress,steps:[{node:'wiring',label,status:'active'}]})
    if(!structured)planning('正在为器件逐脚分配网络 · 已核验 '+catalog.length+' 个候选',4)
    let input=initial.parts?.every(p=>p.pins||p.nets)?initial:await model(client,spec(),signal)
    let design
    for(let i=0;i<3;i++){
      try{
        if(!input||typeof input!=='object')throw Error('设计内容必须是对象')
        if(input.queries?.length&&!input.parts){
          if(i===2)throw Error('模型仍未生成接线，请核对缺失器件 '+input.queries.slice(0,4).join('、').slice(0,125))
          const expanded=await add(input.queries)
          throw Error((expanded?'目录已更新':'相同请求没有新增候选')+'，请立即使用已核验目录返回完整 design 和逐脚连接，不要重复请求 queries。')
        }
        if(!structured&&Array.isArray(input.parts))for(const part of input.parts){
          const d=catalog.find(c=>c.part===part.part)
          if(d&&(!part.nets?d.pins.some(p=>typeof part.pins?.[p.pinNumber]!=='string'):part.nets.length!==d.pins.length))
            throw Error(part.ref+' 引脚数量不匹配，所有未接脚也须明确填空串')
        }
        design=normalize(input,catalog,layers)
        if(lockedLayers)design.layers=layers
        if(rule&&design.layers===4)design.profile=profile
        if(!structured||constraints.dip40)verifyRequest(design,catalog,constraints)
        const erc=runSchematicErc(design,catalog)
        if(!erc.ok){
          emit('step',{steps:[{node:'erc',label:'原理图电气检查',status:'retry',summary:erc.errors.join('，')}]})
          throw Error('ERC 未通过 '+erc.errors.join('，'))
        }
        break
      }catch(e){
        if(i===2||!client)throw e
        planning('修正选料或引脚分配 · '+(i+1)+'/2 · '+e.message.slice(0,64),5+i)
        input=await model(client,spec()+' 修正以下问题 '+e.message+JSON.stringify(input),signal)
      }
    }
    const catalogPreview=design.parts.map(({ref,role,part})=>({...catalog.find(d=>d.part===part),ref,role}))
    prepared={design,catalog,catalogPreview,backend:'JLCEDA'}
  }
  if(lockedLayers&&prepared.board&&prepared.board.layers.length!==layers)
    throw Error('生成板层数与指定层数不一致')
  const {catalogPreview,backend}=prepared
  const plan={title:request.split('\n')[0].slice(0,100),summary:backend+' · '+catalogPreview.length+' 个器件',
    catalogPreview,backend,layers:prepared.design?.layers??prepared.board?.layers.length,
    ...(prepared.design?.moduleFit?{physicalTarget:{...prepared.design.moduleFit,pitchMm:dip40Pitch,
      rowSpacingMm:dip40Spacing,source:stm32PackageSource}}:{})}
  if(!revisionDir)save(workspace,'bom.json',catalogPreview)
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
      pins.map((p,j)=>'<rect x="'+(x+135)+'" y="'+(y+40+22*j)+'" width="40" height="12" opacity="0" data-pin="'+encodeURIComponent(c.ref+"."+p.num)+'" data-net="'+encodeURIComponent(p.net||"")+'"/><g transform="translate(0 '+(46+22*j)+')"><path d="M135 0h40" stroke="#057765"/><text x="112" y="4">'+esc(p.num)+'</text><text x="179" y="4">'+esc(p.net||'NC')+'</text></g>').join('')+'</g>'
  })
  return '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 800 '+(y+85+22*Math.max(...board.components.map(c=>board.pads.filter(p=>p.ref===c.ref).length)))+'">'+cells.join('')+'</svg>'
}
export async function designBoardOnJlc(options){
  const {workspace,emit=()=>{},signal=new AbortController().signal,withEdaLock=direct,requireApproval,waitApproval}=options
  const transfer=options.routingTransfer?.layoutTransfer??options.layoutTransfer
  const routingCheckpoint=options.routingTransfer?.checkpoint
  const prepared=transfer?.prepared||options.prepared||await prepareDesign({...options,signal})
  const {design,catalog,backend,plan}=prepared
  if(!options.prepared)emit('plan',{...plan,plan})
  if(requireApproval){
    if(!waitApproval)throw Error('需要确认器件清单')
    if(await waitApproval(plan)===false)throw Error('已取消设计')
  }
  signal.throwIfAborted()
  const output=options.revisionDir||workspace
  fs.mkdirSync(path.join(output,'agent'),{recursive:true})
  save(output,'bom.json',prepared.catalogPreview)
  if(plan?.partEvidence)save(output,'part-evidence.json',plan.partEvidence)
  if(design){save(output,'connectivity.json',circuitGraph(design,catalog));save(output,'design.json',design);save(output,'erc-report.json',runSchematicErc(design,catalog))}
  const dir=path.join(output,'board'),steps=[]
  fs.mkdirSync(dir,{recursive:true})
  let percent=0
  const progress=(stage,label,summary,advance)=>{
    steps.push({node:'board_'+stage,label,summary,status:'done',matchedSkills:plan?.matchedSkills})
    if(typeof advance==='number')percent=Math.max(percent,advance)
    percent=Math.max(percent,({2:8,3:37,4:42,5:48,7:76,9:83,10:93})[stage]||stage*8)
    emit('step',{steps,progress:Math.min(96,percent)})
  }
  let report,board,artifact,svg
  const repairHistory=[]
  emit('step',{steps:seedMilestones('sheet'),progress:Math.max(percent,10)})
  if(backend==='Altium Designer'){
    await options.checkpoint?.('生成工程前',{final:true})
    emit('step',{steps:[{node:'sheet',label:'绘制原理图与网络',status:'active',summary:'生成 Altium ASCII 原理图与拓扑连线'}],progress:35})
    const synthesized=await synthesizeAltium(design,catalog,signal)
    board=parseBoardText(synthesized.pcb,'PCB1.PcbDoc')
    const physicalFit=design?.moduleFit&&checkDip40Pads(design.moduleFit,board.pads)
    const pcbFile=path.join(dir,'PCB1.PcbDoc'),schFile=path.join(dir,'Schematic1.SchDoc'),prjFile=path.join(dir,'Circuit.PrjPcb')
    atomicWrite(pcbFile,synthesized.pcb)
    atomicWrite(schFile,synthesized.schematic)
    atomicWrite(prjFile,synthesized.project)
    artifact=[pcbFile,schFile,prjFile]
    svg=synthesized.svg
    emit('frame',{svg,caption:'Altium Designer 原理图 · '+design.parts.length+' 个器件'})
    emit('step',{steps:[
      {node:'sheet',label:'绘制原理图与网络',status:'done',summary:'已生成 Schematic1.SchDoc'},
      {node:'transfer',label:'原理图转 PCB',status:'done',summary:'已生成 Circuit.PrjPcb 与 PCB1.PcbDoc'},
      {node:'route',label:'自动布局与布线',status:'done',summary:board.tracks.length+' 段走线 · '+board.vias.length+' 过孔'},
      {node:'drc',label:'几何预检与原生 DRC 验收',status:'done',summary:'几何检查 0 项；原生 Altium DRC 需在 Altium Designer 中复核'}
    ],progress:95})
    report={
      passed:true,
      available:false,
      backend:'Altium Designer',
      drcCount:0,
      ratlineCount:0,
      geometry:synthesized.geometry,
      nativeDrcNote:'已通过几何与连通性检查；原生 Altium DRC 需在 Altium Designer 中复核',
      ...(physicalFit?{physicalFit}:{})
    }
  }else if(backend==='KiCad'){
    await options.checkpoint?.('生成工程前',{final:true})
    let geometry
    if(!prepared.source){
      const synthesized=await synthesizeKicad(design,catalog,signal)
      geometry=synthesized.geometry
      Object.assign(prepared,kicadPlan(synthesized))
    }
    board=prepared.board
    const physicalFit=design?.moduleFit&&checkDip40Pads(design.moduleFit,board.pads)
    artifact=['pcb','schematic'].map((k,i)=>{
      const file=path.join(dir,i?'module.kicad_sch':'module.kicad_pcb')
      atomicWrite(file,prepared.source[k])
      return file
    })
    svg=design?renderSchematicSvg(planSchematicTopology(design,catalog),{formatLabel:'KiCad'}):kicadSvg(board)
    report=await withEdaLock(()=>runKicadDrc(artifact[0],{signal}),signal)
    if(geometry)report.geometry=geometry
    if(physicalFit)report.physicalFit=physicalFit
  }else{
    const erc=runSchematicErc(design,catalog)
    if(!erc.ok)throw Error(erc.errors.join('，'))
    const ids=transfer?.ids??makeBlank(dir)
    const ctx={cli,ids,dir,signal,progress,frame:({stage,title,detail,sheet,count,total})=>{
      progress(stage,title,detail,Math.round(8+27*count/total))
      if(sheet?.svg){
        const a=sheet.anchors.at(-1)
        const bounds=sheet.anchors.reduce((r,b)=>({
          w:Math.min(sheet.width,Math.max(r.w,b.x+b.w/2+24)),
          h:Math.min(sheet.height,Math.max(r.h,b.y+b.h/2+24))
        }),{w:0,h:0})
        emit('frame',{svg:sheet.svg,caption:sheet.caption,focus:a&&{width:sheet.width,height:sheet.height,x:a.x,y:a.y,w:a.w,h:a.h,bounds}})
      }
    }}
    let schHash
    if(transfer){
      restoreLayoutBoard(workspace,dir,transfer)
      schHash=transfer.schHash
      svg=transfer.svg
      progress(4,'已恢复转板检查点','正在从已校验的原理图和封装继续布局布线。')
      emit('frame',{svg,caption:'已校验的原理图'})
    }else{
      const checked=await withEdaLock(async()=>{
        const layout=await createSheet(ctx,design,catalog)
        return importSheet(ctx,design,layout)
      },signal)
      schHash=checked.schHash
      svg=checked.finalSheet.svg
    }
    const pcb=path.join(dir,member),input=fs.readFileSync(pcb,'utf8'),original=importedBoard(input,design)
    signal.throwIfAborted()
    await options.onTransferReady?.({dir,ids,prepared,schHash,svg})
    await options.checkpoint?.('原理图转板完成')
    const attempts=[],tried=new Set()
    let prevFeedback,lastRouting
    const resumeAttempt=routingCheckpoint?.retryParams?.attempt??0
    if(!Number.isInteger(resumeAttempt)||resumeAttempt<0||resumeAttempt>=DESIGN_ATTEMPTS)
      throw Error('布线断点的重试序号无效')
    for(let attempt=resumeAttempt;attempt<DESIGN_ATTEMPTS;attempt++){
      signal.throwIfAborted()
      const checkpoint=attempt===resumeAttempt?routingCheckpoint:null
      const repair=checkpoint?.retryParams?.repair??buildRepairAttempt(prevFeedback,attempt)
      let layout,geometry,latestRouting,hashes,pausedSeal=false
      const sealRouting=failure=>{
        const saved=latestRouting?{snapshot:latestRouting,hashes,repair}:lastRouting
        if(!saved||!options.onRoutingCheckpoint)return
        const identity={taskId:options.id,projectId:options.projectId,revision:options.revision}
        const {sealHash}=sealRoutingCheckpoint({workspace,revisionDir:output,identity,...saved.hashes,...saved.snapshot,
          retryParams:{...saved.snapshot.retryParams,repair:saved.repair},failure})
        options.onRoutingCheckpoint(sealHash,failure)
      }
      const pauseWithRouting=async(stage,optionsAtStage={})=>{
        await options.checkpoint?.(stage,{...optionsAtStage,onPause:()=>{
          sealRouting({code:'PAUSED_OR_ABORTED'})
          pausedSeal=true
        }})
        pausedSeal=false
      }
      const trial=path.join(fs.mkdtempSync(path.join(workspace,'agent','layout-')),'board')
      try{
        const placeDesign=attempt===0&&repair.widenBoard!==false
          ?{...design,autoFitBoard:!design.fixedSize&&!design.dip40&&!design.moduleFit}
          :design
        layout=placeBoard(original,placeDesign,attempt,repair)
        Object.assign(layout,{profile:design.profile,diffPairs:design.diffPairs,repairAvoid:repair.repairAvoid,
          priorityNets:repair.priorityNets,clearanceBoostMm:repair.clearanceBoostMm,stitchGnd:design.stitchGnd})
        hashes=hashRoutingInputs({inputText:input,pads:layout.pads,rules:{design,repair,layers:layout.layers,
          width:layout.width,height:layout.height,holes:layout.holes,footprintHoles:layout.footprintHoles,policy:routePolicy(layout,attempt)}})
        if(checkpoint)assertRoutingHashes(checkpoint,hashes)
        const strategy=JSON.stringify([layout.pos,layout.width,layout.height,layout.repairAvoid,layout.priorityNets,layout.clearanceBoostMm,routePolicy(layout,attempt)])
        if(tried.has(strategy))throw Error('停止重复尝试，布局和布线参数没有变化。'+attempts.at(-1).error)
        tried.add(strategy)
        const paint=(caption,{paths=layout.paths,vias=layout.vias}={})=>emit('frame',{caption,geometry:{width:layout.width,height:layout.height,
          pads:Object.values(layout.pads).map(p=>[p.x,p.y,p.w,p.h,p.through]),labels:Object.entries(layout.footprints).map(([ref,f])=>[ref,...f.center]),paths:paths.map(p=>[...p.a,...p.b,p.layer,p.width]),vias:vias.map(v=>[v.x,v.y,v.diam])}})
        paint('布局完成 · '+design.parts.length+' 个器件')
        let lastFrame=-Infinity
        await routeBoard(layout,{attempt,signal,checkpoint,
          onCheckpoint:snapshot=>{latestRouting=snapshot;lastRouting={snapshot,hashes,repair}},
          shouldPause:options.isRoutingPauseRequested,
          onPause:()=>pauseWithRouting('布线断点已保存'),
          onPreview:stage=>{
            const now=performance.now()
            const next=Math.floor(46+27*stage.index/stage.total)
            if(next>percent){percent=next;emit('progress',{progress:percent})}
            if(stage.pass&&now-lastFrame<100&&stage.index!==stage.total)return
            lastFrame=now
            paint((stage.refine?'整理走线 ':stage.pass?'重新布线 ':'布线 ')+stage.net+' · '+stage.index+'/'+stage.total,stage)
          },
          onNet:({net,lines})=>progress(7,'布线 '+net,lines+' 段')})
        const tidy=tidyRoutes(layout)
        // If native DRC rejects the first result, retry without the optional widening.
        const widened=attempt===0?widenPowerRoutes(layout):[]
        paint('复核几何与网络')
        await pauseWithRouting('布线完成')
        geometry=checkLayout(layout)
        geometry.routing=layout.routing
        geometry.review={...layoutReview(layout,design,geometry,prepared.catalogPreview),tidy,widened}
        geometry.signal=signalReview(layout,geometry,design.signalRules||{})
        if(!layout.paths.length||geometry.errors.length)throw new LayoutConflict('几何预检失败 '+JSON.stringify(geometry.errors.slice(0,3)),{errors:geometry.errors.slice(0,12)})
        fs.cpSync(dir,trial,{recursive:true})
        atomicWrite(path.join(trial,member),encodeBoard(original,layout))
        const proof=await withEdaLock(()=>signoff({...ctx,dir:trial},layout,design,original,schHash),signal)
        const drc=await cli.runNativeJlcDrc(trial,{withEdaLock,signal,dataDir:path.dirname(trial)})
        if(!drc.passed)throw new LayoutConflict('原生 DRC 复核失败',drc)
        board=parseBoardText(proof.text,member)
        const physicalFit=design.moduleFit&&checkDip40Pads(design.moduleFit,board.pads)
        if(layout.layers===4&&!['TOP','BOTTOM','INNER_1','INNER_2'].every(layer=>board.layers.includes(layer)))
          throw Error('四层铜箔读回不完整')
        if(board.components.length!==design.parts.length||board.tracks.length!==layout.paths.length||board.vias.length!==layout.vias.length)
          throw Error('PCB 图元读回不符')
        if(digest(fs.readFileSync(pcb))!==digest(input)||digest(fs.readFileSync(path.join(trial,member)))!==proof.sha)throw Error('板图校验失败')
        await pauseWithRouting('检查通过，等待保存',{final:true})
        fs.cpSync(trial,dir,{recursive:true})
        artifact={file:pcb,sha256:proof.sha,project:path.join(dir,'Circuit.eprj3')}
        repairHistory.push({attempt,repair,passed:true})
        save(output,'drc-repair-log.json',repairHistory)
        report={...drc,geometry,attempts,readback:true,schHash,pcbHash:proof.sha,
          ...(transfer?{resumedFromRevision:transfer.revision}:{}),innerPowerNet:layout.innerPowerNet,...(physicalFit?{physicalFit}:{})}
        break
      }catch(e){
        if(!pausedSeal&&(signal.aborted||attempt===DESIGN_ATTEMPTS-1||!(e instanceof LayoutConflict)))
          sealRouting(signal.aborted?{code:'PAUSED_OR_ABORTED'}:latestRouting?.failure??
            {code:e.diagnostics?.failureCode||'ROUTING_FAILED',message:e.message})
        if(!(e instanceof LayoutConflict))throw e
        attempts.push({error:e.message,...e.diagnostics})
        prevFeedback=parseDrcFeedback(e,layout)
        repairHistory.push({attempt,repair,passed:false,feedback:prevFeedback})
        save(output,'drc-repair-log.json',repairHistory)
        save(output,'drc-report.json',{backend,passed:false,attempts,repairHistory,layers:design.layers||2,
          geometry,diffPairs:geometry?.diffPairs||[],taskSummary:designAttemptSummary(design,{attempts,repairHistory})})
        if(attempt===DESIGN_ATTEMPTS-1)throw e
        progress(5,'第 '+(attempt+1)+'/3 次重试 · '+(prevFeedback.priorityNets?.slice(0,2).join('、')||'局部间距'),prevFeedback.summary)
      }finally{safeCleanup(path.dirname(trial))}
    }
  }
  Object.assign(report,{repairHistory,diffPairs:report.geometry?.diffPairs||[],layers:design?.layers||Math.max(2,board.layers?.length||0)})
  save(output,'schematic-preview.svg',svg)
  save(output,'drc-report.json',{backend,...report})
  const summary=backend+' · '+board.components.length+' 个器件 · '+(report.available===false?'仅通过结构检查，未运行原生 DRC':
    'DRC '+report.drcCount+' 项，飞线 '+report.ratlineCount+' 条'+(report.passed?'，复核通过':'，需修复'))
  save(workspace,'report.md','# '+summary)
  return {summary,board,artifact,backend,report,plan,...report}
}
