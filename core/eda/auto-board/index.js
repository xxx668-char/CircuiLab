import {routingAttemptLimit} from './comparison.js'
import {reviewWiring} from './wiring-review.js'
import {portSearch,verifyPhysicalPorts,portRequirements} from './circuit-ir.js'
import {routingExperience,caseKey} from './experience.js'
import {checkLocks} from './placement-handoff.js'
import {planPcb,reviewPcb,candidateMetrics} from '../../agent/pcb-planner.js'
import {restoreLayoutBoard} from './transfer-checkpoint.js'
import {assertRoutingHashes,hashRoutingInputs,sealRoutingCheckpoint} from './routing-checkpoint.js'
import {designAttemptSummary,DESIGN_ATTEMPTS} from '../../agent/task-summary.js'
import {tidyRoutes,layoutReview,widenPowerRoutes,widenDrivePaths} from './layout-review.js'
import {signalReview,profiles} from './signal-review.js'
import {searchTerms,requirements,verifyRequest,circuitGraph,localDesignTarget} from './circuit-ir.js'
import fs from 'node:fs'
import path from 'node:path'
import {setTimeout as delay} from 'node:timers/promises'
import {atomicWrite,redact,safeCleanup} from '../../runtime/project-store.js'
import {parseBoardText,validateSchematic,sexpr} from '../board-loader.js'
import * as cli from '../jlc-bridge.js'
import {runKicadDrc} from '../kicad-bridge.js'
import {makeBlank} from './blank.js'
import {member,digest} from './native.js'
import {runSchematicErc} from './erc.js'
import {repairReferences,patchComponent} from './planning-repair.js'
import {resolvePlacementHints} from './placement-hints.js'
import {collectDesignKnowledge} from './design-knowledge.js'
import {createSheet,importSheet} from './sheet.js'
import {importedBoard,encodeBoard} from './format.js'
import {chooseLayout} from './layout-candidates.js'
import {shortlist,rankPassed,engineeringMetrics,explainChoice} from './comparison.js'
import {reviewEvidence} from './review-evidence.js'
import {publicResearch} from './public-research.js'
import {inspectPins,requireEvidence,referenceFor,wiringCatalog,promptCatalog} from './pin-review.js'
import {captureEditor,verifyGuides} from './routing-guidance.js'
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
// Text, JSON member order and whitespace are not a new electrical plan.
function proposalKey(input,error){
  const {summary,...proposal}=input
  return JSON.stringify([error,proposal],(_,v)=>v&&typeof v==='object'&&!Array.isArray(v)
    ?Object.fromEntries(Object.keys(v).sort().map(k=>[k,v[k]])):v)
}
const model=async(client,prompt,signal,stage='selection')=>{
  if(!client)throw Error('需要模型或完整的结构化设计方案')
  const response=await client({prompt,signal,stage})
  return redact(response.design||response)
}
function normalize(input,catalog,layers,generated=false){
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
    const autoCoord = c.x == null || c.y == null
    // Older normalized plans already contain autoRotation:false for provisional angles.
    const keepRotation = c.keepRotation === true ||
      (c.autoRotation === false && c.rotation != null && c.autoCoord == null)
    const autoRotation = !keepRotation && (c.rotation == null || c.autoRotation === true ||
      (generated && !c.fixed && !c.locked && c.edge == null && !c.near))
    const x=c.x??(i%4-1.5)*6,y=c.y??(1-Math.floor(i/4))*5,rotation=c.rotation??0
    if(![x,y,rotation].every(Number.isFinite)||rotation%90)throw Error('布局参数无效')
    return {...c,...(generated?{userPlacement:undefined}:{}),x,y,rotation,autoCoord,autoRotation,...(keepRotation ? {keepRotation:true} : {}),role:String(c.role||item.name),group:String(c.group||'电路'),device:item.name,
      footprint:item.footprint,pins,pinNames:Object.fromEntries(item.pins.map(p=>[p.pinNumber,p.pinName]))}
  })
  const {width=40,height=30}=input
  if(![2,4].includes(input.layers??2))throw Error('板层数仅支持 2 或 4')
  if(![width,height].every(n=>Number.isFinite(n)&&n>=6&&n<=200))throw Error('板框尺寸无效')
  return {...input,...(generated?{fixedSize:false}:{}),moduleFit:undefined,layers:layers===4||input.layers===4?4:2,name:String(input.name||'Circuit'),width,height,parts,pinCount,netCount:nets.size}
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
  workspace,revisionDir,userRequest,planningDraft,onPlanningDraft,onWiringReview,profile,lockedLayers=false,signal,target='auto',layers,webResearch=true,emit=()=>{}}){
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
  let initial=planningDraft?.input||structured||await model(client,(offline?
    '优先返回 design 对象，含 width,height (mm) 和 parts 数组，每项有 ref,value,footprint,pins (引脚号到网络名映射),x,y（板中心为原点）。支持常规两端 R/C/L/D 的 0402 至 1206 封装。其他元件需提供可靠的 footprintSource 或 pads 数组 (num,x,y,w,h 毫米)，否则给出含嵌入符号库与完整封装的 KiCad schematic 和 pcb 源码。':
    '仅返回 {summary,queries}。为嘉立创提供所需器件的 queries 数组，请严格使用检索字符串而非猜测料号，优先精确型号及常用阻容规格（如 10uF 0805），C编号需有把握。每项尽量短，避免重复和泛词。包括电源、端口及外围器件。需求：')+request,signal)
  let prepared
  if(offline&&initial.parts?.length){
    const parts=initial.parts.map(c=>({...c,part:c.part||c.ref}))
    const catalog=localCatalog(parts)
    const design=normalize({...initial,parts},catalog,layers,!structured)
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
    let catalog=planningDraft?.catalog??[]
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
      if(!structured&&!catalog.length)terms.unshift(...portSearch(userRequest??prompt))
      const fresh=[...new Set(terms)].slice(0,48).filter(q=>!searched.has(q.trim().toLowerCase()))
      if(!fresh.length)return false
      const items=await lookup(fresh,{withEdaLock,dataDir:path.join(workspace,'agent','catalog'),signal,
        onProgress:({completed,total,candidates})=>emit('step',{
          progress:catalog.length?4:completed===total?3:2,
          steps:[{node:'library',label:'云端查询 '+completed+'/'+total+' · 本轮有效候选 '+candidates+' 个'+(catalog.length?' · 之前已保留 '+catalog.length+' 个':''),status:'active'}]
        })
      })
      const before=catalog.length
      for(const term of fresh)searched.add(term.trim().toLowerCase())
      if(!structured)items.sort((a,b)=>Number(!terms.includes(a.part))-Number(!terms.includes(b.part)))
      catalog=[...new Map([...catalog,...items].map(d=>[d.part,d])).values()]
      return catalog.length>before
    }
    for(let n=0;!catalog.length&&n<3;n++){
      try{
        await add(initial.queries||initial.parts?.map(p=>p.part))
        if(catalog.length)break
        throw Error('未检索到具备完整制造商和符号信息的器件')
      }catch(e){
        if(n===2||!client||structured||signal?.aborted||!/检索|查询过长/.test(e.message))throw e
        initial=await model(client,'重新选型，返回 summary 和 queries 字符串数组，换用精确型号。'+request,signal)
      }
    }
    let reviewed=planningDraft?.reviewed===true
    const checkpoint=input=>{
      if(!structured&&catalog.length)onPlanningDraft?.({input,catalog,reviewed})
    }
    checkpoint(initial)
    const spec=()=>('每个 ref 用字母加数字且唯一，如 J1、U1。外部模块用有明确型号和引脚定义的排针接出。禁止用不贴装电阻、单个焊盘冒充接口或端子。缺少对应封装请返回 queries。只使用目录中存在的器件编号，不得虚构。目标 '+(lockedLayers?layers+'层':'按需求决定层数')+'。必须覆盖需求。缺件时仅返回 summary 和 queries 追加检索。否则返回 summary 和 design。逐脚填写，未连接用空串。差分网络使用 diffPairs:[{pos,neg}]。仅在需求明确限定板框时给出 fixedSize:true，其他情况下按接口、器件和必要走线通道估算紧凑尺寸，避免预留大片空板。优先选目录最前的真实常用料号，阻容只用0603或0805贴片，LED选0603，避免插件和非标准大封装。使用C开头的电容位号和R开头的电阻位号。按引脚功能核对二极管方向。按实际连接用 group 标出供电入口、稳压、主控与时钟、模拟采集、通信等功能组，role 写具体功能。接插件朝板外，同组的滤波、终端电阻和保护器件用 near 靠近服务对象，USB-C 下拉电阻靠近对应接口。沿信号流安排输入、处理和输出，模拟输入远离开关与时钟。要求引出 GPIO 时按需求合并排针，避免碎排针。')+'返回 design 对象，含 name,width,height (mm),parts 数组，可选 layers (2 或 4，默认 2) 和 innerPowerNet (如 3V3、5V)。仅芯片供电去耦电容 C 可填 nearPin，near 为 U 位号，nearPin 为与该电容同网的实际供电脚编号。每个供电脚分别安排。晶振、磁珠、复位、负载电容等只用 near 表达靠近哪个器件，不填 nearPin。晶振负载电容 near 指向晶振。布局提示与接线分开，不改变 pins。按芯片同侧 GPIO 的顺序安排自由排针，保持用户给定的引脚顺序。x,y (mm，板中心为原点)、rotation (90 度倍数) 仅在有明确机械要求时填写。锁定器件时给出 fixed:true 和 x,y,rotation，固定接口方向用 autoRotation:false，固定板边用 edge (left/right/top/bottom)。其他位置与朝向交给布局器。每项 ref,part (仅选已核验 C 编号),role,group,pins (引脚号到网络名的映射，未接用空字符串，公共地 GND)。'+request+
      JSON.stringify(promptCatalog(catalog,request).map(({part,name,manufacturerPart,footprint,pins,value})=>({part,name,manufacturerPart,footprint,value:String(value||'').slice(0,60),pins:pins.map(p=>[p.pinNumber,p.pinName])})))+
      '\n已收录的原厂表索引（仅限匹配的订货号和封装），优先从以下已核实清单选芯片，不得用开发板替代裸芯片。'+JSON.stringify(wiringCatalog(catalog).map(referenceFor).filter(Boolean).slice(0,12))
    const planning=(label,progress)=>emit('step',{progress,steps:[{node:'wiring',label,status:'active'}]})
    if(!structured)planning('正在为器件逐脚分配网络 · 已核验 '+catalog.length+' 个候选',4)
    let input=initial.parts?.every(p=>p.pins||p.nets)?initial:await model(client,spec()+(planningDraft?.sends?.some(s=>s.stage==='wiring')?'已按上轮要求补充查库，请优先利用已确认的型号完成 design。无法满足要求时明确缺口。':''),signal,'wiring')
    let design, lastRejected, placementNotes=[],renames=[]
    for(let i=0;i<3;i++){
      try{
        checkpoint(input)
        if(!input||typeof input!=='object')throw Error('设计内容必须是对象')
        if(input.queries?.length&&!input.parts){
          if(i===2)throw Error('模型仍未生成接线，请核对缺失器件 '+input.queries.slice(0,4).join('、').slice(0,125))
          const expanded=await add(input.queries)
          throw Error((expanded?'目录已更新':'相同请求没有新增候选')+'，请立即使用已核验目录返回完整 design 和逐脚连接，不要重复请求 queries。')
        }
        if(!structured&&Array.isArray(input.parts)){
          renames.push(...repairReferences(input.parts))
          if(onWiringReview){
            try{input=await reviewWiring(input,catalog,onWiringReview,next=>{reviewed=true;checkpoint(next)})}
            catch(e){e.reviewBlocked=true;throw e}
          }
          if(renames.length)planning('已规范位号 · '+renames.map(n=>n.before+' → '+n.ref).join('、').slice(0,100),5)
        }
        if(!structured&&Array.isArray(input.parts))for(const part of input.parts){
          const d=catalog.find(c=>c.part===part.part)
          if(d&&(part.pins!=null
            ?d.pins.some(p=>typeof part.pins?.[p.pinNumber]!=='string')
            :!Array.isArray(part.nets)||part.nets.length!==d.pins.length||part.nets.some(n=>typeof n!=='string')))
            throw Error(part.ref+' 引脚数量不匹配，所有未接脚也须明确填空串')
        }
        design=normalize(input,catalog,layers,!structured)
        if(!structured)placementNotes=[...renames,...resolvePlacementHints(design.parts)]
        if(lockedLayers)design.layers=layers
        if(rule&&design.layers===4)design.profile=profile
        if(!structured||constraints.dip40)verifyRequest(design,catalog,constraints)
        verifyPhysicalPorts(design,catalog,userRequest??prompt)
        const review=inspectPins(design,catalog,{generated:!structured})
        if(review.conflicts.length)throw Error(review.conflicts.slice(0,5).join('，'))
        const erc=runSchematicErc(design,catalog)
        if(!erc.ok){
          // A rejected model proposal is diagnostic data, never a transfer seal.
          // Preserve only the reviewed netlist before a retry can be interrupted.
          if(revisionDir&&!structured){
            const rejected=redact({layers:design.layers,parts:design.parts.map(({ref,part,pins})=>({ref,part,pins}))})
            save(revisionDir,'erc-rejected-'+(i+1)+'.json',{verified:false,status:'rejected',stage:'erc',
              errors:erc.errors.slice(0,10),total:erc.errors.length,sha256:digest(JSON.stringify(rejected)),rejected})
          }
          emit('step',{steps:[{node:'wiring',label:'原理图电气检查',status:'retry',summary:erc.errors.join('，')}]})
          throw Error('ERC 未通过 '+erc.errors.join('，'))
        }
        break
      }catch(e){
        signal?.throwIfAborted()
        if(e.budget||e.reviewBlocked||i===2||!client)throw e
        if(reviewed)throw Error('已保留人工核对的接线，完整复查未通过。'+e.message)
        if(/nearPin 必须指向/.test(e.message))throw e
        // Identical rejected specifications cannot make progress by replaying
        // the same repair. A library expansion can change the outcome.
        if (Array.isArray(input?.parts)) {
          const rejected=proposalKey(input,e.message)
          if (rejected===lastRejected) throw Error('模型重复返回相同的无效方案，已停止重试。'+e.message)
          lastRejected=rejected
        } else lastRejected=undefined
        planning('修正选料或引脚分配 · '+(i+1)+'/2 · '+e.message.slice(0,64),5+i)
        signal?.throwIfAborted()
        const ref=/^([A-Z][A-Z0-9_]*\d) (?:未找到已核验料号|引脚数量不匹配|引脚与器件库不符|网络名称无效)/.exec(e.message)?.[1]
        const part=ref&&input.parts?.find(p=>p.ref===ref)
        if(part){
          planning('局部修复 '+ref+' · 其余器件保持不变',5+i)
          const pins=catalog.find(c=>c.part===part.part)?.pins
          const choices=pins??wiringCatalog(catalog).map(c=>[c.part,c.manufacturerPart,c.footprint,c.pins.map(p=>p.pinName)])
          const reply=await model(client,'只修复一个器件，返回 design.parts 单元素数组，仅含 ref,part,pins。保留已有连接，未接脚填空串，不可改动其他器件。'+e.message+JSON.stringify({part,choices}),signal,'wiring')
          try{input=patchComponent(input,ref,reply)}
          catch(error){throw Error(e.message+'。'+error.message)}
        }else{
          checkpoint(input)
          input=await model(client,spec()+' 修正以下问题 '+e.message+JSON.stringify(input),signal,'wiring')
        }
      }
    }
    const catalogPreview=design.parts.map(({ref,role,part})=>({...catalog.find(d=>d.part===part),ref,role}))
    if (placementNotes.length) {
      const refs = placementNotes.slice(0,10).map(n=>n.ref).join('、')
      emit('step',{steps:[{node:'wiring',status:'done',label:'引脚分配与原理图 ERC',
        summary:refs+' 等 '+placementNotes.length+' 处位号或定位提示已调整，保留原接线。'}]})
    }
    prepared={design,catalog,catalogPreview,backend:'JLCEDA',placementNotes}
  }
  if(lockedLayers&&prepared.board&&prepared.board.layers.length!==layers)
    throw Error('生成板层数与指定层数不一致')
  const {catalogPreview,backend}=prepared
  const suggest=!structured&&backend==='JLCEDA'
  const local=webResearch!==true||!!structured||offline||constraints.localOnly||lookup!==cli.lookupCatalog||backend!=='JLCEDA'
  const reportSearch=step=>emit('step',{steps:[{node:'research',...step}]})
  if(!local)reportSearch({label:'查找公开资料',status:'active'})
  const [knowledge,publicSources]=await Promise.all([
    prepared.design&&collectDesignKnowledge(prepared.design,prepared.catalog,{suggest,offline:local,signal}),
    publicResearch(catalogPreview,{offline:local,signal,onProgress:reportSearch})])
  const pinReview=prepared.design&&inspectPins(prepared.design,prepared.catalog,{research:publicSources,generated:!structured})
  if(pinReview?.conflicts.length)throw Error(pinReview.conflicts.slice(0,5).join('，'))
  if(knowledge)knowledge.publicSources=publicSources
  if(!local){
    reportSearch({label:'公开资料检索结束',summary:publicSources.length+' 个型号 · 搜索线索不能代替引脚表',status:'done'})
    emit('step',{steps:[{node:'pins',label:'逐脚核对器件、焊盘和网络',status:'done',summary:pinReview.total+' 脚 · '+pinReview.needsReview.length+' 个器件需要人工查证'}]})
  }
  if(!local)emit('step',{steps:[{node:'knowledge',label:'已整理布局依据',status:'done',
    summary:'厂商产品页匹配 '+knowledge.chips.filter(c=>c.status==='product-page').length+' 项，系列页匹配 '+
      knowledge.chips.filter(c=>c.status==='family-page').length+' 项，仍需核对引脚和工作条件。'}]})
  const plan={ports:portRequirements(userRequest??(typeof prompt==='string'?prompt:'')),title:request.split('\n')[0].slice(0,100),summary:backend+' · '+catalogPreview.length+' 个器件',
    ...(knowledge?{knowledge,pinReview,researchMode:local?'skipped':'public'}:{}),
    catalogPreview,backend,layers:prepared.design?.layers??prepared.board?.layers.length,
    ...(prepared.placementNotes?.length?{placementNotes:prepared.placementNotes}:{}),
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
  requireEvidence(plan?.pinReview,plan?.pinEvidence)
  if(!options.prepared)emit('plan',{...plan,plan})
  if(requireApproval){
    if(!waitApproval)throw Error('需要确认器件清单')
    if(await waitApproval(plan)===false)throw Error('已取消设计')
  }
  signal.throwIfAborted()
  const output=options.revisionDir||workspace
  fs.mkdirSync(path.join(output,'agent'),{recursive:true})
  save(output,'bom.json',prepared.catalogPreview)
  if(plan?.guidance)save(output,'checklist.json',plan.guidance)
  if(plan?.knowledge)save(output,'design-knowledge.json',plan.knowledge)
  if(plan?.pinReview)save(output,'pin-review.json',{...plan.pinReview,manual:plan.pinEvidence})
  if(plan?.partEvidence)save(output,'part-evidence.json',plan.partEvidence)
  if(design){save(output,'connectivity.json',circuitGraph(design,catalog));save(output,'design.json',design);save(output,'erc-report.json',runSchematicErc(design,catalog))}
  const dir=path.join(output,'board')
  fs.mkdirSync(dir,{recursive:true})
  let percent=10,passProgress=value=>value
  const progress=(stage,label,summary,advance)=>{
    const step={node:'board_'+stage,label,summary,status:stage>=9?'active':'done',matchedSkills:plan?.matchedSkills}
    const stepPercent=({2:8,3:37,4:42,5:48,7:76,9:83,10:93})[stage]||stage*8
    percent=Math.max(percent,passProgress(Math.max(stepPercent,typeof advance==='number'?advance:0)))
    emit('step',{steps:[step],progress:Math.min(96,percent)})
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
      {node:'drc',label:'Altium 原生 DRC',status:'skipped',summary:'几何预检已完成，需在 Altium Designer 中复核 DRC'}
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
    emit('frame',{svg,caption:'KiCad 原理图 · '+board.components.length+' 个器件'})
    progress(4,'KiCad 原理图与 PCB 已生成',board.tracks.length+' 段走线')
    progress(9,'检查 KiCad PCB','读取本机检查结果')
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
      if(!options.stagedTransfer)restoreLayoutBoard(workspace,dir,transfer)
      schHash=transfer.schHash
      svg=transfer.svg
      progress(4,'已恢复转板检查点','正在从已校验的原理图和封装继续布局布线。')
      if(!routingCheckpoint){
        emit('frame',{svg,caption:'已校验的原理图'})
        // Keep the SVG address valid while the active canvas fetches it.
        if(options.isViewingRoutes?.())await delay(300,undefined,{signal})
      }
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
    const policy=options.layoutPolicy??plan?.layoutPolicy??'balanced'
    const compare=policy==='compare'&&!routingCheckpoint
    const initialPlacement={...design,autoFitBoard:!design.fixedSize&&!design.dip40&&!design.moduleFit}
    const inputHash=digest(JSON.stringify(['layout-v1',schHash,digest(input),design]))
    const planner=planPcb(design,inputHash)
    const imported=parseBoardText(input,member)
    const requiredPorts=plan?.ports??portRequirements(plan?.title)
    verifyPhysicalPorts(design,catalog,requiredPorts,imported)
    save(output,'pcb-plan.json',planner)
    emit('step',{steps:[{node:'preflight',label:'规划分区、关键电源与手焊检查',status:'done',
      summary:planner.layers+' 层 · '+planner.fixed.length+' 个位置约束 · '+planner.nets.map(n=>n.net).join('、')}]})
    const experience=routingExperience(options.experienceDir,caseKey(design,original),compare&&plan?.useExperience!==false)
    const results=[],passed=new Map()
    let queue,job
    function announce(current){
      const comparison={inputHash,current,remaining:queue.remaining,results}
      save(output,'comparison.json',comparison)
      emit('comparison',{comparison})
    }
    if(compare){
      chooseLayout(original,initialPlacement,0,{},{signal,policy,onRanked:layouts=>{queue=shortlist(experience.order(layouts),inputHash)}})
      if(experience.hit)emit('step',{steps:[{node:'learning',status:'done',label:'优先复验 '+experience.hit,summary:'拓扑、封装与布局约束匹配 · '+experience.reference+' · 重新计算全部走线'}]})
      job=queue.next()
    }
    let prevFeedback,lastRouting,fallbackSize
    const resumeAttempt=routingCheckpoint?.retryParams?.attempt??0
    if(!Number.isInteger(resumeAttempt)||resumeAttempt<0||resumeAttempt>=DESIGN_ATTEMPTS)
      throw Error('布线断点的重试序号无效')
    const limit=routingAttemptLimit(routingCheckpoint,DESIGN_ATTEMPTS)
    for(let serial=resumeAttempt;compare?!!job:serial<limit;serial++){
      signal.throwIfAborted()
      const attempt=job?.attempt??serial
      if(compare){
        const scheduled=serial+1+queue.pending
        passProgress=value=>Math.floor(42+(serial*54+Math.max(0,value-42))/scheduled)
        prevFeedback=job.feedback
        fallbackSize=undefined
        lastRouting=undefined
        announce(job.id)
        emit('step',{steps:[{node:'candidate',label:job.id+' · '+(attempt?'局部重试 '+attempt:'布线与检查')+' · '+(serial+1)+'/'+scheduled,status:'active'},
          {node:'drc',label:'嘉立创后台 DRC',status:'pending'},{node:'readback',label:'核对工程回读',status:'pending'}]})
      }
      const checkpoint=attempt===resumeAttempt?routingCheckpoint:null
      const repair=checkpoint?.retryParams?.repair??buildRepairAttempt(prevFeedback,attempt)
      if(!checkpoint&&fallbackSize)repair.fallbackSize=fallbackSize
      let layout,geometry,latestRouting,hashes,pausedSeal=false
      const sealRouting=failure=>{
        const saved=latestRouting?{snapshot:latestRouting,hashes,repair}:lastRouting
        if(!saved||!options.onRoutingCheckpoint)return
        const identity={taskId:options.id,projectId:options.projectId,revision:options.revision}
        const {sealHash}=sealRoutingCheckpoint({workspace,revisionDir:output,identity,...saved.hashes,...saved.snapshot,
          retryParams:{...saved.snapshot.retryParams,repair:saved.repair,
            ...(compare?{sharedRetries:queue.remaining}:routingCheckpoint?.retryParams?.compareSeed?
              {compareSeed:true,sharedRetries:Math.max(0,limit-1-attempt)}:{})},failure})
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
        // Initial sizing is distinct from widening the outline after a failed route.
        const useSeed=checkpoint?.retryParams?.compareSeed
        const placeDesign=attempt===0||useSeed
          ?initialPlacement
          :repair.fallbackSize&&!design.fixedSize?{...design,...repair.fallbackSize,autoFitBoard:false}:design
        const paint=(caption,routes={},model=layout)=>{
          const pads=Object.values(model.pads),paths=routes.paths??model.paths,vias=routes.vias??model.vias
          const active=items=>items.flatMap((p,i)=>p.net===routes.net?[i]:[])
          emit('frame',{caption:job?job.id+' · '+caption:caption,candidateId:job?.id,geometry:{
            width:model.width,height:model.height,holes:model.holes,footprintHoles:model.footprintHoles,
            ...(routes.net?{activeNet:routes.net,activePads:active(pads),activePaths:active(paths),activeVias:active(vias)}:{}),
            pads:pads.map(p=>[p.x,p.y,p.w,p.h,p.through]),labels:Object.entries(model.footprints).map(([ref,f])=>[ref,...f.center]),
            paths:paths.map(p=>[...p.a,...p.b,p.layer,p.width]),vias:vias.map(v=>[v.x,v.y,v.diam])
          }})
        }
        layout=job?structuredClone(job.layout):chooseLayout(original,placeDesign,useSeed?0:attempt,useSeed?{}:repair,{signal,policy:compare?'balanced':policy,strategy:checkpoint?.retryParams?.strategy,
          onCandidate:checkpoint?undefined:(candidate,caption)=>paint(caption,{},candidate)})
        Object.assign(layout,{profile:design.profile,diffPairs:design.diffPairs,signalRules:design.signalRules,repairAvoid:repair.repairAvoid,
          priorityNets:repair.priorityNets,clearanceBoostMm:repair.clearanceBoostMm,stitchGnd:design.stitchGnd})
        if(design.reviewedPlacement)Object.assign(layout,{driveNets:design.reviewedDrive,driveFanout:design.reviewedFanout})
        layout.lockedRefs=[...new Set([...(design.reviewedPlacement||[]),
          ...design.parts.filter(p=>p.userPlacement?.mode==='lock').map(p=>p.ref)])]
        checkLocks(design,layout.pos)
        for(const p of design.parts)if(p.userPlacement?.mode==='edge'&&layout.footprints[p.ref]?.edge!==p.userPlacement.edge)
          throw Error(p.ref+' 未满足确认的板边约束')
        hashes=hashRoutingInputs({inputText:input,pads:layout.pads,rules:{design,repair,layers:layout.layers,
          width:layout.width,height:layout.height,holes:layout.holes,footprintHoles:layout.footprintHoles,policy:routePolicy(layout,attempt)}})
        if(checkpoint)assertRoutingHashes(checkpoint,hashes)
        if(checkpoint?.branches?.length){
          verifyGuides({paths:checkpoint.routedPaths,vias:checkpoint.routedVias},checkpoint.branches)
          latestRouting=checkpoint
          sealRouting({code:'PAUSED_OR_ABORTED'})
        }
        const strategy=JSON.stringify([layout.pos,layout.width,layout.height,layout.repairAvoid,layout.priorityNets,layout.clearanceBoostMm,routePolicy(layout,attempt)])
        if(tried.has(strategy)){
          if(compare){job=queue.next();continue}
          throw Error('停止重复尝试，布局和布线参数没有变化。'+attempts.at(-1).error)
        }
        tried.add(strategy)
        const choice=layout.placementSummary
        save(output,'layout-candidates.json',choice)
        const selected=choice.candidates.find(c=>c.strategy===choice.selected)
        const dimensions=layout.width+' × '+layout.height+' mm'
        const blank='最大连续空白约 '+Number((selected.metrics.largestEmptyRatio*100).toFixed(1))+'%'
        const cuts=selected.cuts?.map(c=>({top:'上',bottom:'下',left:'左',right:'右'})[c.side]+'边收紧 '+c.mm+' mm').join('，')
        progress(5,'选定布局 · '+selected.label+' · '+dimensions,[choice.basis,blank,cuts,choice.reason].filter(Boolean).join(' · '))
        emit('layout',{placement:choice,routeStarted:false})
        paint((checkpoint?'已恢复布线断点':'布局完成 · '+design.parts.length+' 个器件')+' · '+dimensions+' · '+blank,
          checkpoint?{paths:checkpoint.routedPaths,vias:checkpoint.routedVias}:{})
        let lastFrame=-Infinity
        // Give an attached canvas a chance to request control before the first
        // net is committed. No delayed replay and no wait for unattended jobs.
        if(options.isViewingRoutes?.()&&!options.isRoutingPauseRequested?.())await delay(750,undefined,{signal})
        let routeStarted=false
        if(options.pauseBeforeCopper||policy==='manual'&&!routingCheckpoint&&!attempt)options.requestLayoutPause?.()
        const seenNets=new Set()
        await routeBoard(layout,{attempt,signal,checkpoint,
          onCheckpoint:snapshot=>{
            latestRouting={...snapshot,editor:captureEditor(layout,design),retryParams:{...snapshot.retryParams,strategy:choice.selected,
              ...((job||useSeed)?{compareSeed:true,candidateId:job?.id??checkpoint.retryParams.candidateId}:{})}}
            lastRouting={snapshot:latestRouting,hashes,repair}
          },
          shouldPause:options.isRoutingPauseRequested,
          onPause:()=>{
            paint('已暂停 · 已保留整网和确认分支',{paths:latestRouting.routedPaths,vias:latestRouting.routedVias})
            return pauseWithRouting('布线断点已保存')
          },
          onRepair:({target,released,retained,reason,pass})=>{
            emit('step',{steps:[{node:'local_'+pass,label:target+' · '+reason+' · 第 '+pass+' 轮',status:'done',
              summary:'暂移 '+released.join('、')+' · 保留 '+retained+' 条自动支路和全部已确认线路'}]})
          },
          onPreview:stage=>{
            if(!routeStarted){routeStarted=true;emit('progress',{routeStarted:true})}
            const now=performance.now()
            const next=passProgress(Math.floor(46+27*stage.index/stage.total))
            if(next>percent){percent=next;emit('progress',{progress:percent})}
            // A retry can reach a net the previous pass never reached. Throttle
            // repeated previews, but never suppress that net's first live frame.
            const firstView=!stage.refine&&!seenNets.has(stage.net)&&options.isViewingRoutes?.()
            if(stage.pass&&!firstView&&now-lastFrame<100&&stage.index!==stage.total)return
            lastFrame=now
            paint((stage.refine?'整理走线 ':stage.pass?'调整试走 ':'试走 ')+stage.net+' · '+stage.index+'/'+stage.total+' · 待检查',stage)
            if(firstView){
              seenNets.add(stage.net)
              return delay(100,undefined,{signal})
            }
          },
          onNet:({net,lines})=>progress(7,'布线 '+net,lines+' 段')})
        const localChange=checkpoint?.retryParams?.localChange
        if(localChange)emit('step',{steps:[{node:'guided_local',status:'done',label:'已绕开手绘线 · '+localChange.net,
          summary:'线段 '+localChange.oldSegments+'→'+localChange.newSegments+' · 过孔变化 '+localChange.viaDelta}]})
        const tidy=tidyRoutes(layout)
        // If native DRC rejects the first result, retry without the optional widening.
        const widened=attempt===0?[...widenPowerRoutes(layout),...(!checkpoint||design.reviewedPlacement?widenDrivePaths(layout):[])]:[]
        paint('复核几何与网络')
        await pauseWithRouting('布线完成')
        geometry=checkLayout(layout)
        layout.branches=checkpoint?.branches||[]
        if(layout.branches.length)geometry.guides=verifyGuides(layout,layout.branches)
        geometry.placement=choice
        geometry.routing=localChange?{...layout.routing,localChange}:layout.routing
        geometry.review={...layoutReview(layout,design,geometry,prepared.catalogPreview),tidy,widened}
        geometry.evidence=reviewEvidence(geometry,plan)
        geometry.signal=signalReview(layout,geometry,design.signalRules||{})
        if(!layout.paths.length||geometry.errors.length)throw new LayoutConflict('几何预检失败 '+JSON.stringify(geometry.errors.slice(0,3)),{errors:geometry.errors.slice(0,12)})
        fs.cpSync(dir,trial,{recursive:true})
        atomicWrite(path.join(trial,member),encodeBoard(original,layout))
        const proof=await withEdaLock(()=>signoff({...ctx,dir:trial},layout,design,original,schHash),signal)
        if(layout.branches.length)geometry.guides=proof.guides
        emit('step',{steps:[{node:'drc',label:'嘉立创后台 DRC',status:'active'}]})
        const drc=await cli.runNativeJlcDrc(trial,{withEdaLock,signal,dataDir:path.dirname(trial)})
        if(!drc.passed){
          emit('step',{steps:[{node:'drc',label:'嘉立创后台 DRC',status:'failed',summary:'DRC '+drc.drcCount+' 项，飞线 '+drc.ratlineCount+' 条'}]})
          throw new LayoutConflict('原生 DRC 复核失败',drc)
        }
        emit('step',{steps:[{node:'drc',label:'嘉立创后台 DRC',status:'done',summary:'DRC '+drc.drcCount+' 项，飞线 '+drc.ratlineCount+' 条'},
          {node:'readback',label:'核对工程回读',status:'active'}]})
        board=parseBoardText(proof.text,member)
        verifyPhysicalPorts(design,catalog,requiredPorts,board)
        checkLocks(design,Object.fromEntries(board.components.map(c=>[c.ref,[c.x+board.origin.x,-c.y-board.origin.y,-c.angle]])))
        for(const ref of layout.lockedRefs)if(!board.components.some(c=>c.ref===ref&&c.locked))throw Error(ref+' 原生器件锁定未保留')
        const physicalFit=design.moduleFit&&checkDip40Pads(design.moduleFit,board.pads)
        const copper=layout.layers===4?['TOP','BOTTOM','INNER_1','INNER_2']:['TOP','BOTTOM']
        if(board.layers.length!==copper.length||!copper.every(layer=>board.layers.includes(layer)))
          throw Error('铜层读回与计划不符')
        if(board.components.length!==design.parts.length||board.tracks.length!==layout.paths.length||board.vias.length!==layout.vias.length)
          throw Error('PCB 图元读回不符')
        if(digest(fs.readFileSync(pcb))!==digest(input)||digest(fs.readFileSync(path.join(trial,member)))!==proof.sha)throw Error('板图校验失败')
        emit('step',{steps:[{node:'readback',label:'核对工程回读',status:'done',summary:board.components.length+' 个器件，'+board.tracks.length+' 段线，'+board.vias.length+' 个过孔，图元数量和哈希一致'}]})
        await pauseWithRouting('检查通过，等待保存',{final:!compare})
        if(!compare)fs.cpSync(trial,dir,{recursive:true})
        artifact={file:pcb,sha256:proof.sha,project:path.join(dir,'Circuit.eprj3')}
        repairHistory.push({attempt,repair,passed:true,...(job?{candidateId:job.id}:{})})
        save(output,'drc-repair-log.json',repairHistory)
        report={...drc,geometry,attempts,readback:true,schHash,pcbHash:proof.sha,
          ...(transfer?{resumedFromRevision:transfer.revision}:{}),innerPowerNet:layout.innerPowerNet,...(physicalFit?{physicalFit}:{})}
        report.preflight=reviewPcb(planner,design,layout,board,report,imported)
        const {work}=report.preflight
        emit('step',{steps:[{node:'assembly',label:(job?job.id+' · ':'')+'手焊与成本预审',status:'done',
          summary:work.bom.length+' 种料号 · 每块 '+(work.through+work.smd)+' 个焊盘 · 待核工艺与报价'}]})
        if(compare){
          const candidateDir=path.join(output,'candidates',job.id)
          const dest=path.join(candidateDir,'board')
          fs.cpSync(trial,dest,{recursive:true})
          const {lengthMm,viaCount}=geometry.signal
          const row={id:job.id,key:job.key,inputHash,attempt,strategy:choice.selected,score:choice.score,
            passed:true,readback:true,erc:drc.ercErrorCount,drcCount:drc.drcCount,ratlineCount:drc.ratlineCount,
            opens:geometry.opens,sha:proof.sha,lengthMm,viaCount,width:layout.width,height:layout.height,
            engineering:engineeringMetrics(report.preflight,geometry.review.aesthetics.underBodyCrossings),
            reviewHash:digest(JSON.stringify(redact(report.preflight))),preflight:candidateMetrics(report.preflight),warnings:geometry.review.warnings,cost:+(choice.score+lengthMm+viaCount*3).toFixed(3)}
          results.push(row)
          save(candidateDir,'drc-report.json',{...report,candidate:row})
          passed.set(job.id,{dest,report,board,artifact})
          job=queue.next()
          continue
        }
        break
      }catch(e){
        if(!pausedSeal&&(signal.aborted||checkpoint?.branches?.length||attempt===limit-1||!(e instanceof LayoutConflict)))
          sealRouting(signal.aborted?{code:'PAUSED_OR_ABORTED'}:latestRouting?.failure??
            {code:e.diagnostics?.failureCode||'ROUTING_FAILED',message:e.message})
        if(!(e instanceof LayoutConflict))throw e
        attempts.push({error:e.message,...e.diagnostics,...(job?{candidateId:job.id}:{})})
        prevFeedback=parseDrcFeedback(e,layout)
        fallbackSize=retryOutline(design,layout)??repair.fallbackSize
        const remaining=compare?queue.remaining:checkpoint?.branches?.length?0:limit-1-attempt
        emit('step',{steps:[{node:'board_5',label:'第 '+(attempt+1)+' 次尝试未通过',status:remaining?'retry':'failed',
          summary:e.message,code:e.diagnostics?.failureCode||'LAYOUT_CONFLICT',target:e.diagnostics?.net||prevFeedback.priorityNets?.[0],remaining}]})
        repairHistory.push({attempt,repair,passed:false,feedback:prevFeedback,...(job?{candidateId:job.id}:{})})
        save(output,'drc-repair-log.json',repairHistory)
        save(output,'drc-report.json',{backend,passed:false,attempts,repairHistory,layers:design.layers||2,
          geometry,diffPairs:geometry?.diffPairs||[],taskSummary:designAttemptSummary(design,{attempts,repairHistory})})
        // Another placement would invalidate locked manual copper.
        if(compare){
          experience.disable(job.layout.placementSummary.selected)
          results.push({failureCode:e.diagnostics?.failureCode||"LAYOUT_CONFLICT",id:job.id,key:job.key,inputHash,strategy:job.layout.placementSummary.selected,
            attempt,passed:false,error:e.message.slice(0,320)})
          queue.retry(job,prevFeedback)
          if(!queue.pending)sealRouting(latestRouting?.failure??{code:'ROUTING_FAILED',message:e.message})
          job=queue.next()
          continue
        }
        if(checkpoint?.branches?.length||attempt===limit-1)throw e
        const nextSize=fallbackSize?'恢复走线空间 '+fallbackSize.width+' × '+fallbackSize.height+' mm · ':''
        progress(5,'第 '+(attempt+1)+'/3 次重试 · '+nextSize+(prevFeedback.priorityNets?.slice(0,2).join('、')||'局部间距'),prevFeedback.summary)
      }finally{safeCleanup(path.dirname(trial))}
    }
    if(compare){
      signal.throwIfAborted()
      const ranked=rankPassed(results),winner=ranked[0]
      announce(null)
      if(!winner)throw new LayoutConflict(attempts.at(-1)?.error||'没有通过完整校验的布局')
      const selected=passed.get(winner.id)
      await options.checkpoint?.('保存最优方案',{final:true})
      signal.throwIfAborted()
      if(digest(fs.readFileSync(path.join(selected.dest,member)))!==winner.sha||digest(fs.readFileSync(pcb))!==digest(input))
        throw Error('候选板图校验失败')
      fs.cpSync(selected.dest,dir,{recursive:true})
      board=selected.board
      report=selected.report
      artifact=selected.artifact
      const learning=plan?.useExperience===false?'本轮未使用经验':experience.record(results)
      const comparison={inputHash,remaining:queue.remaining,results,selected:winner.id,learning,
        reason:explainChoice(winner,ranked)+(learning?'。'+learning:'')}
      report.comparison=comparison
      save(output,'comparison.json',comparison)
      save(output,'layout-candidates.json',report.geometry.placement)
      emit('comparison',{comparison,placement:report.geometry.placement})
      emit('step',{steps:[{node:'candidate',label:'已选 '+winner.id,status:'done',summary:comparison.reason},
        {node:'drc',label:'嘉立创后台 DRC',status:'done',summary:winner.id+' · DRC 0，飞线 0'},
        {node:'readback',label:'核对工程回读',status:'done',summary:winner.id+' · 图元与哈希一致'}]})
    }
  }
  Object.assign(report,{repairHistory,diffPairs:report.geometry?.diffPairs||[],layers:design?.layers||Math.max(2,board.layers?.length||0)})
  if(report.preflight)save(output,'pcb-preflight.json',report.preflight)
  save(output,'schematic-preview.svg',svg)
  save(output,'drc-report.json',{backend,...report})
  const summary=backend+' · '+board.components.length+' 个器件 · '+(report.available===false?'仅通过结构检查，未运行原生 DRC':
    'DRC '+report.drcCount+' 项，飞线 '+report.ratlineCount+' 条'+(report.passed?'，复核通过':'，需修复'))
  save(workspace,'report.md','# '+summary)
  if(backend==='KiCad')emit('step',{steps:[{node:'drc',label:'KiCad 原生 DRC',status:report.available===false?'skipped':report.passed?'done':'failed',summary}]})
  return {summary,board,artifact,backend,report,plan,...report}
}

export function retryOutline(design,layout){
  const summary=layout?.placementSummary
  if(!summary||design.fixedSize||design.dip40||design.moduleFit)return
  const base=summary.candidates.find(row=>row.metrics&&!row.rejected&&row.strategy!==summary.selected&&
    row.metrics.width>=layout.width&&row.metrics.height>=layout.height&&
    row.metrics.width*row.metrics.height>layout.width*layout.height)?.metrics
  if(base)return {width:base.width,height:base.height}
}
