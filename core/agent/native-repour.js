import fs from 'node:fs'
import path from 'node:path'
import {records} from '../eda/board-loader.js'
import {member,manifest} from '../eda/auto-board/native.js'
import {closeSession,edaStatus,invokeSession,openHeadlessSession} from '../eda/jlc-bridge.js'
import {atomicWrite,safeCleanup,workspaceFile} from '../runtime/project-store.js'

const isFill=line=>line.trimStart().startsWith('{"type":"POURED"')
function lines(source){return source.split(/\r?\n/)}
const id=line=>records(line)[0].id

// Carry back only copper fill records. Native save may rewrite other records
// as a side effect, so its complete output never becomes the candidate.
export function transferCopperFill(source,rebuilt){
  const original=lines(source),replacement=lines(rebuilt).filter(isFill)
  const filled=new Map(replacement.map(line=>[id(line),line]))
  const expected=original.filter(isFill).map(id)
  if(!expected.length||filled.size!==expected.length||replacement.length!==filled.size||
    !expected.every(key=>filled.has(key)))throw Error('嘉立创铺铜读回不一致')
  return original.map(line=>isFill(line)?filled.get(id(line)):line).join(source.includes('\r\n')?'\r\n':'\n')
}

export async function refreshDerivedCopper(text,{source,scope,workspace,revisionDir,withEdaLock,signal}){
  // A scoped edit cannot rewrite a full-board pour. Its original DRC remains authoritative.
  if(!source.name.toLowerCase().endsWith('.epcb2')||!lines(text).some(isFill)||
    scope.bboxMm||scope.refs?.length||scope.components?.length||scope.nets?.length||!source.board.proof?.project||!edaStatus().available)return text
  return withEdaLock(async()=>{
    const base=workspaceFile(workspace,source.board.proof.project)
    fs.mkdirSync(workspaceFile(workspace,revisionDir),{recursive:true})
    const dir=fs.mkdtempSync(path.join(revisionDir,'pcb-fill-'))
    try{
      fs.cpSync(base,dir,{recursive:true,filter:f=>!fs.lstatSync(f).isSymbolicLink()})
      const file=workspaceFile(workspace,dir,member)
      atomicWrite(file,text)
      const session=await openHeadlessSession(workspaceFile(workspace,dir,manifest),{dataDir:dir,signal})
      try{
        const result=await invokeSession(session.sessionId,
          'const boards=await eda.dmt_Board.getAllBoardsInfo();const pcb=boards[0]?.pcb;'+
          'if(boards.length!==1||!pcb)throw Error("PCB expected");'+
          'const tab=await eda.dmt_EditorControl.openDocument(pcb.uuid);'+
          'if(!tab||!await eda.dmt_EditorControl.waitForDocumentReady(tab,25000)||'+
          '(await eda.dmt_SelectControl.getCurrentDocumentInfo())?.uuid!==pcb.uuid)throw Error("PCB not ready");'+
          'const fills=await eda.pcb_PrimitivePour.rebuildAllCopperRegions();'+
          'return {count:fills.length,saved:await eda.pcb_Document.save()}',{},{signal})
        if(!result?.saved||!result.count)throw Error('嘉立创铺铜未保存')
      }finally{await closeSession(session.sessionId)}
      return transferCopperFill(text,fs.readFileSync(file,'utf8'))
    }finally{safeCleanup(dir)}
  },signal)
}
