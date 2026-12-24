import {propose,clean} from '../core/models.js'
import {defaults,interpret,validate} from '../core/plan.js'
import {write} from '../core/store.js'
import {resolve} from 'node:path'
import {existsSync,mkdirSync,readFileSync} from 'node:fs'
const cases=[
 ['从零做一辆光电循迹小车。','create'],
 ['请规划一辆差速巡线小车，预算 300 元','create','budget',300],
 ['我要循迹小车，轮径 62 毫米','create','wheelMm',62],
 ['若降到150元会怎样？','ask'],['为什么用差速？','ask'],['可以帮我自动下单吗？','ask'],
 ['将探头前移 10 mm','edit','probeMm',60],['轮距改成 130 mm','edit','trackMm',130],['设置预算 200 元','edit','budget',200],
 ['继续','resume'],['继续验证','resume'],['恢复任务','resume'],
 ['帮我做一台在浅色地面寻找深色胶带的循线车。家里没有打印机','create','noPrinter',true],
 ['探头往后移 4 毫米，保持轮距','edit','probeMm',46],
 ['如果改用别的电机，哪些尺寸要复查？先别修改。','ask']]
const dir=resolve('.local/model-eval')
mkdirSync(dir,{recursive:true})
for(const model of (process.argv.slice(2).length?process.argv.slice(2):['codex','agy'])){
 if(!['codex','agy','api'].includes(model))throw Error('unsupported')
 const file=resolve(dir,model+'.json')
 const rows=existsSync(file)?JSON.parse(readFileSync(file)):[]
 let fails=0
 for(const [i,[text,intent,k,v]] of cases.entries()){
  if(rows[i]?.pass)continue
  const spec=intent==='create'?null:{...defaults,budget:250}
  try{
   const result=await propose(model,text,spec,{cwd:resolve(dir,'prompt')})
   const app=interpret(text,spec,result)
   validate(app.changes,spec??defaults)
   const raw=result.intent===intent&&(!k||result.changes[k]===v)
   const pass=app.intent===intent&&(!k||app.changes[k]===v)&&!/(实车|仿真|编译)(验证)?已(经)?通过/.test(result.reply)
   rows[i]={i,text,intent,result,app,raw,pass}
   fails=0
  }catch(e){rows[i]={i,text,intent,error:clean(e.message),pass:false};fails++}
  write(file,rows)
  console.log(model,i,rows[i].pass,rows[i].raw,rows[i].error||'')
  if(fails>=2)break
 }
 const data=rows.filter(Boolean)
 console.log({model,count:data.length,raw:data.filter(t=>t.raw).length,fixed:rows.slice(0,12).filter(t=>t?.pass).length,novel:rows.slice(12).filter(t=>t?.pass).length})
 if(rows.slice(0,12).filter(t=>t?.pass).length<12||rows.slice(12).filter(t=>t?.pass).length<2)process.exitCode=1
}
