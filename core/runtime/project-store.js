import fs from 'node:fs'
import path from 'node:path'
import {randomUUID} from 'node:crypto'

export function errorMessage(error) {
  const message=String(error?.message||'')
  if(error?.name==='TimeoutError')return '请求超时，请检查服务连接'
  if(error?.name==='AbortError')return '操作已取消'
  if(error?.code==='ENOENT')return '未找到本地文件，请确认工程路径'
  if(['EPERM','EACCES'].includes(error?.code))return '无法访问本地文件，请检查目录权限'
  if(error?.code==='ERR_INVALID_URL')return '请填写有效的服务地址'
  if(message==='fetch failed')return '服务连接失败，请核对地址与网络'
  if(error instanceof SyntaxError)return '数据格式不完整，请检查文件或模型响应'
  if(/zip/i.test(message)&&!/[\u4e00-\u9fff]/.test(message))return '压缩工程损坏或格式不受支持'
  return /[\u4e00-\u9fff]/.test(message)?message:'处理失败，请检查工程内容和服务配置'
}

export function redact(value, keys = []) {
  return JSON.parse(JSON.stringify(value, (k,v) => {
    if (/api[_-]?key|token|secret|authorization|bearer|sk-/i.test(k)) return undefined
    if (typeof v !== 'string') return v
    for (const key of keys) if (typeof key==='string'&&key) v = v.replaceAll(key,'[已隐藏]')
    return v.replace(/(?:["']?(?:api[_-]?key|token|secret|authorization)["']?\s*[:=]\s*(?:"[^"]*"|'[^']*'|(?:Bearer\s+)?[^\s,}]+)|sk-[\w.-]+|Bearer\s+\S+|api[_-]?key|token|secret|authorization)/ig,'[已隐藏]')
  }))
}
export function atomicWrite(file, data) {
  fs.mkdirSync(path.dirname(file), {recursive:true})
  const temp = file + '.' + randomUUID() + '.tmp'
  try {
    fs.writeFileSync(temp,data,{flag:'wx',mode:0o600})
    fs.renameSync(temp,file)
  } finally { fs.rmSync(temp,{force:true}) }
}
export function createProjectStore(dataDir) {
  const file = name => path.join(dataDir,name+'.json')
  const read = name => fs.existsSync(file(name)) ? JSON.parse(fs.readFileSync(file(name),'utf8')) : []
  function upsert(name, item, limit) {
    const all = [redact(item),...read(name).filter(x=>x.id!==item.id)].slice(0,limit)
    atomicWrite(file(name),JSON.stringify(all))
  }
  return { recent:()=>read('recent'), tasks:()=>read('tasks'),
    remember:item=>upsert('recent',item,24), saveTask:item=>upsert('tasks',item,100) }
}

export function safeName(value,limit=72) {
  const clean=path.win32.basename(String(value)).normalize('NFKC')
    .replace(/[^\p{L}\p{N}_. -]/gu,'_').replace(/\.{2,}/g,'_')
    .replace(/^[ .]+/,'').slice(0,limit).replace(/[ .]+$/,'')||'untitled'
  return /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(clean)?'_'+clean:clean
}

export function createWorkspace(projectsRoot,title,id) {
  const date=new Date()
  const day=new Date(+date-date.getTimezoneOffset()*60000).toISOString().slice(0,10)
  const prefix=day+'_'+safeName((title||'工程').replace(/[\\/]/g,'_'),36)+'_'
  fs.mkdirSync(projectsRoot,{recursive:true})
  let dir=path.resolve(projectsRoot,prefix+id.slice(0,8))
  try{fs.mkdirSync(dir)}
  catch(e){
    if(e.code!=='EEXIST')throw e
    dir=path.resolve(projectsRoot,prefix+randomUUID().slice(0,8))
    fs.mkdirSync(dir)
  }
  for(const sub of ['uploads','board','revisions','agent'])fs.mkdirSync(path.join(dir,sub))
  return dir
}

