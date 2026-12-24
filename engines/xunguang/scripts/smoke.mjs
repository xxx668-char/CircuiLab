import fs from 'node:fs'
import {join,resolve,relative} from 'node:path'
import {spawn} from 'node:child_process'
import {randomUUID,createHash} from 'node:crypto'
import {strict as assert} from 'node:assert'
import {unzipSync} from 'fflate'
const root=resolve(import.meta.dirname,'..')
const dir=join(root,'dist','XunGuang-win32-x64')
const exe=join(dir,'XunGuang.exe')
const run=randomUUID()
const user=join(root,'.local','desktop','smoke-'+run)
const sha=x=>createHash('sha256').update(x).digest('hex')
assert(fs.existsSync(exe),'Run npm.cmd run desktop:pack first')
assert.equal(sha(fs.readFileSync(exe)),JSON.parse(fs.readFileSync(join(dir,'xg-runtime.json'))).exe)
const env=Object.fromEntries(Object.entries(process.env).filter(([k])=>!/(token|key|secret|password|^ELECTRON_|^NODE_OPTIONS)/i.test(k)))
async function phase(stage){
 const report=join(user,stage+'.json')
 const code=await new Promise((resolve,reject)=>{
  const child=spawn(exe,['--smoke='+stage,'--run='+run],{cwd:dir,env,windowsHide:true,stdio:'ignore'})
  const timer=setTimeout(()=>{child.kill();reject(Error('Desktop smoke timed out'))},stage==='full'?310000:100000)
  child.once('error',err=>{clearTimeout(timer);reject(err)})
  child.once('exit',code=>{clearTimeout(timer);resolve(code)})
 })
 assert(fs.existsSync(report),'Missing desktop report for '+stage+' (exit '+code+')')
 const data=JSON.parse(fs.readFileSync(report))
 console.log(data)
 assert.equal(code,0)
 assert(data.ok&&data.packaged&&data.hidden&&!data.errors.length)
 return data
}
const first=await phase('seed')
const second=await phase(process.argv.includes('--full')?'full':'restore')
assert.equal(first.project,second.project)
assert(second.restored&&second.zip)
const zip=fs.readFileSync(join(user,'verified.zip')),files=unzipSync(zip)
const manifest=JSON.parse(Buffer.from(files['manifest.json']))
assert.equal(manifest.files.length,Object.keys(files).length-1)
for(const f of manifest.files){
 assert.equal(files[f.file].length,f.bytes)
 assert.equal(sha(files[f.file]),f.sha256)
}
const pdf=Buffer.from(files['guide.pdf'])
assert(pdf.length>20000&&pdf.subarray(0,5).toString()==='%PDF-'&&pdf.subarray(-20).includes('%%EOF'))
assert.equal(JSON.parse(Buffer.from(files['project.json'])).spec.probeMm,60)
if(second.stage==='full')for(const n of ['build/follower.elf','cad/review.step','wave/waveforms.json','full/report.json','mcuFull/report.json'])assert(files[n]?.length,n)
const evidence={ok:true,folder:relative(root,user),zipSha256:sha(zip),pdfBytes:pdf.length,files:manifest.files.length,smoke:[first,second]}
fs.writeFileSync(join(user,'result.json'),JSON.stringify(evidence,null,2))
console.log(JSON.stringify(evidence))
