import {test} from 'node:test'
import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {spawnSync} from 'node:child_process'
import {fileURLToPath} from 'node:url'
import {join} from 'node:path'
import {existsSync, mkdirSync, writeFileSync, readFileSync, readdirSync} from 'node:fs'
import {zipSync} from 'fflate'
import {design} from '../cad/design.js'

const root=fileURLToPath(new URL('../',import.meta.url))
const temp=join(root,'.local','sim','reproduce-test')
const tools=process.env.XG_FW_ROOT||join(root,'.local','fw')
mkdirSync(temp,{recursive:true})
const hash=b=>createHash('sha256').update(b).digest('hex')
const encode=o=>Buffer.from(JSON.stringify(o))
const project={spec:{wheelMm:60,trackMm:120,probeMm:50,speedMmS:250,controlGain:.16},
  version:1,cadMetrics:design().metrics}
const initial={'project.json':encode(project),'guide.html':Buffer.from('<p>offline</p>')}
function stamp(entries){
  const files=Object.entries(entries).map(([file,bytes])=>({file,bytes:bytes.length,sha256:hash(bytes)}))
  return {...entries,'manifest.json':encode({version:1,files})}
}
function bundle(entries){
  const file=join(temp,'verify.zip')
  writeFileSync(file,zipSync(entries))
  return file
}
function run(args,input,expected=0) {
  const r=spawnSync(process.env.XG_PYTHON||'python',['-B',...args],{cwd:root,encoding:'utf8',input,
    env:{...process.env,TEMP:temp,TMP:temp,PYTHONUTF8:'1'},timeout:60000,windowsHide:true})
  assert.ifError(r.error)
  assert.equal(r.status,expected,((r.stderr||'')+(r.stdout||'')).slice(-450))
  return JSON.parse(r.stdout.trim().split(/\r?\n/).at(-1))
}
function verify(file,args=[],expected=0){
  return run(['-I','scripts/reproduce.py',file,...args],undefined,expected)
}

test('交付校验支持 ZIP 外部摘要、解压目录，保留未运行标识',()=>{
  const entries=stamp(initial)
  const file=bundle(entries)
  const result=verify(file,['--sha256',hash(readFileSync(file))])
  assert.equal(result.ok,true)
  assert.equal(result.checkedFiles,2)
  assert.equal(result.rebuilt,false)
  assert.equal(result.hardwareTested,false)
  assert.deepEqual(result.runs,[])
  const dir=join(temp,'offline')
  mkdirSync(dir,{recursive:true})
  for(const [name,data] of Object.entries(entries))writeFileSync(join(dir,name),data)
  assert.equal(verify(dir).integrity,true)
  assert.equal(verify(file,['--sha256','0'.repeat(64)],1).error,'ZIP_SHA256_MISMATCH')
  assert.equal(verify(file,['--rebuild'],1).error,'MISSING_BUILD')
  assert.equal(verify(file,['--strict'],1).error,'MISSING_ACCEPTANCE_SUITE')
})

test('交付校验拒绝同长度替换、漏文件、夹带、路径穿越及重名',()=>{
  const entries=stamp(initial)
  const changed=Buffer.from(entries['guide.html'])
  changed[1]^=1
  const missing={...entries}
  delete missing['guide.html']
  for(const [data,code] of [
    [{...entries,'guide.html':changed},'CHECKSUM_MISMATCH'],
    [missing,'MISSING_FILE'],
    [{...entries,'extra.bin':changed},'UNLISTED_FILE'],
    [{...entries,'../extra.bin':changed},'INVALID_PATH'],
    [{...entries,'Guide.html':changed},'DUPLICATE_FILE']
  ]){
    const result=verify(bundle(data),[],1)
    assert.equal(result.ok,false)
    assert.equal(result.error,code)
    assert.equal(result.rebuilt,false)
  }
})

test('独立重建 ELF 与 BIN，单次算法与指令级固件复跑结果逐帧匹配', {
  skip:(!existsSync(join(tools,'arm','unicorn'))||!existsSync(join(tools,'tool','ziglang','zig.exe')))
    && '需要隔离的 Zig 和 Unicorn 工具链'
},()=>{
  const dir=join(temp,'build')
  const info=run(['-m','firmware.build','--out',dir])
  const entries={...initial}
  for(const folder of ['firmware','sim']){
    for(const file of readdirSync(join(root,folder))){
      if(/\.(?:py|h|c|ld|cs|json)$/.test(file))entries[folder+'/'+file]=readFileSync(join(root,folder,file))
    }
  }
  for(const file of readdirSync(dir))entries['build/'+file]=readFileSync(join(dir,file))
  for(const mode of ['native','mcu']){
    const opts={mode,suite:'single',track:'s',buildDir:dir,cadMetrics:project.cadMetrics}
    const result=run(['-m','sim'],JSON.stringify(opts))
    assert.equal(result.ok,true)
    if(mode==='mcu'){
      const row=result.rows[0]
      assert.match(row.waveformHash,/^[a-f0-9]{64}$/)
      assert.equal(row.firstCycles[0].t0,0)
      assert.equal(row.firstCycles[0].t1,10000000)
      assert.ok(row.firstCycles[1].edges.every(a=>a.length>=10))
    }
    entries[mode==='native'?'single/report.json':'mcu/report.json']=encode(result)
  }
  const file=bundle(stamp(entries)),zipHash=hash(readFileSync(file))
  const result=verify(file,['--algorithm','--mcu'])
  assert.equal(result.ok,true)
  assert.equal(result.elf,info.sha256['follower.elf'])
  assert.equal(result.bin,info.sha256['follower.bin'])
  assert.equal(result.runs.length,2)
  assert.ok(result.runs.every(x=>x.passed && x.matched && x.identicalTrace))
  assert.equal(result.hardwareTested,false)
  assert.equal(hash(readFileSync(file)),zipHash)
  const changed={...entries,'firmware/control.c':Buffer.from('invalid')}
  assert.equal(verify(bundle(stamp(changed)),['--rebuild'],1).error,'SOURCE_MISMATCH')
})
