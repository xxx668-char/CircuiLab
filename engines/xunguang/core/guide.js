import {model, bill, validate} from './plan.js'
import {drawing} from '../cad/drawing.js'

const esc = value => String(value ?? '').replace(/[&<>"']/g, c => '&#' + c.charCodeAt(0) + ';')
const title = '光电循迹小车'
const boardUrl = 'https://www.st.com/resource/en/user_manual/um1472-discovery-kit-for-stm32f407-mcus-stmicroelectronics.pdf'
const driverUrl = 'https://www.pololu.com/file/download/TB6612FNG.pdf?file_id=0J86'
const pins = {sensors:['PD0','PD1','PD2','PD3','PD6'], direction:['PD8','PD9','PD10','PD11'], pwm:['PB0','PB1']}
const num = value => Number.isFinite(value) ? Number(value.toFixed(3)) : '—'
const part = (id,label) => '<button type="button" data-part="'+id+'">定位'+label+'</button>'
const section = (name,body) => '<h3>'+name+'</h3>'+body
const table = (head,rows) => '<table><thead><tr>'+head.map(v=>'<th>'+esc(v)+'</th>').join('')+'</tr></thead><tbody>'+rows.map(row=>'<tr>'+row.map(v=>'<td>'+esc(v)+'</td>').join('')+'</tr>').join('')+'</tbody></table>'
const list = items => '<ol>'+items.map(v=>'<li>'+v+'</li>').join('')+'</ol>'
const warn = body => '<div class="guide-note">'+body+'</div>'
function page(n,title,revision,content){
 return `<section class="guide-sheet">
   <div class="guide-cap"><span>循光工坊　/　制作指导书</span><b>V${revision}　·　0${n} / 06</b></div>
   <h2>${title}</h2>${content}
 </section>`
}

const paths={training:'training/training.json',
 cad:'cad/checks.json',build:'build/build.json',single:'single/trace.json',
 full:'full/report.json',faults:'faults/report.json',wave:'wave/waveforms.json',
 mcu:'mcu/trace.json',mcuFull:'mcuFull/report.json',mcuFaults:'mcuFaults/report.json',tune:'tune/report.json'
}
const names={training:'拓展训练 · 双端',cad:'装配与 STEP 回读',build:'目标板双构建',single:'桌面试跑',full:'桌面验收',faults:'桌面故障注入',wave:'固件波形回放',mcu:'固件试跑',mcuFull:'固件验收',mcuFaults:'固件故障注入',tune:'增益比较'}
const built = (project,steps) => project.status!=='stale'&&steps.build?.ok===true&&/^[0-9a-f]{64}$/i.test(steps.build.elf)
function checkRows(project,v){
 const labels = {straight:'直线',circle:'圆环',s:'S 弯'}
 return Object.entries(names).map(([key,name])=>{
   const rec=v.steps?.[key]
   const old=project.versions.slice(0,project.head-1).some(r=>r.steps?.[key])
   if(!rec)return [name,old?'待复测':'未运行','—']
   if(project.status==='stale')return [name,'需重新验证','校验不符']
   if(rec.ok!==true)return [name,'未通过',rec.path?paths[key]:'请查看工具记录']
   if(key==='training')return [name,'匹配 '+rec.training?.matched+'/90 对',paths[key]]
   if(key!=='cad'&&(!built(project,v.steps)||rec.elf!==v.steps.build.elf))return [name,'待复测','目标固件记录不符']
   let text='通过'
   if(key==='single'||key==='mcu')text+=' · '+(labels[rec.track]||'单次')
   if(key==='full'||key==='mcuFull')text+=' · '+num(rec.baseline)+'/9 和 '+num(rec.stress)+'/45'
   if(key==='wave')text+=' · '+num(rec.checks)+' 项'
   if(key==='tune')text=rec.improved?'建议增益 '+num(rec.recommendedGain):'保留当前增益'
   if(Number.isSafeInteger(rec.rev)&&rec.rev!==project.head)text+='（沿用 V'+rec.rev+'）'
   return [name,text,paths[key]]
 })
}

function comparison(project,steps){
 const valid=built(project,steps)
 const value=(metric,digits)=>Number.isFinite(metric)?String(Number(metric.toFixed(digits))):'—'
 const matches=r=>valid&&r?.ok===true&&r.elf&&r.elf===steps.build.elf
 const records=[['桌面',steps.single,steps.full],['固件',steps.mcu,steps.mcuFull]]
 if(!records.some(([,a,b])=>matches(a)||matches(b)))return ''
 return table(['试跑','用时 s','偏差 P95 mm','最长失线 ms','54 场最差 P95 mm'],records.map(([label,a,b])=>{
  const row=matches(a)?a.row:null, track={straight:'直线',s:'S 弯',circle:'圆环'}
  return [label+(row?' · '+(track[a.track]||'单次'):''),value(row?.elapsedMs/1000,3),value(row?.p95Mm,4),value(row?.lostMs,0),matches(b)?value(b.maxP95,4):'—']
 }))+'<p class="guide-small">P95 指横向绝对偏差的 95 分位。前 3 列读数来自各自的单次试跑，末列来自整套验收。横线表示缺少有效记录。</p>'
}

function connectionMap(){
 return `<svg viewBox="0 0 680 185" role="img" aria-label="五路数字输入接主控，左右方向和脉宽信号接电机驱动，两组输出分别接电机" xmlns="http://www.w3.org/2000/svg">
  <rect width="680" height="185" rx="10" fill="#f1f6f5"/>
  <g fill="#145d56"><rect x="12" y="31" width="110" height="124" rx="10"/><rect x="175" y="31" width="130" height="124" rx="10"/><rect x="396" y="31" width="118" height="124" rx="10"/></g>
  <g fill="#365064"><rect x="565" y="34" width="100" height="50" rx="25"/><rect x="565" y="101" width="100" height="50" rx="25"/></g>
  <g stroke="#157769" stroke-width="2.5" fill="none"><path d="M122 92H175 m-8 -6 l8 6 -8 6 M305 63H396 m-8 -6 l8 6 -8 6 M305 120H396 m-8 -6 l8 6 -8 6 M514 59H565 m-8 -6 l8 6 -8 6 M514 126H565 m-8 -6 l8 6 -8 6"/></g>
  <g text-anchor="middle" font-size="15" fill="white"><text x="67" y="77">光电阵列</text><text x="67" y="107">左 → 右</text><text x="67" y="132">1  2  3  4  5</text>
    <text x="240" y="76">STM32F407</text><text x="240" y="106">10 ms 采样</text><text x="240" y="132">TIM3</text>
    <text x="455" y="76">TB6612FNG</text><text x="455" y="106">双路驱动</text><text x="455" y="132">A 左 · B 右</text>
    <text x="615" y="65">左电机</text><text x="615" y="132">右电机</text>
    <g font-size="13" fill="#145d56"><text x="149" y="82">5 路</text><text x="350" y="55">方向 × 4</text><text x="350" y="112">PWM × 2</text><text x="540" y="51">A</text><text x="540" y="118">B</text></g>
  </g></svg>`
}

export function guide(p){
 const rev=Number(p.head)
 if(!Number.isSafeInteger(rev)||rev<1||!p.versions?.[rev-1])throw Error('未找到当前版本')
 const v=p.versions[rev-1], spec=validate(v.spec), geometry=model(spec), m=geometry.metrics, bom=bill(spec)
 const pages=[], steps=v.steps||{}
 const add=(heading,body)=>pages.push(page(pages.length+1,heading,rev,body))
 const known=spec.budget==null?'未设预算':spec.budget+' 元预算'
 const limit=spec.budget==null?'按实际采购数量及运费补齐报价。':spec.budget<bom.low?'已估下限超过预算 '+(bom.low-spec.budget)+' 元。先调整选型。':spec.budget<bom.high?'已估上限超过预算。逐项询价后再决定。':'估算范围暂在预算内，补齐未报价项目后再确认。'
 const checks=checkRows(p,v)
 const hasFirmware=built(p,steps)
 add(title,`
   <p class="guide-intro">室内平地 · 浅底黑线 · 双轮差速 · 五路数字光电阵列</p>
   <div class="guide-summary"><div>目标速度<b>${spec.speedMmS} mm/s</b></div><div>探头前伸<b>${spec.probeMm} mm</b></div><div>估计总质量<b>${m.totalG} g</b></div></div>
   ${section('这个版本可以做什么','<p>先核对尺寸与零件，按第 3、4 页检查机械和信号连接，再用第 5 页的方法复现软件测试。最后一页提供常见故障的排查顺序。</p>')}
   ${table(['检查项目','本版结果','包内记录'],checks)}
   <p class="guide-small">“沿用”表示这项检查的输入未变。未运行的步骤和没有生成的文件不会出现在交付包中。</p>
   ${p.pending?warn('当前有未确认的改动。这份指导书只包含已经生效的 V'+rev+' 参数。'):''}
   ${warn('<b>实车未验证。</b> 机械包络、器件额定值、线路保护与标定均需核对。当前模型仅供评审，不能直接用于投产或上电。')}
 `)
 add('材料与预算',`
   <p class="guide-intro">${known}　/　${spec.noPrinter?'切割板材与现成支架':'底盘与支架待定工艺'}</p>
   ${table(['物料','数量','小计（元）','选型核对'],bom.rows.map(([n,q,l,h,hint])=>[n,q,l==null?'待询价':q*l+'–'+q*h,hint]))}
   <div class="guide-total">已估部分 <b>${bom.low}–${bom.high} 元</b>　另有 ${bom.unknown} 项未报价</div>
   ${warn('以上区间是设计估值，未查询实时报价。'+limit)}
   ${section('选件前核对',list([
     '确认主控板的型号、修订号与接口朝向。当前主控外形参考 ST 的 UM1472 文档，支座位置仍需实物复核。',
     '按轮径 '+spec.wheelMm+' mm 计算，无滑移时每轮一转前进约 '+num(m.travelPerTurn)+' mm。目标速度对应轮端约 '+num(60*spec.speedMmS/m.travelPerTurn)+' 转/分。负载、压降和打滑会改变实测值。',
     '按两台电机的额定电压、堵转电流与驱动模块散热能力确定供电。缺少数据时保留候选，不以空载电流确认载流能力。'
   ]))}
   <p class="guide-small">预算、数量、估价和尺寸记录在 project.json。换电机或更改安装方式后需要重新评估。</p>
 `)
 add('装配与尺寸',`
   <p class="guide-intro">整车设计外形 ${m.overall.join(' × ')} mm　/　底盘离地 ${m.deckHeight} mm</p>
   ${drawing(geometry)}
   ${section('断电试装顺序',list([
    '以轮轴中心投影为原点。将左右电机对称放置，轮心距 '+spec.trackMm+' mm。先核对轴套和车轮是否擦碰。'+part('plate','底盘')+part('left-wheel','左轮'),
    '安装随动轮，尾轮支座长度暂取 '+m.casterPostLength+' mm。固定电池并避开轮胎、孔位和轴。'+part('cast-fork','轮叉')+part('pack','电池'),
    '在绝缘支座上核对主控与驱动模块，留出调试线和接插件的插拔空间。勿在主控板上自行增孔。'+part('mcu','主控')+part('drv','驱动'),
    '从轮轴向车头量取 '+spec.probeMm+' mm，放置探头中心。定高柱长 '+m.sensorPostLength+' mm，探头离地暂取 '+m.sensorHeight+' mm。确认左右顺序并复核线束余量。'+part('array','探头')
   ]))}
   ${warn('支架、紧固件和电池尺寸仍为估计。实测尺寸变化后，重建装配并重新验证弯道。')}
 `)

 const namesMatch=Object.keys(pins).every(k=>JSON.stringify(steps.build?.pins?.[k])===JSON.stringify(pins[k]))
 add('接线与电源核对',`
   <p class="guide-intro">信号路径示意。电源、保护和连接器编号须按所选实物另行核对。</p>
   ${connectionMap()}
   ${v.integration?warn('关联板 '+esc(v.integration.board.sha256.slice(0,12))+' · '+(p.boardStale?'快照已失效':v.integration.mapping.ok?'五路端点一致，实物待测':'接口未确认，仅供参考')+'。'+(p.physical&&p.physical.sha256!==v.integration.board.sha256?'设计与实板记录不同。':'')+'参考控制器不得据此直接接线。'):''}
   ${hasFirmware&&namesMatch?'':warn('当前版尚无一致的引脚构建记录。下图表只描述参考源码，暂不按图接线。')}
   ${table(['模块信号','主控端','用途'],[
    ['探头 1 至 5',pins.sensors.join(' / '),'从车体左侧到右侧，黑线为低电平'],
    ['AIN1 / AIN2',pins.direction.slice(0,2).join(' / '),'左轮方向，A 路输出接左电机'],
    ['BIN1 / BIN2',pins.direction.slice(2).join(' / '),'右轮方向，B 路输出接右电机'],
    ['PWMA / PWMB',pins.pwm.join(' / '),'TIM3_CH3 / CH4，复用 AF2，目标 1 kHz']
   ])}
   ${section('通电前尚缺的条件',list([
    '按开发板修订号，将 GPIO 名逐个对应到排针。确认板载外设没有占用这些信号。先查传感器的输出类型和电平，禁止把未知电压直接接到输入脚。',
    '分别核对驱动逻辑电源 VCC、电机电源 VM、控制板电源和信号地。确认电源极性、共地方案、去耦、限流和断电保护。电机电流不能由 GPIO 提供。',
    '参考固件没有控制 STBY。先按实际模块原理图设计独立的待机与断电措施，复核上电默认状态和复位行为。不得把软件停转当作硬件急停。'
   ]))}
   <p class="guide-small">可查阅 <a href="${boardUrl}">ST UM1472 开发板手册</a> 与 <a href="${driverUrl}">TB6612FNG 数据手册</a>。引脚映射取自 firmware/target.c，模块厂商的接线定义仍需另核。</p>
 `)
 add('重建与复测',`
   <p class="guide-intro">参考平台为 Windows x64。查看资料无需联网，复跑需要独立的构建与仿真环境。</p>
   ${section('先确认文件属于同一版','<p>在可信的应用源码根目录打开 PowerShell，将下面的 ZIP 文件名换成你保存的实际路径。脚本会核对 manifest.json 中的大小和 SHA-256。另有可信 ZIP 摘要时，用 --sha256 参数比对来源。</p>')}
   <pre>$bundle = '.\\XunGuang-V${rev}.zip'
python -I -B scripts/reproduce.py $bundle</pre>
   ${section('用同一份代码重建和复跑','<p>请按 docs/reproduce.md 核对 Python、Zig 0.14.1、Unicorn 2.1.4 和 XG_FW_ROOT。核验失败时不要运行来源不明的程序。下列步骤均不烧录实物。</p>')}
   <pre>python -I -B scripts/reproduce.py $bundle --rebuild
python -I -B scripts/reproduce.py $bundle --algorithm --mcu</pre>
   <p>第一条命令对照 build/follower.elf 和 build/follower.bin。第二条重新构建，并复跑桌面算法与虚拟主控。检查 ok、rebuilt、各场 matched 与 identicalTrace。缺失记录不能按通过处理。</p>
   ${hasFirmware?'<p class="guide-small">本版 ELF 文件 SHA-256</p><pre>'+esc(steps.build.elf)+'</pre>':warn('本版缺少可核对的 ELF 记录。先在工作台完成编译，再重新导出工程。')}
   ${section('验收标准',table(['测试组','通过条件'],[
    ['9 次基准','直线、S 弯和圆环各 3 次。全部完赛，横向绝对偏差的 95 分位 ≤ 10 mm，连续失线 ≤ 200 ms。'],
    ['45 次扰动','每条赛道至少 14/15，每类每条至少 4/5。合格次须完赛，偏差 95 分位 ≤ 15 mm，连续失线 ≤ 300 ms。'],
    ['故障反例','接反探头、切断轮命令、全白失线均应检出，恢复后的对照需通过。']
   ]))}
   <p class="guide-small">正式验收速度固定为 250 mm/s。本版目标为 ${spec.speedMmS} mm/s。${spec.speedMmS!==250?'本版只能试跑，另建 250 mm/s 版本后再做正式验收。':''}</p>
 `)
 add('复盘与排障',`
   <p class="guide-intro">每次只改变一个因素。记录改动前后的参数、版本和赛道条件。</p>
   ${comparison(p,steps)}
   ${section('从回放找到异常','<p>在仿真验证中打开“最大偏差”，同时核对探头、横向偏差、速度与左右轮命令。桌面试跑查看 single/trace.json，固件试跑查看 mcu/trace.json。文件只在对应试跑产生记录时提供。</p>')}
   ${table(['现象','先检查','如何复核'],[
    ['转向相反','探头次序、低有效极性和左右电机通道。','让模拟黑线偏左，确认右轮指令高于左轮。再做反接测试。'],
    ['直线偏航','轮径、两轮阻力和驱动增益。','固定同一速度与起点，先控制轮径，再分别改变单侧电机增益。'],
    ['转弯频繁失线','探头前伸与高度、采样周期、阈值。','对照最侧通道有效和全部未检出。移动探头后重新跑弯道。'],
    ['动作振荡','控制增益与左右轮突变。','比较偏差、用时和转向变化。新增益另存版本，避免覆盖原记录。'],
    ['固件异常','核对 ELF 摘要、通道、复用和时钟。','检查 wave/waveforms.json 的周期、占空比和恢复状态。'],
    ['工具报错','依赖、权限或文件校验。','保留原版，核实工具后重新验证。缺失项继续标记待测。']
   ])}
   ${section('这份报告能说明什么','<p>当前控制增益为 '+spec.controlGain+'。每 10 ms 读取五路信号。全部失线后，参考控制器在 10 个采样周期内将输出降到零，车辆仍可能滑行。</p>')}
   ${warn('本次评估使用平面动力学。虚拟主控通过 Unicorn 执行 Cortex-M4 指令，仅建模相关 GPIO、SysTick 和 TIM3 行为。完整时序、实际抓地力、温升、停车距离与续航均未实测。')}
 `)
 return '<article class="guide-book">'+pages.join('')+'</article>'
}

export const guideStyle=`
.guide-book{--gb-accent:#10675e;--gb-ink:#153234;--gb-sub:#486267;--gb-line:#d4e0de;--gb-soft:#f0f6f5;--gb-page:white;--gb-note:#fff4da;--gb-warning:#74410a;color:var(--gb-ink);font:14px/1.7 "Segoe UI","Microsoft YaHei UI",sans-serif;overflow-wrap:anywhere;margin:0 auto;max-width:820px;container-type:inline-size}
@media screen{[data-theme=dark] .guide-book{--gb-accent:#7cdbc3;--gb-ink:#ecf7f5;--gb-sub:#b8cdc9;--gb-line:#344e50;--gb-soft:#233639;--gb-page:#19282d;--gb-note:#42301e;--gb-warning:#ffcf92}}
.guide-book *{box-sizing:border-box}
.guide-sheet{padding:clamp(12px,4cqw,34px);margin-bottom:20px;background:var(--gb-page);border:1px solid var(--gb-line);border-radius:15px}
.guide-book h2{font-size:1.8em;line-height:1.3;letter-spacing:-.035em;margin:1em 0 .42em}
.guide-book h3{font-size:1.13em;margin:1.15em 0 .5em}
.guide-book p,.guide-book ol{color:var(--gb-ink);margin:.65em 0}
.guide-book ol{padding-left:1.6em}
.guide-book li{margin:.54em 0;padding-left:.25em}
.guide-book li::marker,.guide-book a{color:var(--gb-accent);font-weight:600}
.guide-book svg{width:100%;display:block;margin:1em 0}
.guide-book table{color:inherit;border-collapse:collapse;text-align:left;line-height:1.55;width:100%;font-size:.94em;margin:.86em 0;font-variant-numeric:tabular-nums}
.guide-book td,.guide-book th{padding:.54em .7em;vertical-align:top;border-bottom:1px solid var(--gb-line)}
.guide-book th{background:var(--gb-soft);color:var(--gb-accent)}
.guide-sheet:nth-child(5) th:first-child{width:16%}
.guide-book tr,.guide-book li{break-inside:avoid}
.guide-book .guide-cap,.guide-book .guide-summary{display:flex;gap:1em;justify-content:space-between;flex-wrap:wrap;color:var(--gb-accent);padding:0 0 .76em;border-bottom:1px solid var(--gb-line);font-weight:600;font-size:.92em}
.guide-book .guide-intro{color:var(--gb-sub);margin:0 0 1.1em}
.guide-book .guide-summary{background:#115955;color:#d8efeb;padding:1.1em 1.5em;border:0;border-radius:10px;font-weight:400}
.guide-book .guide-summary b{font-size:1.55em;color:white;display:block}
.guide-book .guide-note,.guide-book .guide-total{margin-top:.9em;padding:.8em 1em;color:var(--gb-warning);border-left:3px solid #c2822a;background:var(--gb-note)}
.guide-book .guide-total{border-color:var(--gb-accent);color:var(--gb-accent);background:var(--gb-soft)}
.guide-book .guide-total b{font-size:1.26em}
.guide-book .guide-small{font-size:.9em;color:var(--gb-sub)}
.guide-book button{color:var(--gb-accent);background:var(--gb-soft);border:1px solid var(--gb-line);padding:2px 8px;min-height:26px;margin:2px;border-radius:6px;font-size:12px}
.guide-book button:hover{border-color:var(--gb-accent)}
.guide-book pre{margin:.6em 0;background:var(--gb-soft);padding:.75em;white-space:pre-wrap;word-break:break-all;font:13px/1.65 Consolas,monospace;border-radius:8px}
@container(max-width:510px){.guide-book td,.guide-book th{padding:.4em .28em;font-size:.9em}.guide-book .guide-summary b{font-size:1.18em}.guide-book .guide-summary{padding:.75em;gap:.5em}.guide-book table{table-layout:fixed}}
@media print{
 @page{size:A4;margin:14mm 15mm}
 html,body{margin:0;padding:0;background:white;print-color-adjust:exact;-webkit-print-color-adjust:exact}
 .guide-book{max-width:none;font-size:10.6pt;line-height:1.63;container-type:normal}
 .guide-book button{display:none}
 .guide-sheet{break-before:page;border:0;padding:0;margin:0}
 .guide-sheet:first-child{break-before:auto}
 .guide-book h2{margin-top:.8em}
 .guide-book h3{margin-top:.98em}
 .guide-book a{text-decoration:none}
}
`
export function printable(p){
 return `<!doctype html><html lang="zh-Hans"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'"><title>循光工坊 · ${title}制作指导书 V${esc(Number(p.head))}</title><style>body{margin:0;background:#eef4f3}${guideStyle}</style></head><body>${guide(p).replace(/<button\b[^>]*>[^<]*<\/button>/g,'')}</body></html>`
}
