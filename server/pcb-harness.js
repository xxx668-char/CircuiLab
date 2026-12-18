import fs from 'node:fs'
import path from 'node:path'
import {timingSafeEqual} from 'node:crypto'
import {createPcbTools} from '../core/agent/pcb-tools.js'
import {errorResult} from '../core/agent/contracts.js'
import {safeCleanup,workspaceFile} from '../core/runtime/project-store.js'

export function isHarnessAuthorized(authorization,token){
  if(typeof token!=='string'||token.length<32||typeof authorization!=='string')return false
  const expected=Buffer.from('Bearer '+token),actual=Buffer.from(authorization)
  return actual.length===expected.length&&timingSafeEqual(actual,expected)
}

export async function runPcbTask({operation,source,workspace,verifyNative,withEdaLock,signal}){
  if(!['inspect','verify'].includes(operation))
    return errorResult('TOOL_NOT_AUTHORIZED','input','Harness 适配层仅开放读取和复核')
  let revisionDir
  try{
    if(!source?.board)return errorResult('BOARD_REQUIRED','input','绑定工程没有可读板图')
    const agent=workspaceFile(workspace,'agent')
    fs.mkdirSync(agent,{recursive:true})
    revisionDir=fs.mkdtempSync(path.join(agent,'pcb-harness-'))
    const task=createPcbTools({source,workspace,revisionDir,verifyNative,withEdaLock,signal})
    const inspected=await task.call('pcb_inspect')
    if(operation==='inspect')return inspected
    return {task:inspected,gate:await task.call('pcb_verify',{snapshot_ref:inspected.snapshot_ref})}
  }finally{if(revisionDir)safeCleanup(revisionDir)}
}
