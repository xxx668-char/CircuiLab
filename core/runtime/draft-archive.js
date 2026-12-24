import fs from 'node:fs'
import path from 'node:path'
import {randomUUID} from 'node:crypto'
import {setTimeout as delay} from 'node:timers/promises'
import {atomicWrite,safeCleanup} from './project-store.js'

// The native worker can briefly retain a Windows handle after session close.
// Retry only the same rename. Never delete or copy over an active board.
export async function archiveDraft(root,previous,{signal,move=fs.renameSync,sleep=delay}={}){
  const dir=path.join(root,'draft-'+randomUUID())
  const moved=[]
  async function rename(from,to,cancel,folder=false){
    const waits=folder?[100,200]:[100,200,400,800,1200,1800,2400]
    for(let i=0;;i++){
      cancel?.throwIfAborted()
      try{return move(from,to)}catch(error){
        if(!['EPERM','EBUSY','EACCES'].includes(error.code)||i>=waits.length)throw error
        await sleep(waits[i],undefined,{signal:cancel})
      }
    }
  }
  async function archive(from,to,board=false){
    const stat=fs.lstatSync(from)
    if(stat.isSymbolicLink()||(!stat.isDirectory()&&!stat.isFile()))throw Error('草稿中存在不支持的链接或文件')
    try{
      await rename(from,to,signal,board&&stat.isDirectory())
      moved.push({from,to})
    }catch(error){
      // A Windows host may keep the project directory open even after the
      // session closes. Move its entries individually, leaving the empty
      // directory in place. Each successful move has its own inverse.
      if(!stat.isDirectory()||!board||!['EBUSY','EPERM','EACCES'].includes(error.code))throw error
      fs.mkdirSync(to)
      for(const name of fs.readdirSync(from))await archive(path.join(from,name),path.join(to,name),true)
      if(fs.readdirSync(from,{recursive:true,withFileTypes:true}).some(entry=>!entry.isDirectory()))throw Error('旧草稿仍在写入，请重试')
    }
  }
  fs.mkdirSync(dir)
  try{
    atomicWrite(path.join(dir,'recovery.json'),JSON.stringify(previous))
    for(const name of ['board','agent']){
      const from=path.join(root,name),to=path.join(dir,name)
      if(!fs.existsSync(from))continue
      await archive(from,to,name==='board')
    }
    signal?.throwIfAborted()
    return dir
  }catch(error){
    for(const {from,to} of moved.reverse()){
      try{await rename(to,from)}catch{
        // Preserve the only copy and its recovery record for manual inspection.
        throw Error('旧草稿仍在本次修订的 '+path.basename(dir)+' 中。文件被占用，已停止修改，请核对后再继续')
      }
    }
    safeCleanup(dir)
    if(['EPERM','EBUSY','EACCES'].includes(error.code))throw Error('旧草稿仍被占用，已保留原版。请关闭占用此副本的程序后重试')
    throw error
  }
}
