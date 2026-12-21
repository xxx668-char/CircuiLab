import {fillModelSelectors} from './providers.js'

const $=s=>document.querySelector(s)
const all=s=>[...document.querySelectorAll(s)]
const STAGES=[
  ['import','1','导入与板框','导入'],
  ['constraints','2','意图与约束','约束'],
  ['monitor','3','自动布局布线','布线'],
  ['review','4','候选审阅','审阅'],
  ['signoff','5','核验与交付','交付']
]
const STAGE_IDS=new Set(STAGES.map(([id])=>id))
const STATUS_TEXT={paused:'已暂停',awaiting_approval:'等待确认',queued:'排队中',running:'运行中',completed:'已完成',failed:'失败',cancelled:'已取消'}
const VERIFY_TEXT={passed:'通过',failed:'未通过',invalidated:'已失效',not_run:'未运行'}
const FAILURE_TEXT={SEARCH_BUDGET_EXCEEDED:'搜索超预算',NO_SAFE_PATH_FOUND:'本次未找到安全路径',LOCAL_ESCAPE_BLOCKED:'局部出口受阻'}
const isBusy=t=>['queued','running','paused','awaiting_approval'].includes(t?.status)

function escapeAttr(esc,value){
  return esc(String(value??''))
}

function classifyCircuits(board,task){
  const groups=[]
  if(board){
    const nets=board.nets||[]
    const comps=board.components||[]
    const powerNets=nets.filter(n=>/^(VCC|VDD|VDDA|VREF|VBAT|VIN|VBUS|3V3|5V|12V|24V|1V8|AGND|GND|DGND|PWR)/i.test(n))
    if(powerNets.length){
      groups.push({id:'power',title:'电源与地网络',count:powerNets.length+' 个网络',meta:powerNets.slice(0,6).join('、')+(powerNets.length>6?' …':''),target:powerNets[0],note:'仅按网络名归类，载流与环路待人工复核'})
    }
    const diffNets=nets.filter(n=>/(USB|DP|DM|D\+|D-|CAN|ETH|SWD|SWCLK|SWDIO|CLK|SCL|SDA|RX|TX|MOSI|MISO|SCK)/i.test(n))
    if(diffNets.length){
      groups.push({id:'signal',title:'接口 / 时钟 / 潜在高速网络',count:diffNets.length+' 个网络',meta:diffNets.slice(0,6).join('、')+(diffNets.length>6?' …':''),target:diffNets[0],note:'阻抗与等长目标未自动求解'})
    }
    const ics=comps.filter(c=>/^U\d+/i.test(c.ref))
    if(ics.length){
      groups.push({id:'ic',title:'主控与有源芯片',count:ics.length+' 颗器件',meta:ics.slice(0,6).map(c=>c.ref+(c.value?'('+c.value+')':'')).join('、'),target:ics[0].ref,note:'点击定位器件'})
    }
    const xtals=comps.filter(c=>/^(Y|X)\d+/i.test(c.ref)||/xtal|crystal|晶振|osc/i.test(c.value||''))
    if(xtals.length){
      groups.push({id:'xtal',title:'晶振与时钟器件',count:xtals.length+' 颗器件',meta:xtals.map(c=>c.ref+(c.value?'('+c.value+')':'')).join('、'),target:xtals[0].ref,note:'建议靠近 MCU 时钟脚并包地'})
    }
    const caps=comps.filter(c=>/^C\d+/i.test(c.ref))
    if(caps.length){
      groups.push({id:'caps',title:'去耦与滤波电容',count:caps.length+' 颗器件',meta:caps.slice(0,8).map(c=>c.ref).join('、')+(caps.length>8?' …':''),target:caps[0].ref,note:'按位号识别'})
    }
    const conns=comps.filter(c=>/^(J|CN|P|H)\d+/i.test(c.ref)||/usb|header|排针|端子|jst|xh|ph/i.test(c.value||''))
    if(conns.length){
      groups.push({id:'conn',title:'接插件与外部接口',count:conns.length+' 颗器件',meta:conns.slice(0,6).map(c=>c.ref).join('、')+(conns.length>6?' …':''),target:conns[0].ref,note:'当前板边锁定工具待 V1.5'})
    }
  }else if(task?.plan?.targets?.length){
    groups.push({id:'plan',title:'规划范围目标',count:task.plan.targets.length+' 项',meta:task.plan.targets.join('、'),target:'',note:'来自当前任务规划'})
  }
  return groups
}

function renderMiniBoardSvg(board,esc){
  if(!board?.width||!board?.height){
    return '<div class="v1-empty-canvas"><strong>尚未加载 PCB 板图</strong><p>可先在 ① 导入与板框加载本地工程，或在右侧填写需求直接发起自动设计。</p></div>'
  }
  const w=Number(board.width),h=Number(board.height)
  const pad=Math.max(w,h)*0.08
  const vb=[(-pad).toFixed(2),(-pad).toFixed(2),(w+pad*2).toFixed(2),(h+pad*2).toFixed(2)].join(' ')
  const outline=(board.outline||[]).map(line=>
    '<polyline fill="none" stroke="#94A3B8" stroke-width="'+Math.max(0.18,Math.max(w,h)/220).toFixed(3)+'" points="'+
    line.map(([x,y])=>Number(x).toFixed(2)+','+Number(y).toFixed(2)).join(' ')+'"/>'
  ).join('')
  const parts=(board.components||[]).slice(0,400).map(c=>{
    const cw=Number(c.w||2),ch=Number(c.h||1.2)
    return '<g transform="translate('+Number(c.x||0).toFixed(2)+' '+Number(c.y||0).toFixed(2)+') rotate('+Number(c.angle||0)+')">'+
      '<rect x="'+(-cw/2).toFixed(2)+'" y="'+(-ch/2).toFixed(2)+'" width="'+cw.toFixed(2)+'" height="'+ch.toFixed(2)+'" rx="0.2" fill="#1B2130" stroke="#6366F1" stroke-opacity="0.7" stroke-width="'+Math.max(0.08,Math.max(w,h)/450).toFixed(3)+'"/>'+
      '</g>'
  }).join('')
  const labels=(board.components||[]).filter(c=>/^U|J|Y|CN/i.test(c.ref)).slice(0,40).map(c=>
    '<text x="'+Number(c.x||0).toFixed(2)+'" y="'+Number(c.y||0).toFixed(2)+'" text-anchor="middle" dominant-baseline="central" fill="#E6EDF7" font-size="'+Math.max(1.2,Math.min(2.6,Math.max(w,h)/24)).toFixed(2)+'" font-family="monospace">'+esc(c.ref)+'</text>'
  ).join('')
  return '<svg class="v1-board-preview" viewBox="'+vb+'" role="img" aria-label="板框与器件概览">'+
    '<rect x="0" y="0" width="'+w.toFixed(2)+'" height="'+h.toFixed(2)+'" fill="#0B0E14" stroke="#273043" stroke-width="0.2"/>'+
    outline+parts+labels+'</svg>'
}

