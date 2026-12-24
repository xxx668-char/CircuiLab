// Offline Windows build. Only enumerated project code and runtime dependencies enter the app.
import {createHash} from 'node:crypto'
import {readFileSync,writeFileSync,existsSync,readdirSync,mkdirSync,mkdtempSync,renameSync,copyFileSync,lstatSync} from 'node:fs'
import {join,resolve,dirname,relative} from 'node:path'
import {unzipSync} from 'fflate'
import {strict as assert} from 'node:assert'

const root=resolve(import.meta.dirname,'..')
const name='XunGuang-win32-x64'
const version='45.7.0'
const zipName='electron-v'+version+'-win32-x64.zip'
// Pin the reviewed local runtime. An unrecognized binary must not be executed.
const expected='911cf1d9f6f0af55971f53a3e316b5c22706eaba6c54095f976446932c3cfd82'
const hash=b=>createHash('sha256').update(b).digest('hex')
function dir(base,sub){
 const target=join(base,sub)
 if(!existsSync(target))mkdirSync(target)
 const stat=lstatSync(target)
 assert(stat.isDirectory()&&!stat.isSymbolicLink(),'Unexpected packaging directory')
 return target
}
const builds=dir(dir(root,'.local'),'desktop')
const stage=mkdtempSync(join(builds,'stage-'))
const out=join(dir(root,'dist'),name)
const marker='xg-runtime.json'
const stamp=join(out,marker)
if(existsSync(out)){
 assert(!lstatSync(out).isSymbolicLink()&&existsSync(stamp),'Unrecognized output directory, refusing to overwrite')
 const info=JSON.parse(readFileSync(stamp))
 assert(info.runtime===expected&&hash(readFileSync(join(out,'XunGuang.exe')))===info.exe,'Runtime changed. Keep this build and choose an empty destination.')
 assert(!lstatSync(join(out,'resources')).isSymbolicLink())
}else{
 const cache=join(process.env.LOCALAPPDATA,'electron','Cache')
 const archives=process.env.XG_ELECTRON_ZIP?[process.env.XG_ELECTRON_ZIP]:existsSync(cache)?readdirSync(cache).map(sub=>join(cache,sub,zipName)):[]
 const raw=archives.filter(existsSync).map(f=>readFileSync(f)).find(buf=>hash(buf)===expected)
 assert(raw,'No matching Electron runtime. Point XG_ELECTRON_ZIP to '+zipName)
 const files=unzipSync(raw,{filter:entry=>entry.name!=='resources/default_app.asar'})
 for(const [key,bytes] of Object.entries(files)){
  if(key.endsWith('/'))continue
  assert(/^[\w.\/-]+$/.test(key)&&!key.includes('..')&&!key.startsWith('/'))
  const target=join(stage,key==='electron.exe'?'XunGuang.exe':key)
  mkdirSync(dirname(target),{recursive:true})
  writeFileSync(target,bytes,{flag:'wx'})
 }
 assert.equal(readFileSync(join(stage,'version'),'utf8').trim(),version)
 writeFileSync(join(stage,marker),JSON.stringify({version,runtime:expected,exe:hash(files['electron.exe'])}))
}
const appDir=join(stage,'resources','app')
mkdirSync(appDir,{recursive:true})
const entries=['server.js','desktop.cjs','scripts/reproduce.py','docs/reproduce.md',
 'scripts/prepare-fw.py','docs/firmware.md',
 'node_modules/three/LICENSE','node_modules/three/build/three.module.min.js',
 'node_modules/three/build/three.core.min.js','node_modules/three/examples/jsm/controls/OrbitControls.js',
 'node_modules/three/examples/jsm/geometries/RoundedBoxGeometry.js',
 'node_modules/fflate/package.json','node_modules/fflate/LICENSE','node_modules/fflate/esm/index.mjs','node_modules/fflate/lib/node.cjs','node_modules/fflate/lib/node-worker.cjs']
for(const [folder,pattern] of [
 ['core',/^[\w-]+\.js$/],['web',/^[\w-]+\.(js|css|html|svg|png|woff2)$/],
 ['cad',/^(?:[\w-]+\.(js|py)|package\.json|requirements\.txt|README\.md)$/],
 ['sim',/^(?:[\w-]+\.py|criteria\.json|training\.json|README\.md)$/],
 ['firmware',/^(?:[\w-]+\.(py|c|cs|h|ld|repl)|requirements\.txt|README\.md)$/]
]){
 for(const f of readdirSync(join(root,folder)).filter(f=>pattern.test(f)))entries.push(folder+'/'+f)
}
const checks={}
for(const key of entries){
 assert(!/(provider[s]?\.json|mcp-servers\.json|\.env|^tmp\/|^data\/|^\.local\/)/i.test(key))
 const from=join(root,key),target=join(appDir,key)
 assert(lstatSync(from).isFile(),'Unexpected package entry')
 const source=readFileSync(from)
 if(!key.startsWith('node_modules/')&&!/\.(png|woff2)$/.test(key)){
  assert(!/(?:\bsk-[A-Za-z0-9_-]{16,}|Bearer [\w.-]{18,}|[A-Z]:[\\/](?:Users|Antigravity)[\\/])/i.test(source.toString('utf8')),'Unexpected local secret or path in '+key)
 }
 mkdirSync(dirname(target),{recursive:true})
 copyFileSync(from,target)
 checks[key]=hash(source)
 assert.equal(checks[key],hash(readFileSync(target)))
}
const {main,version:appVersion,type}=JSON.parse(readFileSync(join(root,'package.json')))
writeFileSync(join(appDir,'package.json'),JSON.stringify({name:'xunguang',productName:'循光工坊',main,type,version:appVersion,private:true}))
writeFileSync(join(appDir,'contents.json'),JSON.stringify(checks,null,2))
if(existsSync(out)){
 // Replace code only. Preserve the previous app and all project or profile data.
 const current=join(out,'resources','app'), prior=join(stage,'previous')
 assert(!lstatSync(current).isSymbolicLink())
 renameSync(current,prior)
 try{renameSync(appDir,current)}catch(err){renameSync(prior,current);throw err}
}else renameSync(stage,out)
console.log(JSON.stringify({exe:relative(root,join(out,'XunGuang.exe')),version:appVersion,electron:version,files:entries.length,guide:entries.includes('core/guide.js'),sha256:hash(JSON.stringify(checks))}))
