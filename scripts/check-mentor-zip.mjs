import fs from 'node:fs'
import path from 'node:path'
import assert from 'node:assert/strict'
import {spawnSync,execFileSync} from 'node:child_process'
import {createHash} from 'node:crypto'
import {safeCleanup,atomicWrite} from '../core/runtime/project-store.js'

if(process.platform!=='win32')throw Error('Run the portable check on Windows')
const dir=fs.readFileSync('dist/active.txt','utf8').trim()
assert.match(dir,/^CircuiLab-win32-x64-v[\d.]+(?:-[a-z\d.]+)*(?:-\d+)?$/i)
const dist=path.resolve('dist'),packed=path.join(dist,dir)
const archive=path.join(dist,dir+'-mentor.zip')
const recheck=process.argv.includes('--recheck')
const tar=path.join(process.env.SystemRoot,'System32','tar.exe')
const digest=file=>createHash('sha256').update(fs.readFileSync(file)).digest('hex')
const stage=path.resolve('tmp')
fs.mkdirSync(stage,{recursive:true})
const temp=fs.mkdtempSync(path.join(stage,'portable-check-'))
const demo=path.join('examples','circuilab-kicad-demo')
const binaries=new Set(['.dll','.exe','.pak','.bin','.dat','.node'])
function manifest(folder){
  const result=new Map()
  for(const e of fs.readdirSync(folder,{recursive:true,withFileTypes:true})){
    const full=path.join(e.parentPath,e.name),rel=path.relative(folder,full).replaceAll('\\','/')
    assert.ok(!e.isSymbolicLink()&&(e.isFile()||e.isDirectory()),'Link in package '+rel)
    if(e.isDirectory())continue
    assert.doesNotMatch(rel,/(?:^|\/)(?:\.env(?:\..*)?|providers\.json|mcp-servers\.json|\.git|\.npmrc|trace\.json|\.local|private|userData|tmp|outputs?|\.cache|\.ssh)(?:\/|$)|\.(?:pem|key|p12|eprj3|epro2|epcb2|pcbdoc|kicad_sch|log)$/i)
    if(/\.(?:kicad_pcb|kicad_pro)$/i.test(rel))assert.match(rel,/^examples\/circuilab-kicad-demo\/circuilab-demo-(ok|narrow)\.kicad_(pcb|pro)$/)
    if(!binaries.has(path.extname(rel))&&fs.statSync(full).size<12e6){
      const body=fs.readFileSync(full,'utf8')
      const sensitive=/(?:sk-[a-z0-9_-]{26,}|gh[pousr]_[a-zA-Z\d]{32,}|-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----|[A-Z]:[\\/]+Users[\\/]+[^\\/]+[\\/]|[A-Z]:[\\/]+Antigravity[\\/])/i
      assert.ok(!sensitive.test(body),'Review '+rel)
    }
    result.set(rel,digest(full))
  }
  return result
}
try{
  const expected=manifest(packed)
  if(!recheck)execFileSync(tar,['-a','-cf',archive,'-C',dist,dir],{windowsHide:true})
  const hash=digest(archive)
  if(recheck)assert.equal(hash,fs.readFileSync(archive+'.sha256','utf8').split(/\s/)[0],'ZIP digest changed')
  execFileSync(tar,['-xf',archive,'-C',temp],{windowsHide:true})
  const folder=path.join(temp,dir)
  assert.equal(digest(path.join(folder,'START-HERE.txt')),digest('docs/MENTOR_TRIAL.txt'))
  assert.deepEqual(manifest(folder),expected)
  assert.equal(digest(archive),hash)
  const profile=path.join(temp,'profile')
  fs.mkdirSync(profile)
  const env={SystemRoot:process.env.SystemRoot,WINDIR:process.env.SystemRoot,PATH:path.join(process.env.SystemRoot,'System32'),
    APPDATA:profile,LOCALAPPDATA:profile,USERPROFILE:profile,TEMP:profile,TMP:profile,CIRCUILAB_SMOKE:'1',CIRCUILAB_SMOKE_DIR:profile}
  let previous
  for(const phase of ['first','restart']){
    const child=spawnSync(path.join(folder,'CircuiLab.exe'),['--circuilab-smoke','--disable-crash-reporter','--disable-background-networking','--disable-gpu'],
      // Allow the renderer's 120 s readiness check to surface its own error on a cold Windows runner.
      {cwd:folder,env:{...env,CIRCUILAB_MENTOR_SMOKE:phase},encoding:'utf8',timeout:180000,windowsHide:true})
    if(child.error)throw child.error
    const line=(child.stdout+child.stderr).match(/CIRCUILAB_SMOKE_JSON:(\{.*\})/)
    assert.ok(line,child.stderr.slice(-900)||'No smoke result')
    const result=JSON.parse(line[1])
    console.log(phase,result)
    assert.equal(child.status,0)
    assert.ok(result.packed&&result.ok&&result.blocked===0)
    assert.equal(result.status,'pending')
    assert.equal(result.after,.15)
    if(phase==='first'){
      assert.deepEqual(result.boards,[{width:.2,fail:0},{width:.1,fail:1}])
      previous=result.hash
    }else{
      assert.equal(result.revisions,1)
      assert.equal(result.hash,previous)
    }
    for(const name of fs.readdirSync(demo))assert.equal(digest(path.join(folder,demo,name)),digest(path.join(demo,name)))
  }
  if(!recheck)atomicWrite(archive+'.sha256',hash+'  '+path.basename(archive)+'\n')
  console.log(JSON.stringify({zip:path.basename(archive),bytes:fs.statSync(archive).size,files:expected.size,sha256:hash}))
}finally{safeCleanup(temp)}
