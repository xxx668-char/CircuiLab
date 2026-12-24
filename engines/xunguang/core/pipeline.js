import {sequence,qualifiedTraining} from './mission.js'
import {spawn} from 'node:child_process'
import fs from 'node:fs'
import {join} from 'node:path'
import {randomUUID} from 'node:crypto'
import {exportCad} from '../cad/export.js'
import {cadParams,model} from './plan.js'
import {version,write,catalog,digest,hash} from './store.js'
import {envForChild,killChild,clean} from './models.js'
export const root=join(import.meta.dirname,'..')
export const titles={training:'竞赛训练 · 双端 180 次',cad:'装配与 STEP 回读',build:'桌面和目标板编译',single:'实时循迹',full:'54 次算法验收',faults:'故障注入',tune:'比较控制参数',wave:'固件波形回放',mcu:'固件闭环',mcuFull:'54 次固件验收',mcuFaults:'固件故障注入'}
function python(args,input,signal,line){
 return new Promise((resolve,reject)=>{
  signal.throwIfAborted()
  const p=spawn(process.env.XG_PYTHON||'python',['-B','-u','-m',...args],{cwd:root,windowsHide:true,env:{...envForChild(),PYTHONUTF8:'1',OMP_NUM_THREADS:'1'}})
  let pending='',err='',failure
  const abort=()=>killChild(p)
  signal.addEventListener('abort',abort,{once:true})
  p.stdin.on('error',()=>{});p.stdin.end(JSON.stringify(input))
  p.stdout.setEncoding('utf8').on('data',b=>{
   const ls=(pending+b).split(/\r?\n/);pending=ls.pop()
   for(const v of ls){
    if(!v.trim())continue
    try{const e=JSON.parse(v);if(e.type==='error')failure=Error(clean(e.code+' '+e.message));else line(e)}
    catch{failure=Error('工具返回了无法解析的报告');abort()}
   }
  })
  p.stderr.setEncoding('utf8').on('data',b=>{err=(err+b).slice(-1400)})
  p.on('error',()=>reject(Error('找不到 Python 3，请检查本机运行环境')))
  p.on('close',code=>{
   signal.removeEventListener('abort',abort)
   if(signal.aborted)reject(signal.reason)
   else if(failure)reject(failure)
   else if(code!==0)reject(Error('工具退出 '+code+' '+clean(err.trim().split('\n').at(-1))))
   else resolve()
  })
 })
}
function sourceHash(name){
 const folders=name==='cad'?['cad']:name==='build'?['firmware']:['firmware','sim']
 return digest(folders.flatMap(dir=>fs.readdirSync(join(root,dir)).sort().filter(f=>/\.(py|js|c|h|ld|json)$/.test(f)).map(f=>[f,hash(fs.readFileSync(join(root,dir,f)))])))
}
export function check(store,p,report){
 if(!report?.path)return false
 if(report.ok&&report.name==='training'){
  try{
   if(!qualifiedTraining(report.training)||report.training.trainingElf!==hash(fs.readFileSync(store.folder(p,report.path,'build','race.elf'))))return false
  }catch{return false}
 }
 if(report.ok&&report.name!=='training'&&report.name!=='cad'&&report.name!=='build'&&report.elf!==version(p).steps.build?.elf)return false
 try{
  return digest(catalog(store.folder(p,report.path)))===report.checksum&&sourceHash(report.name)===report.source
 }catch{return false}
}
export function inspectStored(store,p){
 if(Object.values(version(p).steps).some(step=>step.ok&&!check(store,p,step)))p.status='stale'
 return p
}
export async function pipeline(store,p,opts,emit,signal){
 const {mode='auto',track='s'}=opts
 const bulk=mode==='auto'||mode==='vehicle'
 const v=version(p),s=v.spec
 if(!['straight','s','circle'].includes(track)||!Object.hasOwn(titles,mode)&&!bulk)throw Error('未知试验')
 const tasks=bulk?sequence(s,mode==='vehicle'):mode==='cad'?['cad']:Array.from(new Set(['build',...(mode.startsWith('mcu')?['wave']:[]),mode]))
 if(opts.rebuild)for(const key of Object.keys(v.steps)){
  if(!check(store,p,v.steps[key]))delete v.steps[key]
 }
 const prior=Object.fromEntries(Object.entries(v.steps))
 for(const name of tasks){
  if(!prior[name]?.ok)continue
  if(!check(store,p,prior[name])&&!opts.rebuild){
   p.status='stale';store.save(p,'stale')
   throw Error(titles[name]+'的输入或文件校验不符。请检查后点「重新验证」，旧版本保留。')
  }
 }
 p.status='running';p.request={mode,track};store.save(p,'started')
 let failed=false
 for(const name of tasks){
  signal.throwIfAborted()
  opts.validate?.()
  if(name!=='cad'&&name!=='build'&&!v.steps.build?.ok)continue
  if(name.startsWith('mcu')&&!v.steps.wave?.ok)continue
  if(prior[name]?.ok&&!opts.rebuild&&(bulk||name==='build'&&mode!=='build')&&(!['single','mcu'].includes(name)||prior[name].track===track)){
   emit({type:'stage',name,title:titles[name]+' · 已核验断点'});continue
  }
  const rel='runs/'+randomUUID(),dir=store.folder(p,rel)
  fs.mkdirSync(join(dir,'..'),{recursive:true})
  const source=sourceHash(name),start=Date.now()
  emit({type:'stage',name,title:titles[name]})
  const timeout=AbortSignal.any([signal,AbortSignal.timeout(name.startsWith('mcu')?1800000:240000)])
  let details={},ok=false
  try{
   if(name==='cad'){
    const data=await exportCad(cadParams(s),dir,{signal:timeout,carrier:v.integration?.datum})
    if(!data.ok)throw Error(data.code||'CAD 校验未通过')
    ok=true;details={count:data.files.length,checks:data.checks?.length,readback:data.checks.find(t=>t.id==='step'),carrier:!!v.integration?.datum}
   }else if(name==='build'){
    let meta
    await python(['firmware.build','--out',dir,'--speed',String(s.speedMmS/1000),'--gain',String(s.controlGain)],{},timeout,e=>{meta=e})
    if(v.integration?.mapping.ok&&v.integration.mapping.channels.some((c,n)=>c.gpio!==meta?.pins?.sensors?.[n]))throw Error('参考引脚与目标固件不符')
    if(!meta?.sha256?.['follower.elf']||!meta?.sha256?.['follower.bin'])throw Error('目标板文件不完整')
    ok=true;details={bin:meta.sha256['follower.bin'],elf:meta.sha256['follower.elf'],compiler:meta.compiler,pins:meta.pins}
   }else if(name==='training'){
    let result
    const {wheelMm,trackMm,probeMm,speedMmS,controlGain}=s
    await python(['sim.training'],{config:{wheelMm,trackMm,probeMm,speedMmS,controlGain},cadMetrics:model(s).metrics,outDir:dir,suite:'full'},AbortSignal.any([signal,AbortSignal.timeout(1800000)]),e=>{
      if(e.type==='result')result=e
      if(e.type==='stage'||e.type==='progress')emit(e)
    })
    if(!result||result.total!==180)throw Error('竞赛训练未完成全部工况')
    if(hash(fs.readFileSync(join(dir,'build','race.elf')))!==result.trainingElf)throw Error('训练固件校验不符')
    ok=qualifiedTraining(result)
    details={training:result,elf:result.trainingElf,...(!ok?{fault:s.speedMmS===250?'训练未满足判定要求':'非标准速度，仅作探索'}:{})}
   }else if(name==='wave'){
    fs.mkdirSync(dir)
    let wave
    await python(['firmware.validate','--directory',store.folder(p,v.steps.build.path),'--evidence',join(dir,'waveforms.json')],{},timeout,e=>{wave=e})
    if(!wave?.ok||!wave.checks?.length||wave.elf!==v.steps.build.elf||!wave.checks.every(c=>c.ok))throw Error('固件波形与构建结果不符')
    ok=true;details={elf:wave.elf,checks:wave.checks.length,engine:wave.engine}
   }else{
    fs.mkdirSync(dir)
    const {budget,noPrinter,...config}=s
    const req={config,cadMetrics:model(s).metrics,buildDir:store.folder(p,v.steps.build.path),track,
      mode:name.startsWith('mcu')?'mcu':'native',live:['single','mcu'].includes(name),
      suite:({mcu:'single',mcuFull:'full',mcuFaults:'faults'})[name]||name}
    let report,course,frames=[],batch=[]
    await python(['sim'],req,timeout,e=>{
     if(e.type==='track'){
      const parts=req.cadMetrics.masses.filter(r=>['plate','left-wheel','right-wheel'].includes(r.id))
      course={...e,courseMode:req.mode,parts,sensors:req.cadMetrics.samples}
      emit(course)
     }
     if(e.type==='frame'){
      frames.push(e.frame);batch.push(e.frame)
      if(batch.length>=10){emit({type:'frames',frames:batch});batch=[]}
     }
     if(e.type==='progress')emit({type:'progress',done:e.done,total:e.total,row:e.row})
     if(e.type==='result')report=e
    })
    if(batch.length)emit({type:'frames',frames:batch})
    if(!report||!Array.isArray(report.rows)||!report.rows.length||report.mode!==req.mode||report.suite!==req.suite||req.live&&!frames.length)throw Error('验证记录不完整')
    if(req.suite==='full'&&report.rows.length!==54)throw Error('验收场次数量不符')
    write(join(dir,'report.json'),report)
    if(req.live)write(join(dir,'trace.json'),{course,frames})
    if(report.buildHashes?.['follower.elf']!==v.steps.build.elf)throw Error('仿真未使用当前版本固件')
    ok=report.ok===true
    const {baseline,stress,groups,recommendedGain,improved,checks}=report
    details={baseline,stress,groups,recommendedGain,improved,checks,elf:v.steps.build.elf,row:report.rows[0],maxP95:Math.max(...report.rows.map(r=>r.p95Mm||0)),fault:report.rows.find(r=>!r.ok)?.code}
    if(req.suite==='full'){
     const worst=nominal=>Math.max(...report.rows.filter(r=>(r.case.group==='baseline')===nominal).map(r=>r.p95Mm))
     details.nominalP95=worst(true)
     details.disturbedP95=worst(false)
     details.rules=report.rulesHash
    }
    if(name==='tune'){
     details.trials=report.rows.map(({controlGain,passed,total,p95Mm,turnVariation,elapsedMs})=>({controlGain,passed,total,p95Mm,turnVariation,elapsedMs}))
     delete details.row
     v.tries=details.trials.length-1
    }
   }
   timeout.throwIfAborted()
   if(source!==sourceHash(name))throw Error('验证中工具版本变化，请重新验证')
   v.steps[name]={name,ok,track,path:rel,source,checksum:digest(catalog(dir)),rev:p.head,ms:Date.now()-start,...details}
  }catch(error){
   signal.throwIfAborted()
   v.steps[name]={name,ok:false,rev:p.head,error:clean(error.message),ms:Date.now()-start}
  }
  opts.validate?.()
  if(!v.steps[name].ok)failed=true
  store.save(p,name)
  emit({type:'check',report:v.steps[name]})
 }
 p.status=failed||Object.values(v.steps).some(r=>!r.ok)?'review':'tested'
 if(!failed)p.request=null
 inspectStored(store,p)
 store.save(p,'completed')
 return !failed
}
