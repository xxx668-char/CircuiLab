import {execFile} from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import {setTimeout as delay} from 'node:timers/promises'
import {tmpdir} from 'node:os'
import {clean} from './models.js'
import {hash, version} from './store.js'
import {model} from './plan.js'

const PDF_LIMIT=6*1024*1024
const MAX_CLAUSES=500
const MAX_PAGES=160

export function pdfTool(){
  const candidates=process.platform==='win32'
    ? [path.join(process.env.ProgramFiles||'C:/Program Files','poppler','Library','bin','pdftotext.exe'),
       path.join(process.env.ProgramFiles||'C:/Program Files','Git','mingw64','bin','pdftotext.exe')]
    : ['/usr/bin/pdftotext','/usr/local/bin/pdftotext']
  return candidates.find(x=>path.isAbsolute(x)&&fs.statSync(x,{throwIfNoEntry:false})?.isFile())
}
async function removeScratch(fn,file){
  for(let i=0;;i++){
    try{return await fn(file)}
    catch(e){
      if(e.code==='ENOENT')return
      if(i>=5||!['EPERM','EBUSY','EACCES'].includes(e.code))throw Error('临时文件仍被占用，请检查本地资料缓存')
      await delay(40*(i+1))
    }
  }
}
export async function extractPdf(raw,dir=tmpdir()){
  const tool=pdfTool()
  if(!tool)throw Error('未检测到本地 PDF 文本工具。请导入按页分隔的 TXT 或 Markdown。')
  if(raw.length>PDF_LIMIT||!raw.subarray(0,5).equals(Buffer.from('%PDF-')))throw Error('需要不超过 6 MB 的 PDF 文件')
  // Windows Git's Xpdf only supports named input. Use a per-request
  // directory in the engine store and never expose a user's filename.
  const cwd=await fs.promises.mkdtemp(path.join(dir,'rule-source-'))
  const file=path.join(cwd,'source.pdf')
  try{
    await fs.promises.writeFile(file,raw,{flag:'wx',mode:0o600})
    return await new Promise((resolve,reject)=>{
      const {SystemRoot,WINDIR}=process.env
      const child=execFile(tool,['-enc','UTF-8','-layout','source.pdf','-'],{
        cwd,windowsHide:true,shell:false,timeout:12000,maxBuffer:2*1024*1024,
        env:{SystemRoot,WINDIR,TEMP:cwd,TMP:cwd}
      },(error,out)=>{
        if(error)reject(Error('PDF 文字提取失败，可能已加密、过大或缺少文字层'))
        else resolve(out)
      })
      child.stdin.on('error',()=>{})
      child.stdin.end()
    })
  }finally{
    await removeScratch(fs.promises.unlink,file)
    await removeScratch(fs.promises.rmdir,cwd)
  }
}

