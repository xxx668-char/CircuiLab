import fs from 'node:fs'
import path from 'node:path'
import {spawn} from 'node:child_process'
import {atomicWrite} from './project-store.js'

function localPath(input) {
  if(typeof input!=='string'||!path.isAbsolute(input)||/^[\\/]{2}|[\x00-\x1f]|(?:^|[\\/])\.\.(?:[\\/]|$)/.test(input)
    ||process.platform==='win32'&&(!/^[a-z]:[\\/]/i.test(input)||/[<>:"|?*]|[. ](?:[\\/]|$)/.test(input.slice(2))))
    throw Error('请填写有效的本机绝对目录')
  return path.resolve(input)
}
function contains(root,target) {
  const rel=path.relative(root,target)
  return !path.isAbsolute(rel)&&rel!=='..'&&!rel.startsWith('..'+path.sep)
}
function checkRoot(dir) {
  if(dir===path.parse(dir).root||/(^|[\\/])AppData([\\/]|$)/i.test(dir))throw Error('请使用独立的工程目录')
  return dir
}
export function workspaceConfig({dataDir,projectsRoot,store,taskRoots,smoke=process.env.CIRCUILAB_SMOKE==='1'}){
  dataDir=path.resolve(dataDir)
  const file=path.join(dataDir,'workspace.json')
  const fallback=path.join(dataDir,'projects')
  const saved=!smoke&&fs.existsSync(file)&&JSON.parse(fs.readFileSync(file,'utf8')).projectsRoot
  const initial=smoke?fallback:(projectsRoot&&path.resolve(projectsRoot))||process.env.CIRCUILAB_PROJECTS_DIR||saved||
    (process.platform==='win32'&&fs.existsSync('D:\\')?'D:\\Antigravity\\CircuiLab_Projects':fallback)
  let current=checkRoot(localPath(initial))
  function prepare(dir) {
    checkRoot(dir)
    // Resolve existing ancestors before creating anything through a junction.
    let parent=dir
    while(!fs.existsSync(parent)){
      if(parent===path.dirname(parent))throw Error('磁盘不可用')
      parent=path.dirname(parent)
    }
    const real=fs.realpathSync.native(parent)
    if(path.relative(parent,real))throw Error('请直接选择实际目录，不能使用链接')
    if(smoke&&!contains(dataDir,dir))throw Error('测试目录越界')
    fs.mkdirSync(dir,{recursive:true})
    const root=checkRoot(fs.realpathSync.native(dir))
    fs.accessSync(root,fs.constants.W_OK)
    return root
  }
  const get=()=>({projectsRoot:current,dataDir})
  function update(input) {
    const root=prepare(localPath(input))
    atomicWrite(file,JSON.stringify({projectsRoot:root}))
    current=root
    return get()
  }
  function resolveFolder(input) {
    const dir=localPath(input)
    if(dir===current)return prepare(current)
    const roots=[current,dataDir,...store.recent().map(p=>p.workspaceDir),...taskRoots()]
    for(const root of roots){
      if(!root||!contains(root,dir)||!fs.existsSync(root))continue
      const canonical=fs.realpathSync.native(root)
      if(path.relative(root,canonical))continue
      const resolved=fs.realpathSync.native(dir)
      if(contains(canonical,resolved)&&fs.statSync(resolved).isDirectory())return resolved
    }
    throw Error('仅可打开已登记的工作目录')
  }
  return {get,update,resolveFolder,root:()=>prepare(current)}
}

export async function openFolder(dir,headless){
  if(headless||process.platform!=='win32')return {ok:true,path:dir,headless:true}
  const child=spawn(path.join(process.env.SystemRoot,'explorer.exe'),[dir],{stdio:'ignore',windowsHide:true})
  const opened=await new Promise(resolve=>{
    child.once('spawn',()=>resolve(true))
    child.once('error',()=>resolve(false))
  })
  child.unref()
  return {ok:true,path:dir,opened}
}
