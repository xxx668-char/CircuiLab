import {vehicleReport} from './vehicle.js'
import {zipSync} from 'fflate'
import fs from 'node:fs'
import {join} from 'node:path'
import {root,check} from './pipeline.js'
import {catalog,version,hash} from './store.js'
import {model,bill} from './plan.js'
async function pdf(html){
 const {chromium}=await import('playwright-core')
 const browser=await chromium.launch({headless:true,channel:'chrome'})
 try{
  const page=await browser.newPage()
  await page.route(/^https?:/,route=>route.abort())
  await page.setContent(html)
  return await page.pdf({format:'A4',preferCSSPageSize:true,printBackground:true})
 }finally{await browser.close()}
}
export async function deliver(store,p,printPDF=pdf,signal,boardFiles={}){
 const v=version(p)
 const {printable}=await import('./guide.js')
 const entries={}
 function add(file,data){
  if(/(?:^|\/)\.|[\\:]|[^\w./-]|(?:providers|mcp-servers)\.json/i.test(file))throw Error('无法打包该文件')
  const raw=data instanceof Uint8Array?data:Buffer.from(typeof data==='string'?data:JSON.stringify(data,null,2))
  if(!/\.(pdf|bin|elf|dll)$/i.test(file)&&/(?:\bsk-[\w-]{12,}|[a-z]:[\\/](?:Users|Antigravity)|Bearer [\w.-]{10,})/i.test(Buffer.from(raw).toString()))throw Error('交付包包含本地信息 '+file)
  entries[file]=raw
 }
 for(const [key,step] of Object.entries(v.steps)){
  if(!step.path)continue
  if(!check(store,p,step))throw Error('记录与文件或工具版本不符，请先重新验证 '+key)
  const dir=store.folder(p,step.path)
  for(const row of catalog(dir))add(key+'/'+row.file,fs.readFileSync(join(dir,row.file)))
 }
 for(const dir of ['firmware','sim']){
  for(const name of fs.readdirSync(join(root,dir)))if(/\.(?:md|py|c|cs|h|ld|json|repl|txt)$/i.test(name))
   add(dir+'/'+name,fs.readFileSync(join(root,dir,name)))
 }
 for(const name of ['scripts/reproduce.py','docs/reproduce.md','scripts/prepare-fw.py','docs/firmware.md'])add(name,fs.readFileSync(join(root,name)))
 const snapshot={version:p.head,spec:v.spec,cadMetrics:model(v.spec).metrics,bom:bill(v.spec),releaseForHardware:false,
  steps:Object.fromEntries(Object.entries(v.steps).map(([k,{path,...data}])=>[k,data]))}
 add('project.json',snapshot)
 add('vehicle.json',vehicleReport(p))
 if(p.plan)add('mission.json',p.plan)
 if(v.integration?.native){
   const proof=v.integration.native
   for(const [file,sha] of [['pcb/PCB1.epcb2',proof.pcbHash],['sch/Schematic1/P1.esch2',proof.schHash]]){
     const data=boardFiles[file]
     if(!data||hash(data)!==sha)throw Error('转接板快照校验失败')
     add('carrier/'+file,data)
   }
 }
 if(fs.existsSync(join(root,'core','telemetry.js'))){
   const {rulesSummary}=await import('./telemetry.js')
   add('rules-review.json',rulesSummary(store,p))
 }
 const page=printable({...p,name:'光电循迹小车',messages:[]})
 add('guide.html',page)
 signal?.throwIfAborted()
 const data=await printPDF(page)
 if(Buffer.from(data).subarray(0,5).toString()!=='%PDF-')throw Error('PDF 渲染失败')
 add('guide.pdf',data)
 const files=Object.keys(entries).sort().map(file=>({file,bytes:entries[file].length,sha256:hash(entries[file])}))
 add('manifest.json',{version:p.head,files})
 return Buffer.from(zipSync(entries,{level:4}))
}