const bounds=[
  ['车宽|车身宽度|整车宽度|车模宽度','width','车宽'],
  ['车长|车身长度|整车长度|车模长度','length','车长'],
  ['车高|车身高度|整车高度|车模高度','height','车高'],
  ['轮距','track','轮距'],['轮径|车轮直径','wheel','轮径'],
  ['探头前伸(?:量)?','probe','探头前伸']
]
export function ruleInputs(p){
  const v=version(p), s=v.spec, g=model(s).metrics
  const [length,width,height]=g.overall
  return {length,width,height,track:s.trackMm,wheel:s.wheelMm,probe:s.probeMm,
    target:v.integration?v.integration.target||null:'STM32F407VG',line:'黑色',reference:!v.integration}
}
const fixed=(n)=>Math.round(n*1e4)/1e4
function evaluate(line,inputs){
  const scope=/不得|必须|禁止|限定|仅限|不能|不得|要求|最多|至少|应当|不得|不超过|不大于|不小于|≤|≥|限定/.test(line)?'限制':
    /计分|得分|时间|扣分|加分|名次/.test(line)?'计分':'待分类'
  const pending={scope,status:'待核实',detail:'需按届次、组别和原文复核'}
  if(/现场|实测|称重|裁判|审核|提交/.test(line))return {...pending,scope:'现场核验'}
  if(/除外|例外|附表|见表|详见|如图|；|或者|或|建议|参考|若|如果|允许|[，,]|且|[、|]/.test(line))return pending
  const expr=line.replace(/^\s*(?:第[\d一二三四五六七八九十]+条|[#*>\-\d.()（） 、]+)\s*/,'').replace(/\s+/g,'').replace(/[。；.]+$/,'')
  for(const [exprField,key,label] of bounds){
    const m=expr.match(new RegExp('^(?:整车)?(?:'+exprField+')(?:必须|应)?(不超过|不得超过|不大于|不小于|不得小于|最多|至少|≤|≥|<=|>=|<|>)(\\d{1,5}(?:\\.\\d{1,4})?)(mm|毫米|cm|厘米|m|米)$','i'))
    if(!m)continue
    const limit=fixed(Number(m[2])*({mm:1,毫米:1,厘米:10,cm:10,m:1000,米:1000})[m[3].toLowerCase()])
    const actual=fixed(inputs[key]), lower=['不小于','不得小于','至少','≥','>=','>'].includes(m[1])
    if(limit<=0||!Number.isFinite(actual))return pending
    const strict=['>','<'].includes(m[1])
    const ok=lower?(strict?actual>limit:actual>=limit):(strict?actual<limit:actual<=limit)
    return {scope:'限制',key,limit,actual,lower,strict,status:ok?'模型范围内':'模型冲突',
      detail:label+' '+actual+' mm，规则 '+(lower?(strict?'>':'≥'):(strict?'<':'≤'))+' '+limit+' mm。按设计尺寸预审，实物待测。'}
  }
  const lineColor=expr.match(/^(?:赛道|赛道引导线|循迹线|引导线)(?:必须为|采用|为|颜色为)(黑|白)色?(?:引导线|线)?$/)
  if(lineColor)return {scope:'限制',key:'line',required:lineColor[1]+'色',status:lineColor[1]+'色'===inputs.line?'模型范围内':'模型冲突',detail:'当前基础训练按'+inputs.line+'线试跑，换色需重新标定与复测。'}
  const cpu=expr.match(/^(?:主控|控制器|芯片)(?:必须为|必须使用|仅限|必须采用|只能使用|限定为)(STM32[0-9A-Z]+|AURIX[0-9A-Z]*)$/i)
  if(cpu&&inputs.target){
    const need=cpu[1].toUpperCase()
    return {scope:'限制',key:'target',required:need,status:inputs.target.toUpperCase().startsWith(need)?'型号前缀匹配':'模型冲突',
      detail:'固件目标 '+inputs.target+'，要求 '+need+'，板卡、封装与授权另核。'}
  }
  return pending
}

function conflicts(rows){
  for(const key of ['line','target']){
    const rowsForKey=rows.filter(c=>c.key===key&&c.required)
    for(const a of rowsForKey)for(const b of rowsForKey){
      if(!a.required.startsWith(b.required)&&!b.required.startsWith(a.required))a.disputed=b.disputed=true
    }
  }
  const groups=new Map()
  for(const item of rows){
    if(!item.key||!Number.isFinite(item.limit))continue
    if(!groups.has(item.key))groups.set(item.key,[])
    groups.get(item.key).push(item)
  }
  for(const group of groups.values()){
    for(const a of group)for(const b of group){
      if(a.lower&&!b.lower&&(a.limit>b.limit||a.limit===b.limit&&(a.strict||b.strict))){
        a.disputed=b.disputed=true
      }
    }
  }
}

// Re-apply only our supported predicates after a vehicle revision. Human
// decisions on the old assembly never count as reviews of the new one.
export function reassessRules(prior,p){
  const inputs=ruleInputs(p)
  const clauses=prior.clauses.map(({page,line,text,scope,detail,status})=>({
    page,line,text,...(scope==='截断'?{scope,detail,status}:evaluate(text,inputs))
  }))
  conflicts(clauses)
  return {...prior,inputs,clauses,flags:[...prior.flags,'沿用上版条款预审，需重新确认适用范围']}
}

// Treat imported documents as inert evidence. Fragment extraction is never a
// compliance decision, nor can a manual note overwrite a detected conflict.
export function reviewRules(text,inputs,{pdf=false,sha256=hash(text),edition='',group=''}={}){
  if(!text||text.length>2*1024*1024)throw Error('规则文本为空或超过提取长度限制')
  const pages=text.replace(/\r\n?/g,'\n').split('\f')
  if(pdf&&pages.at(-1).trim()===''&&pages.length>1)pages.pop()
  const clauses=[],blank=[],tables=[],flags=[]
  let completeLines=0
  for(const [i,page] of pages.slice(0,MAX_PAGES).entries()){
    if(!page.trim()){blank.push(i+1);continue}
    if(/(?:[^\s] {4,}\S|\t|\|)/.test(page))tables.push(i+1)
    for(const [j,line] of page.split('\n').entries()){
      if(!line.trim())continue
      completeLines++
      if(clauses.length>=MAX_CLAUSES)continue
      const full=clean(line.trim()).replace(/[\u0000-\u001f\u007f]/g,' ')
      const txt=full.slice(0,420)
      const rule=full.length>420?{scope:'截断',status:'待核实',detail:'文字过长，请查看原文'}:evaluate(txt,inputs)
      clauses.push({page:i+1,line:j+1,text:txt,...rule})
    }
  }
  if(blank.length)flags.push('疑似扫描页或空页 '+blank.join('、'))
  if(tables.length)flags.push('可能含跨列或表格，核对页 '+tables.join('、'))
  if(pages.length>MAX_PAGES)flags.push('仅处理前 '+MAX_PAGES+' 页')
  if(completeLines>clauses.length)flags.push('仅提取前 '+MAX_CLAUSES+' 个非空行')
  if(clauses.some(x=>x.scope==='截断'))flags.push('存在截断条款')
  if(!edition||!group)flags.push('届次或组别待补')
  if(text.includes('\uFFFD'))flags.push('原文存在编码异常')
  conflicts(clauses)
  if(clauses.some(x=>x.disputed))flags.push('条款可能互相冲突，请核实适用版本')
  return {type:'rules',sha256,edition:clean(edition).slice(0,72),group:clean(group).slice(0,72),
    pages:pages.length,blank,tables,flags,clauses,inputs,compliance:'未认证'}
}
export function compareRules(prior,current){
  const a=new Set(prior.clauses.map(c=>c.text)),b=new Set(current.clauses.map(c=>c.text))
  const removed=[...a].filter(t=>!b.has(t)),inserted=[...b].filter(t=>!a.has(t))
  const changed=[...removed,...inserted].join('\n')
  const affected=[]
  if(/车宽|车长|车高|尺寸|轮径|轮距|结构/.test(changed))affected.push('复查 CAD、车体与装配')
  if(/主控|芯片|电池|电机|控制器|线路板/.test(changed))affected.push('复核电气、目标程序与波形')
  if(/赛道|光电|循迹|引导线/.test(changed))affected.push('重查光电标定与赛道')
  if(/得分|计分|扣分|加分/.test(changed))affected.push('按新条款重新计分')
  if(!affected.length&&changed)affected.push('人工确认变化范围')
  const merged=[...prior.clauses,...current.clauses].map(row=>({...row}))
  conflicts(merged)
  const incompatible=merged.some(r=>r.disputed)
  return {prior:prior.sha256,removed:removed.length,inserted:inserted.length,affected,incompatible}
}
export async function parseRuleFile(raw,p,params,dir){
  const pdf=params.format==='pdf'
  const text=pdf?await extractPdf(raw,dir):new TextDecoder('utf-8',{fatal:true}).decode(raw)
  return reviewRules(text,ruleInputs(p),{...params,pdf,sha256:hash(raw)})
}