function stackupRows(layers){
  if(String(layers)==='4'){
    return [
      ['L1','Top Signal（顶层走线）','TOP'],
      ['L2','GND Plane（参考地模板）','INNER_1'],
      ['L3','PWR Plane（电源内电模板）','INNER_2'],
      ['L4','Bot Signal（底层走线）','BOTTOM']
    ]
  }
  return [
    ['L1','Top Signal（顶层走线）','TOP'],
    ['L2','Bot Signal（底层走线）','BOTTOM']
  ]
}

export function setupWorkbenchV1({esc,safe,toast,getState,actions}){
  let stage='review'
  let reviewRailOpen=false
  let railUserToggled=false
  let lastProjectKey=''
  let lastDfm=null
  let lastDfmKey=''
  let lastFit=null
  let lastFitKey=''
  let checkTab='all'
  let checkQuery=''

  const stepper=$('#pipelineStepper')
  const stagePanels={
    import:$('#v1StageImport'),
    constraints:$('#v1StageConstraints'),
    monitor:$('#v1StageMonitor'),
    signoff:$('#v1StageSignoff')
  }
  const reviewRail=$('#reviewRail')
  const reviewRailBtn=$('#reviewRailBtn')
  const overlayBar=$('#overlayBar')
  const contextBar=$('#contextChipBar')

  function currentKey(state){
    return state.board?.projectId?state.board.projectId+'/'+(state.board.revision??0):state.board?.id||''
  }

  function verificationForBoard(state){
    const {board,revisions,revisionVerification,activeTask}=state
    if(board?.projectId){
      const key=board.projectId+'/'+(board.revision??0)
      if(revisionVerification.has(key))return revisionVerification.get(key)
    }
    if(board?.proof?.verification)return board.proof.verification
    if(activeTask?.projectId&&activeTask.projectId===board?.projectId&&activeTask.revision===board?.revision){
      if(activeTask.result?.verification)return activeTask.result.verification
    }
    const rev=revisions?.find(r=>r.revision===board?.revision)
    if(rev?.verification)return rev.verification
    return null
  }

  function syncReviewRail(state){
    const key=currentKey(state)
    if(key!==lastProjectKey){
      lastProjectKey=key
      if(!railUserToggled){
        // Keep large-150 fixture wide by default (>=1300px canvas at 1440px viewport).
        reviewRailOpen=Boolean(state.board?.projectId&&state.board?.id!=='large-150'&&window.innerWidth>=1180)
      }
    }
    const showRail=stage==='review'&&reviewRailOpen&&Boolean(state.board)&&state.view!=='sch'
    if(reviewRail)reviewRail.hidden=!showRail
    const expandBtn=$('#expandReviewBtn')
    if(expandBtn){
      expandBtn.hidden=!(stage==='review'&&!showRail&&Boolean(state.board)&&state.view!=='sch'&&$('#liveDesign').hidden&&$('#planPreview').hidden)
    }
    if(reviewRailBtn){
      reviewRailBtn.classList.toggle('active',showRail)
      reviewRailBtn.setAttribute('aria-pressed',String(showRail))
    }
    const showOverlay=stage==='review'&&Boolean(state.board)&&state.view==='pcb'&&$('#liveDesign').hidden&&$('#planPreview').hidden
    if(overlayBar)overlayBar.hidden=!showOverlay
    if(overlayBar){
      const singleBtn=$('#overlaySingleBtn')
      if(singleBtn)singleBtn.classList.toggle('active',Boolean(state.singleLayer))
    }
    actions.onRailToggle?.()
  }

  function renderStepper(state){
    if(!stepper)return
    const {board,jobs,activeTask}=state
    const list=[...jobs.values()]
    const runningCount=list.filter(isBusy).length
    const hasCompleted=list.some(t=>t.status==='completed')
    const v=verificationForBoard(state)
    const verifiedOk=v?.native?.status==='passed'||v?.manufacturing?.status==='passed'
    const done={
      import:Boolean(board),
      constraints:Boolean(board||activeTask||list.length),
      monitor:hasCompleted&&!runningCount,
      review:false,
      signoff:verifiedOk
    }
    stepper.innerHTML=STAGES.map(([id,num,label,shortLabel])=>{
      const classes=['v1-step']
      if(stage===id)classes.push('is-current')
      else if(done[id])classes.push('is-done')
      const badge=id==='monitor'&&runningCount?'<b class="v1-step-badge">'+runningCount+'</b>':''
      return '<button type="button" class="'+classes.join(' ')+'" data-stage="'+id+'" aria-pressed="'+(stage===id)+'" title="'+esc(label)+'">'+
        '<span class="v1-step-num">'+num+'</span><span class="v1-step-full">'+label+'</span><span class="v1-step-short">'+shortLabel+'</span>'+badge+'</button>'
    }).join('<span class="v1-step-sep" aria-hidden="true">›</span>')
  }

  function renderImport(state){
    const el=stagePanels.import
    if(!el||el.hidden)return
    const {board,activeTask,edaStatus}=state
    const evidence=activeTask?.plan?.partEvidence||[]
    const counts=evidence.reduce((a,p)=>{
      const st=p.status||(p.missing?.length?'conflict':p.documents?.length?'verified':'unconfirmed')
      a[st]++
      return a
    },{verified:0,unconfirmed:0,conflict:0})
    const boardCard=board
      ?'<div class="v1-kv-grid">'+
        '<div><span>工程名称</span><strong>'+esc(board.name)+'</strong></div>'+
        '<div><span>板框尺寸</span><strong class="mono">'+Number(board.width).toFixed(2)+' × '+Number(board.height).toFixed(2)+' mm</strong></div>'+
        '<div><span>板层结构</span><strong class="mono">'+esc((board.layers?.length??board.layers)||'—')+' 层</strong></div>'+
        '<div><span>器件 / 网络</span><strong class="mono">'+esc(board.components?.length??0)+' 器件 · '+esc(board.nets?.length??0)+' 网络</strong></div>'+
        '</div>'+
        (board.estimatedBounds?'<p class="v1-warn">未检测到显式板框，当前尺寸按图元范围估算。</p>':'')+
        (board.workspaceDir?'<div class="workspace"><small>工作目录：'+esc(board.workspaceDir)+'</small><button type="button" data-folder="'+esc(board.workspaceDir)+'">打开目录</button></div>':'')
      :'<div class="v1-empty"><strong>尚未加载本地 PCB 工程</strong><p>点击右侧按钮导入已有板图，或直接前往 ② 意图与约束 从零描述电路需求。</p></div>'
    const evHtml=evidence.length
      ?'<p class="v1-muted">已核验 '+counts.verified+' · 未确认 '+counts.unconfirmed+' · 冲突 '+counts.conflict+'（缺证据不等于器件错误）</p>'+
        '<ul class="v1-mini-list">'+evidence.slice(0,12).map(p=>'<li><span class="mono">'+esc(p.ref)+' · '+esc(p.mpn||p.part||'—')+'</span><span class="v1-chip">'+(p.status==='verified'?'已核验':p.status==='conflict'?'冲突':'未确认')+'</span></li>').join('')+'</ul>'
      :'<p class="v1-muted">当前无器件证据报告。可在发起设计任务完成查库后在此核对型号后缀、封装和焊盘。</p>'
    el.innerHTML='<div class="v1-stage-wrap">'+
      '<header class="v1-stage-head"><div><h2>① 导入与板框核对</h2><p>读取真实本地工程文件，核对板框尺寸、层数与器件依据状态。</p></div>'+
      '<div class="v1-head-actions"><button type="button" class="primary" data-stage-go="constraints">下一步：意图与约束 →</button></div></header>'+
      '<div class="v1-grid-2">'+
      '<article class="v1-card"><h3>工程导入</h3>'+
      '<div class="v1-btn-row"><button type="button" class="primary" data-v1-open="file">选择工程文件</button><button type="button" data-v1-open="dir">打开目录</button><button type="button" data-v1-open="fixture">加载 150 器件测试板</button></div>'+
      '<div class="v1-format-list">'+
      '<span class="v1-chip is-ok">已接入：.epcb2 / .eprj3</span>'+
      '<span class="v1-chip is-ok">已接入：.kicad_pcb</span>'+
      '<span class="v1-chip is-ok">已接入：.PcbDoc (ASCII)</span>'+
      '<span class="v1-chip is-ok">已接入：.zip / .epro2</span>'+
      '<span class="v1-chip is-off">未接入：Allegro .brd</span>'+
      '<span class="v1-chip is-off">未接入：ODB++</span>'+
      '</div>'+
      '<p class="v1-muted">本机 CLI：JLCEDA Pro '+(edaStatus?.available?'已检测到':'未检测到')+' · KiCad '+(edaStatus?.kicad?.available?'已检测到':'未检测到')+'</p>'+
      '</article>'+
      '<article class="v1-card"><h3>当前板框与工程摘要</h3>'+boardCard+'</article>'+
      '<article class="v1-card v1-span-2"><h3>封装与器件依据状态</h3>'+evHtml+'</article>'+
      '</div></div>'
  }

  function activeComposerHost(state){
    return $(state.board?'#copilotComposer':'#launchComposer')||$('#copilotComposer')
  }

  function sanityHtml(promptVal,layersVal,hasService,serviceLabel,edaStatus){
    const checks=[
      [Boolean(promptVal.trim()),'设计/改板需求文本',promptVal.trim()?'已填写 ('+promptVal.trim().length+' 字)':'待填写'],
      [hasService,'AI 模型配置',hasService?serviceLabel:'未选择供应商（仅可运行本地几何检查）'],
      [Boolean(edaStatus?.available||edaStatus?.kicad?.available),'EDA CLI 可用性',(edaStatus?.available?'JLCEDA 可用':'JLCEDA 未检测到')+' · '+(edaStatus?.kicad?.available?'KiCad 可用':'KiCad 未检测到')]
    ]
    const layerMismatch=promptVal.match(/(?:^|[^0-9])([24二两四])\s*层(?:板|电路|PCB)?/i)?.[1]
    if(layerMismatch){
      const inferred='4四'.includes(layerMismatch)?'4':'2'
      if(inferred!==layersVal)checks.push([false,'需求层数一致性','文本提及 '+inferred+' 层，当前选择 '+layersVal+' 层'])
    }
    return checks.map(([ok,label,detail])=>'<div class="v1-sanity-row '+(ok?'is-ok':'is-warn')+'"><span>'+(ok?'✓':'!')+'</span><b>'+esc(label)+'</b><small>'+esc(detail)+'</small></div>').join('')
  }

  function renderConstraints(state){
    const el=stagePanels.constraints
    if(!el||el.hidden)return
    const {board,activeTask,edaStatus,modelProfiles}=state
    const comp=activeComposerHost(state)
    const promptVal=comp?.querySelector('textarea')?.value||''
    const targetVal=comp?.querySelector('.target')?.value||'auto'
    const layersVal=comp?.querySelector('.board-layers')?.value||'2'
    const profileVal=comp?.querySelector('.board-profile')?.value||'mcu'
    const policyVal=comp?.querySelector('.policy')?.value||'auto'
    const effortVal=comp?.querySelector('.effort')?.value||'auto'
    const serviceSel=comp?.querySelector('.service')
    const serviceLabel=serviceSel?.options?.[serviceSel.selectedIndex]?.textContent||'未选择模型'
    const hasService=Boolean(serviceSel?.value)
    const syncModels=()=>fillModelSelectors($('#v1Provider'),$('#v1Model'),modelProfiles)
    if(el.contains(document.activeElement)&&['v1Prompt','v1Provider','v1Model'].includes(document.activeElement.id)){
      syncModels()
      const sanityBox=el.querySelector('.v1-sanity-body')
      if(sanityBox)sanityBox.innerHTML=sanityHtml($('#v1Prompt').value,layersVal,hasService,serviceLabel,edaStatus)
      return
    }
    const groups=classifyCircuits(board,activeTask)
    const groupHtml=groups.length
      ?groups.map(g=>'<button type="button" class="v1-circuit-item" data-v1-focus="'+escapeAttr(esc,g.target)+'">'+
        '<div><strong>'+esc(g.title)+'</strong><span class="v1-chip">'+esc(g.count)+'</span></div>'+
        '<small class="mono">'+esc(g.meta)+'</small><span class="v1-note">'+esc(g.note)+'</span></button>').join('')
      :'<p class="v1-muted">暂无已识别电路块。加载板图或生成规划后，将按真实位号与网络自动归纳。</p>'
    const stack=stackupRows(layersVal)
    const checkHtml=sanityHtml(promptVal,layersVal,hasService,serviceLabel,edaStatus)

    el.innerHTML='<div class="v1-stage-wrap">'+
      '<header class="v1-stage-head"><div><h2>② 意图与约束配置</h2><p>集中确认关键电路块、目标 EDA 后端、层叠模板与执行策略，同步至实际任务提交。</p></div>'+
      '<div class="v1-head-actions"><button type="button" data-stage-go="review">回到 ④ 画布审阅</button><button type="button" class="primary" id="v1StartAuto">开始全自动画板 ▶</button></div></header>'+
      '<div class="v1-constraints-grid">'+
      '<article class="v1-card"><h3>关键电路识别 <span class="v1-chip">'+(board?'按当前板图':'按任务规划')+'</span></h3>'+
      '<div class="v1-circuit-list">'+groupHtml+'</div>'+
      '<button type="button" class="v1-disabled-btn" disabled>＋ 自定义电路组 / 差分阻抗 · 待 V1.5</button>'+
      '</article>'+
      '<article class="v1-card v1-preview-card"><h3>板框与预约束画布</h3>'+
      '<div class="v1-toolbar-disabled" role="group" aria-label="约束工具">'+
      '<button type="button" disabled title="规划中">🔒 固定件 · 待 V1.5</button>'+
      '<button type="button" disabled title="规划中">划分区 · 待 V1.5</button>'+
      '<button type="button" disabled title="规划中">禁布区 · 待 V1.5</button>'+
      '<button type="button" data-stage-go="review">前往 2D 画布测距 (M)</button></div>'+
      '<div class="v1-svg-host">'+renderMiniBoardSvg(board,esc)+'</div>'+
      '<p class="v1-muted">当前为板框与器件概览（只读），多边形 Keepout / Floorplan / 限高区绘制将在 V1.5 接入。</p>'+
      '</article>'+
      '<article class="v1-card"><h3>工艺、后端与执行参数</h3>'+
      '<div class="v1-form">'+
      '<div class="v1-form-pair"><label>当前供应商<select id="v1Provider"></select></label>'+
      '<label>当前模型<select id="v1Model" hidden></select></label></div>'+
      '<label>设计需求 / 约束指令<textarea id="v1Prompt" rows="4" placeholder="描述电路模块、供电、接口与关键约束…">'+esc(promptVal)+'</textarea></label>'+
      '<label>目标 EDA 后端<select id="v1Target">'+
      [['auto','自动选用 EDA'],['jlc','嘉立创专业版 (.eprj3)'],['altium','Altium Designer (.PrjPcb/.PcbDoc)'],['kicad','KiCad (.kicad_pcb)']].map(([v,t])=>'<option value="'+v+'"'+(v===targetVal?' selected':'')+'>'+t+'</option>').join('')+
      '</select></label>'+
      '<div class="v1-form-pair">'+
      '<label>板层结构<select id="v1Layers"><option value="2"'+(layersVal==='2'?' selected':'')+'>2 层板</option><option value="4"'+(layersVal==='4'?' selected':'')+'>4 层板 (内电层)</option></select></label>'+
      '<label>执行策略<select id="v1Policy"><option value="auto"'+(policyVal==='auto'?' selected':'')+'>规划后自动执行</option><option value="approve"'+(policyVal==='approve'?' selected':'')+'>先规划后确认</option></select></label>'+
      '</div>'+
      (layersVal==='4'?'<label>四层设计策略<select id="v1Profile">'+
        [['mcu','MCU 通用'],['usb','USB 接口'],['analog','模拟采集'],['power','电源控制']].map(([v,t])=>'<option value="'+v+'"'+(v===profileVal?' selected':'')+'>'+t+'</option>').join('')+
        '</select></label>':'')+
      '<label>推理强度<select id="v1Effort">'+
      [['auto','自动'],['low','低'],['medium','中'],['high','高']].map(([v,t])=>'<option value="'+v+'"'+(v===effortVal?' selected':'')+'>'+t+'</option>').join('')+
      '</select></label>'+
      '<div class="v1-stackup"><h4>叠层模板说明 <span class="v1-chip is-off">未做阻抗求解</span></h4>'+
      stack.map(([l,desc,cls])=>'<div class="v1-stack-row"><span class="v1-layer-dot" data-l="'+cls+'"></span><b class="mono">'+l+'</b><span>'+desc+'</span></div>').join('')+'</div>'+
      '<div class="v1-sanity"><h4>启动前预检</h4><div class="v1-sanity-body">'+checkHtml+'</div></div>'+
      '</div></article></div></div>'

    syncModels()
    $('#v1Provider').onchange=safe(async e=>{
      await actions.selectProvider(e.target.value)
      renderConstraints(getState())
    })
    $('#v1Model').onchange=safe(async e=>{
      const activeId=getState().modelProfiles.find(p=>p.active)?.id
      if(activeId)await actions.selectModel(activeId,e.target.value)
      renderConstraints(getState())
    })
    const sync=(id,selector,isText)=>{
      const node=$(id)
      if(!node)return
      const handler=()=>{
        const target=activeComposerHost(getState())
        if(!target)return
        const field=target.querySelector(selector)
        if(!field)return
        field.value=node.value
        field.dispatchEvent(new Event(isText?'input':'change',{bubbles:true}))
        if(id==='#v1Layers')renderConstraints(getState())
        else if(id==='#v1Prompt'){
          const st=getState(),compHost=activeComposerHost(st),sSel=compHost?.querySelector('.service')
          const box=el.querySelector('.v1-sanity-body')
          if(box)box.innerHTML=sanityHtml(node.value,compHost?.querySelector('.board-layers')?.value||'2',Boolean(sSel?.value),sSel?.options?.[sSel.selectedIndex]?.textContent||'未选择模型',st.edaStatus)
        }
      }
      node.addEventListener(isText?'input':'change',handler)
    }
    sync('#v1Prompt','textarea',true)
    sync('#v1Target','.target',false)
    sync('#v1Layers','.board-layers',false)
    sync('#v1Profile','.board-profile',false)
    sync('#v1Policy','.policy',false)
    sync('#v1Effort','.effort',false)
    const start=$('#v1StartAuto')
    if(start)start.onclick=safe(async()=>{
      const compHost=activeComposerHost(getState())
      if(!compHost)return
      const modeSel=compHost.querySelector('.mode')
      if(modeSel){modeSel.value='design';modeSel.dispatchEvent(new Event('change',{bubbles:true}))}
      const promptEl=compHost.querySelector('textarea')
      const txt=$('#v1Prompt')?.value?.trim()||''
      if(!txt){$('#v1Prompt')?.focus();return toast('请先填写设计需求')}
      if(promptEl)promptEl.value=txt
      compHost.querySelector('.run')?.click()
    })
  }

  function renderMonitor(state){
    const el=stagePanels.monitor
    if(!el||el.hidden)return
    const {jobs}=state
    const list=[...jobs.values()].sort((a,b)=>Number(isBusy(b))-Number(isBusy(a))||b.created-a.created)
    const running=list.filter(isBusy)
    const done=list.filter(t=>t.status==='completed').length
    const cards=list.map(t=>{
      const current=t.steps?.find(s=>['active','retry'].includes(s.status))
      const total=t.totalSteps??t.steps?.length??0
      const completed=t.completedSteps??t.steps?.filter(s=>s.status==='done').length??0
      const hasResume=Boolean((t.resumableCheckpoint?.available===true||(t.layoutSeal||t.routingSeal))&&!t.checkpointConsumedBy&&['failed','paused'].includes(t.status))
      const resumeAttr=t.routingSeal?'data-resume-routing="'+esc(t.id)+'"':'data-resume-layout="'+esc(t.id)+'"'
      const failText=t.failureCode?FAILURE_TEXT[t.failureCode]||t.failureCode:''
      return '<article class="v1-swimlane '+esc(t.status)+'" data-id="'+esc(t.id)+'">'+
        '<div class="v1-swim-head"><b class="dot"></b><strong>'+esc(t.title)+'</strong><span class="v1-chip">'+esc(STATUS_TEXT[t.status]||t.status)+'</span></div>'+
        '<div class="v1-swim-meta mono"><span>'+(t.mode==='design'?'自动设计':t.mode==='edit'?'局部改板':'只读诊断')+'</span>'+
        (t.plan?.layers?'<span>'+t.plan.layers+' 层</span>':'')+
        '<span>'+completed+' / '+total+' 步 · '+esc(t.progress??0)+'%</span>'+
        '<time data-time="'+esc(t.id)+'">'+actions.timer(t)+'</time></div>'+
        '<progress value="'+esc(t.progress??0)+'" max="100"></progress>'+
        '<p class="v1-swim-step">'+esc(failText?failText+' · '+(t.error||''):current?.label||t.result?.summary||t.error||'等待工具输出')+'</p>'+
        '<div class="v1-btn-row">'+
        '<button type="button" data-jump="'+esc(t.id)+'">立即预览</button>'+
        (t.canPause&&t.status==='running'?'<button type="button" data-pause="'+esc(t.id)+'">暂停</button>':'')+
        (hasResume?'<button type="button" class="primary" '+resumeAttr+'>恢复</button>':'')+
        (isBusy(t)?'<button type="button" data-cancel="'+esc(t.id)+'">终止分支</button>':'')+
        '</div></article>'
    }).join('')

    el.innerHTML='<div class="v1-stage-wrap">'+
      '<header class="v1-stage-head"><div><h2>③ 自动布局布线监控</h2><p>实时展示任务队列、步骤进度与运行状态（运行中 '+running.length+' · 已完结 '+done+' · 总计 '+list.length+'）。</p></div>'+
      '<div class="v1-head-actions">'+
      '<button type="button" disabled title="通知推送尚未接入">后台推送通知 · 未接入</button>'+
      '<button type="button" id="v1StopAll"'+(running.length?'':' disabled')+'>停止全部任务</button>'+
      '<button type="button" data-stage-go="review">返回 ④ 审阅</button></div></header>'+
      (cards?'<div class="v1-swimlanes">'+cards+'</div>':'<div class="v1-empty"><strong>当前无运行中或历史任务</strong><p>前往 ② 意图与约束 发起设计任务后，可在此监控并行进度。</p><button type="button" class="primary" data-stage-go="constraints">去意图与约束发起任务</button></div>')+
      '<article class="v1-card v1-chart-placeholder"><h3>实时收敛监控曲线 <span class="v1-chip is-off">待 V1.5</span></h3>'+
      '<p class="v1-muted">需后端按迭代轮次采集布通率 (%)、过孔数与 DRC 违规数时序数据；当前版本不绘制估算或占位曲线。</p>'+
      '</article></div>'

    const stopAll=$('#v1StopAll')
    if(stopAll)stopAll.onclick=safe(async()=>{
      for(const t of running)await actions.cancelTask(t.id)
      toast('已向 '+running.length+' 个任务发送取消指令')
    })
  }

  function renderReviewRail(state){
    if(!reviewRail||reviewRail.hidden)return
    const {board,revisions,activeRevId,revisionVerification,activeTask,jobs}=state
    const candList=$('#v1Candidates')
    const checksTree=$('#v1ChecksTree')
    if(candList){
      const revs=[...(revisions||[])].reverse()
      const items=revs.length
        ?revs.map((r,idx)=>{
          const v=revisionVerification.get(board.projectId+'/'+r.revision)||r.verification
          const nState=v?.native?.status||'not_run'
          const mState=v?.manufacturing?.status||'not_run'
          const active=r.id===activeRevId
          return '<button type="button" class="v1-cand'+(active?' is-active':'')+'" data-v1-rev="'+esc(r.id)+'">'+
            '<div class="v1-cand-top"><strong class="mono">'+esc(r.id)+(r.revision===0?' 原图':'')+'</strong>'+(idx===0?'<span class="v1-chip is-ok">最新</span>':'')+'</div>'+
            '<small>'+esc(r.summary||'本地修订')+'</small>'+
            '<div class="v1-cand-pills"><span class="acc-pill is-'+esc(nState)+'">原生 '+VERIFY_TEXT[nState]+'</span><span class="acc-pill is-'+esc(mState)+'">制造 '+VERIFY_TEXT[mState]+'</span></div></button>'
        }).join('')
        :'<p class="v1-muted">'+(board?.id==='large-150'?'测试板为只读视图，无历史修订。':'打开本地工程后显示修订列表。')+'</p>'
      candList.innerHTML=items
    }
    if(checksTree){
      const groups=[]
      const v=verificationForBoard(state)
      const n=v?.native||{}
      const nStatus=n.status||'not_run'
      groups.push({
        tab:'erc_drc',
        title:'原生 ERC / DRC',
        badge:nStatus==='passed'?'is-pass':nStatus==='failed'||nStatus==='invalidated'?'is-fail':'is-unrun',
        badgeText:VERIFY_TEXT[nStatus]||'未运行',
        count:nStatus==='failed'?Math.max(1,Number(n.drcCount||0)):nStatus==='invalidated'?1:0,
        items:(n.status&&n.status!=='not_run')&&(n.checkedAt||n.drcCount!=null)
          ?[{label:'DRC '+esc(n.drcCount??'—')+' · 飞线 '+esc(n.ratlineCount??'—')+(n.edaVersion&&n.edaVersion!=='unknown'?' · EDA '+esc(n.edaVersion):''),ref:''}]
          :[{label:'当前修订尚未运行原生检查',ref:''}]
      })
      const task=[activeTask,...jobs.values()].find(t=>t&&(t.projectId&&t.projectId===board?.projectId||t===activeTask)&&t.result?.report?.geometry?.review)
      const review=task?.result?.report?.geometry?.review
      if(review){
        const warnItems=[
          ...(review.warnings||[]).map(w=>({label:w,ref:(w.match(/\b([URCJDLQCY]\d+)\b/)||[])[1]||''})),
          ...(review.bypass||[]).filter(b=>b.mm>3).map(b=>({label:b.pin+' ('+b.net+') → '+(b.ref||'待核对')+' '+b.mm+' mm',ref:b.ref||b.pin?.split('.')[0]||''}))
        ]
        groups.push({
          tab:'erc_drc',
          title:'静态布局与布线审查',
          badge:warnItems.length?'is-warn':'is-pass',
          badgeText:warnItems.length?warnItems.length+' 条提醒':'无提醒',
          count:warnItems.length,
          items:warnItems.length?warnItems.slice(0,12):[{label:'最小异网间距 '+(review.minGapMm??'—')+' mm · '+review.nets.length+' 个网络',ref:''}]
        })
      }
      const key=currentKey(state)
      if(lastFit&&lastFitKey===key){
        const cols=lastFit.fit?.collisions||[]
        groups.push({
          tab:'dfm',
          title:'3D 装壳干涉预检',
          badge:lastFit.fit?.passed?'is-pass':'is-fail',
          badgeText:lastFit.fit?.passed?'通过':cols.length+' 处干涉',
          count:lastFit.fit?.passed?0:cols.length,
          items:cols.length?cols.slice(0,12).map(c=>({label:c.ref+' '+(c.layer==='TOP'?'顶盖':'底盖')+' +'+c.excessMm+' mm',ref:c.ref,view:'view3d'})):[{label:'最小余量 '+Number(lastFit.fit.minEdgeMarginMm||0).toFixed(2)+' mm',ref:''}]
        })
      }
      if(lastDfm&&lastDfmKey===key){
        const bad=lastDfm.checks.filter(c=>c.status!=='pass')
        groups.push({
          tab:'dfm',
          title:'DFM 制造检查',
          badge:!lastDfm.passed?'is-fail':bad.length?'is-warn':'is-pass',
          badgeText:lastDfm.score+' / 100',
          count:bad.length,
          items:(bad.length?bad:lastDfm.checks.slice(0,4)).slice(0,8).map(c=>({label:c.label+' · '+c.detail,ref:''}))
        })
      }else{
        const mStatus=v?.manufacturing?.status||'not_run'
        groups.push({
          tab:'dfm',
          title:'DFM 制造检查',
          badge:mStatus==='passed'?'is-pass':mStatus==='failed'?'is-fail':'is-unrun',
          badgeText:VERIFY_TEXT[mStatus]||'未运行',
          count:mStatus==='failed'?1:0,
          items:[{label:'点击 ⑤ 核验与交付 或“交付与 DFM”执行检查',ref:''}]
        })
      }
      const obs=activeTask?.nearbyObstacles||[]
      if(obs.length){
        groups.push({
          tab:'erc_drc',
          title:'附近障碍观测（非根因）',
          badge:'is-warn',
          badgeText:obs.length+' 项',
          count:obs.length,
          items:obs.slice(0,8).map(o=>({label:(o.id||o.kind)+' · '+(o.net||'')+' '+o.distMm+' mm',ref:String(o.id||'').split('.')[0]}))
        })
      }
      const evidence=activeTask?.plan?.partEvidence||[]
      if(evidence.length){
        const issues=evidence.filter(p=>p.status!=='verified')
        groups.push({
          tab:'erc_drc',
          title:'器件依据核验',
          badge:issues.some(p=>p.status==='conflict')?'is-fail':issues.length?'is-warn':'is-pass',
          badgeText:issues.length?issues.length+' 项待核':'已核验',
          count:issues.length,
          items:(issues.length?issues:evidence).slice(0,8).map(p=>({label:p.ref+' · '+(p.mpn||p.part||'—')+' ('+(p.status==='verified'?'已核验':p.status==='conflict'?'冲突':'未确认')+')',ref:p.ref}))
        })
      }
      groups.push({tab:'erc_drc',title:'阻抗匹配',badge:'is-off',badgeText:'未接入',count:0,items:[{label:'仅静态规则，未做场求解',ref:''}]})
      groups.push({tab:'erc_drc',title:'载流与温升',badge:'is-off',badgeText:'未接入',count:0,items:[{label:'未做热仿真计算',ref:''}]})

      const failCount=groups.filter(g=>g.badge==='is-fail').reduce((s,g)=>s+(g.count||1),0)
      const warnCount=groups.filter(g=>g.badge==='is-warn').reduce((s,g)=>s+(g.count||1),0)
      const nativeLabel=VERIFY_TEXT[nStatus]||'未运行'
      const railCount=$('#v1RailCount')
      if(railCount)railCount.textContent=failCount+warnCount?(failCount+warnCount)+' 项待核':nativeLabel

      const controls=$('#v1ChecksControls')
      if(controls){
        if(!$('#v1CheckSearch')){
          controls.innerHTML='<div class="v1-check-tabs" role="tablist" aria-label="检查类别">'+
            [['all','全部'],['erc_drc','ERC/DRC'],['dfm','DFM']].map(([id,label])=>
              '<button type="button" role="tab" data-v1-check-tab="'+id+'" aria-selected="'+(checkTab===id)+'">'+label+'</button>').join('')+
            '</div>'+
            '<div class="v1-check-summary">'+
              '<div><b class="mono is-fail" data-v1-sum="fail">0</b><span>阻断</span></div>'+
              '<div><b class="mono is-warn" data-v1-sum="warn">0</b><span>提醒</span></div>'+
              '<div><b class="mono" data-v1-sum="native">未运行</b><span>原生检查</span></div>'+
            '</div>'+
            '<input id="v1CheckSearch" type="search" placeholder="筛选规则、位号或网络…" aria-label="筛选核验项" autocomplete="off">'
          $('#v1CheckSearch').addEventListener('input',e=>{
            checkQuery=e.target.value
            renderReviewRail(getState())
          })
        }
        for(const b of controls.querySelectorAll('[data-v1-check-tab]')){
          const active=b.dataset.v1CheckTab===checkTab
          b.classList.toggle('active',active)
          b.setAttribute('aria-selected',String(active))
        }
        const sf=controls.querySelector('[data-v1-sum=fail]')
        const sw=controls.querySelector('[data-v1-sum=warn]')
        const sn=controls.querySelector('[data-v1-sum=native]')
        if(sf){sf.textContent=String(failCount);sf.classList.toggle('is-zero',failCount===0)}
        if(sw){sw.textContent=String(warnCount);sw.classList.toggle('is-zero',warnCount===0)}
        if(sn){sn.textContent=nativeLabel;sn.className='mono is-'+esc(nStatus)}
        const qInput=$('#v1CheckSearch')
        if(qInput&&document.activeElement!==qInput&&qInput.value!==checkQuery)qInput.value=checkQuery
      }

      const q=checkQuery.trim().toLowerCase()
      const visible=groups.filter(g=>checkTab==='all'||g.tab===checkTab).map(g=>{
        if(!q)return g
        if(g.title.toLowerCase().includes(q))return g
        const items=g.items.filter(item=>String(item.label).toLowerCase().includes(q)||String(item.ref||'').toLowerCase().includes(q))
        return items.length?{...g,items}:null
      }).filter(Boolean)

      checksTree.innerHTML=visible.length
        ?visible.map(g=>'<details class="v1-check-group '+esc(g.badge)+'" data-severity="'+esc(g.badge)+'" open>'+
          '<summary><span>'+esc(g.title)+'</span><span class="v1-chip '+g.badge+'">'+esc(g.badgeText)+'</span></summary>'+
          '<ul>'+g.items.map(item=>item.ref
            ?'<li class="v1-check-row"><button type="button" class="v1-check-hit" data-v1-hit="'+escapeAttr(esc,item.ref)+'" data-v1-view="'+(item.view||'pcb')+'"><span>'+esc(item.label)+'</span><i class="v1-hit-arrow" aria-hidden="true">↗</i></button>'+
              '<button type="button" class="v1-check-ai" data-v1-ask-ref="'+escapeAttr(esc,item.ref)+'" data-v1-ask-label="'+escapeAttr(esc,item.label)+'" data-v1-view="'+(item.view||'pcb')+'" title="发给 AI 副驾分析">副驾</button></li>'
            :'<li class="v1-check-note">'+esc(item.label)+'</li>').join('')+'</ul></details>').join('')
        :'<div class="v1-check-empty"><p>当前筛选下无匹配条目</p><button type="button" class="subtle" data-v1-reset-filter>重置筛选</button></div>'
    }
  }

  function renderContextBar(state){
    if(!contextBar)return
    const {scope,selectedRef,board}=state
    const chips=[]
    if(scope?.bboxMm){
      chips.push({label:'框选区 '+scope.components.length+' 器件 · '+scope.nets.length+' 网络',kind:'region'})
    }else{
      if(selectedRef)chips.push({label:'位号: '+selectedRef,kind:'ref'})
      const net=scope?.nets?.[0]
      if(net)chips.push({label:'网络: '+net,kind:'net'})
    }
    const chipHtml=chips.length
      ?chips.map(c=>'<button type="button" class="v1-ctx-chip" data-v1-clear-ctx title="清除上下文">'+esc(c.label)+' ×</button>').join('')
      :'<span class="v1-ctx-empty">未选择上下文（在画布点击器件/网络或框选区域）</span>'
    const canEdit=Boolean(board?.projectId&&board?.id!=='large-150'&&selectedRef)
    const canNet=Boolean(scope?.nets?.[0]||(selectedRef&&board?.pads?.some(p=>p.ref===selectedRef&&p.net)))
    contextBar.innerHTML='<div class="v1-ctx-chips">'+chipHtml+'</div>'+
      '<div class="v1-ctx-actions">'+
      '<button type="button" data-v1-ctx-act="local"'+(canEdit?'':' disabled')+'>局部改板</button>'+
      '<button type="button" data-v1-ctx-act="rotate"'+(canEdit?'':' disabled')+'>旋转 90°</button>'+
      '<button type="button" data-v1-ctx-act="net"'+(canNet?'':' disabled')+'>高亮网络</button>'+
      '<button type="button" disabled title="规划中">🔒 锁定 · 待 V1.5</button>'+
      '<button type="button" disabled title="规划中">局部重布 · 待 V1.5</button>'+
      '</div>'
  }

  function renderSignoff(state){
    const el=stagePanels.signoff
    if(!el||el.hidden)return
    const {board}=state
    const real=Boolean(board?.projectId&&board?.id!=='large-150')
    const v=verificationForBoard(state)||{}
    const native=v.native?.status||'not_run'
    const mfg=v.manufacturing?.status||'not_run'
    const hw=v.hardware?.status||'not_run'
    const key=currentKey(state)
    const dfm=lastDfmKey===key?lastDfm:null
    const nativeGerber=$('#includeNativeGerber')?.checked??true
    const includeStep=$('#includeStep3D')?.checked??false

    const checks=[]
    checks.push({level:native==='passed'?'pass':native==='failed'||native==='invalidated'?'fail':'unrun',title:'原生 ERC / DRC / 飞线',detail:v.native?.drcCount!=null?'DRC '+v.native.drcCount+' · 飞线 '+v.native.ratlineCount+(v.native.edaVersion?' · EDA '+v.native.edaVersion:''):'尚未运行原生验收'})
    checks.push({level:dfm?(dfm.passed?(dfm.summary.warn?'warn':'pass'):'fail'):mfg==='passed'?'pass':'unrun',title:'本地 DFM 与基础库检查',detail:dfm?dfm.score+' / 100 · 通过 '+dfm.summary.pass+' · 警告 '+dfm.summary.warn+' · 失败 '+dfm.summary.fail:(v.manufacturing?.score!=null?'历史评分 '+v.manufacturing.score:'尚未在当前会话运行')})
    if(lastFit&&lastFitKey===key){
      checks.push({level:lastFit.fit?.passed?'pass':'fail',title:'3D 装壳干涉预检',detail:lastFit.fit?.passed?'通过，最小余量 '+Number(lastFit.fit.minEdgeMarginMm||0).toFixed(2)+' mm':'存在 '+lastFit.fit.summary.collisionCount+' 处干涉'})
    }
    checks.push({level:'unrun',title:'实物打样验证',detail:hw==='passed'?'已登记通过':'未运行（与原生/制造状态独立）'})

    const fmtRows=[
      ['嘉立创工程 (.eprj3 / .epcb2)','is-ok','已接入'],
      ['KiCad 工程 (.kicad_pcb / .kicad_sch)','is-ok','已接入'],
      ['Altium ASCII (.PrjPcb / .PcbDoc)','is-ok','已接入（仅 ASCII）'],
      ['Gerber RS-274X + Excellon','is-ok','嘉立创板图可导出原生包'],
      ['BOM / CPL 贴片坐标','is-ok','已接入（本地 CSV）'],
      ['3D STEP 模型 (Board_3D.step)','is-ok','嘉立创板图可选导出'],
      ['DFM 报告 (JSON / Markdown)','is-ok','已接入'],
      ['Allegro (.brd) / ODB++','is-off','未接入'],
      ['PDF 多层装配图','is-off','未接入'],
      ['AI 物理与 SI/PI 核验报告','is-off','未接入']
    ]

    el.innerHTML='<div class="v1-stage-wrap">'+
      '<header class="v1-stage-head"><div><h2>⑤ 核验与交付中心</h2><p>独立追踪原生检查、制造检查与实物验证状态；仅导出至当前工程 exports/ 目录，不自动上传或下单。</p></div>'+
      '<div class="v1-head-actions"><button type="button" data-stage-go="review">回到 ④ 审阅</button><button type="button" id="v1OpenDelivery">打开完整交付弹窗</button></div></header>'+
      '<div class="v1-verify-cards">'+
      [['原生检查',native,'ERC / PCB DRC / 飞线'],['制造检查',mfg,'DFM / Gerber / BOM / CPL'],['实物验证',hw,'焊接与上电实测']].map(([label,st,sub])=>
        '<article class="v1-verify-card is-'+esc(st)+'"><small>'+label+'</small><strong>'+VERIFY_TEXT[st]+'</strong><span>'+sub+'</span></article>').join('')+
      '</div>'+
      '<div class="v1-grid-2">'+
      '<article class="v1-card"><h3>投产前门控清单</h3>'+
      '<ul class="v1-check-list">'+checks.map(c=>'<li><span class="v1-chip is-'+c.level+'">'+(c.level==='pass'?'通过':c.level==='warn'?'警告':c.level==='fail'?'阻断':'未运行')+'</span><div><b>'+esc(c.title)+'</b><small>'+esc(c.detail)+'</small></div></li>').join('')+'</ul>'+
      '<div class="v1-btn-row"><button type="button" id="v1RunDfm"'+(real?'':' disabled')+'>运行 DFM 体检</button></div>'+
      (!real?'<p class="v1-muted">请先打开真实本地工程，测试板不支持 DFM 体检与交付打包。</p>':'')+
      '</article>'+
      '<article class="v1-card"><h3>本地交付与导出格式</h3>'+
      '<div class="v1-export-opts">'+
      '<label><input type="checkbox" id="v1OptGerber"'+(nativeGerber?' checked':'')+(real?'':' disabled')+'>包含嘉立创原生 Gerber / 钻孔压缩包</label>'+
      '<label><input type="checkbox" id="v1OptStep"'+(includeStep?' checked':'')+(real?'':' disabled')+'>包含嘉立创原生 3D STEP 模型</label>'+
      '</div>'+
      '<button type="button" class="primary" id="v1ExportPack"'+(real?'':' disabled')+'>生成本地交付包</button>'+
      '<div class="v1-format-table">'+fmtRows.map(([name,cls,label])=>'<div><span>'+esc(name)+'</span><span class="v1-chip '+cls+'">'+esc(label)+'</span></div>').join('')+'</div>'+
      '</article></div></div>'

    const g=$('#v1OptGerber'),st=$('#v1OptStep')
    if(g)g.onchange=()=>{const orig=$('#includeNativeGerber');if(orig)orig.checked=g.checked}
    if(st)st.onchange=()=>{const orig=$('#includeStep3D');if(orig)orig.checked=st.checked}
    $('#v1OpenDelivery')?.addEventListener('click',()=>$('#deliveryBtn')?.click())
    $('#v1RunDfm')?.addEventListener('click',safe(async()=>{
      const btn=$('#v1RunDfm')
      btn.disabled=true
      try{
        const data=await actions.runDfm()
        if(data){lastDfm=data;lastDfmKey=currentKey(getState());render()}
      }finally{btn.disabled=false}
    }))
    $('#v1ExportPack')?.addEventListener('click',safe(async()=>{
      const btn=$('#v1ExportPack')
      btn.disabled=true
      try{
        const pack=await actions.exportPack({includeNativeGerber:g?.checked??true,includeStep3D:st?.checked??false})
        if(pack?.dfm){lastDfm=pack.dfm;lastDfmKey=currentKey(getState());render()}
      }finally{btn.disabled=false}
    }))
  }

  function render(){
    const state=getState()
    renderStepper(state)
    for(const [id,el] of Object.entries(stagePanels)){
      if(el)el.hidden=stage!==id
    }
    syncReviewRail(state)
    renderImport(state)
    renderConstraints(state)
    renderMonitor(state)
    renderReviewRail(state)
    renderContextBar(state)
    renderSignoff(state)
  }

  function setStage(next){
    if(!STAGE_IDS.has(next))return
    stage=next
    render()
    if(stage==='review')actions.onEnterReview?.()
  }

  function toggleReviewRail(open){
    railUserToggled=true
    reviewRailOpen=open===undefined?!reviewRailOpen:Boolean(open)
    if(stage!=='review')stage='review'
    render()
    actions.onEnterReview?.()
  }

  stepper?.addEventListener('click',e=>{
    const btn=e.target.closest('[data-stage]')
    if(btn)setStage(btn.dataset.stage)
  })
  reviewRailBtn?.addEventListener('click',()=>toggleReviewRail())
  $('#closeReviewRail')?.addEventListener('click',()=>toggleReviewRail(false))
  $('#expandReviewBtn')?.addEventListener('click',()=>toggleReviewRail(true))
  document.addEventListener('click',e=>{
    const btn=e.target.closest('button')
    if(!btn)return
    const d=btn.dataset
    if(d.stageGo)setStage(d.stageGo)
    if(d.v1Open==='file')actions.chooseFile()
    if(d.v1Open==='dir')actions.chooseDir()
    if(d.v1Open==='fixture')actions.loadFixture()
    if(d.v1Focus){
      setStage('review')
      actions.focusTarget(d.v1Focus,'pcb')
    }
    if(d.v1Hit)actions.focusTarget(d.v1Hit,d.v1View||'pcb')
    if(d.v1AskRef)actions.askCopilot?.('请结合画布分析并提出局部处理建议：'+d.v1AskLabel,d.v1AskRef,d.v1View||'pcb')
    if(d.v1CheckTab){checkTab=d.v1CheckTab;renderReviewRail(getState())}
    if('v1ResetFilter' in d){
      checkTab='all';checkQuery=''
      const q=$('#v1CheckSearch');if(q)q.value=''
      renderReviewRail(getState())
    }
    if(d.v1Rev)actions.selectRevision(d.v1Rev)
    if('v1ClearCtx' in d)actions.clearContext()
    if(d.v1CtxAct==='local')actions.openLocalEdit()
    if(d.v1CtxAct==='rotate')actions.rotateSelected()
    if(d.v1CtxAct==='net')actions.highlightSelectedNet()
    if(btn.id==='overlaySingleBtn')actions.toggleSingleLayer()
    if(btn.id==='v1RefreshChecks')render()
  })

  return {
    setStage,
    getStage:()=>stage,
    toggleReviewRail,
    refresh:render,
    setDfm(data){lastDfm=data;lastDfmKey=currentKey(getState());render()},
    setEnclosureFit(data){lastFit=data;lastFitKey=currentKey(getState());render()}
  }
}
