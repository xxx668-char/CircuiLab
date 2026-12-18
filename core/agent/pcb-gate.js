import fs from 'node:fs'
import path from 'node:path'
import {analyzeBoardScope} from '../eda/erc-drc.js'
import {parseBoardText} from '../eda/board-loader.js'
import {checkEdit} from '../eda/revision-proof.js'
import {edaStatus,formatValidate} from '../eda/jlc-bridge.js'
import {layoutReview} from '../eda/auto-board/layout-review.js'
import {sha256} from '../eda/modular-edit.js'
import {atomicWrite,safeCleanup,workspaceFile} from '../runtime/project-store.js'
import {gateResult,violation} from './contracts.js'

export function readDesignEvidence(workspace,source){
  if(!workspace)return null
  const roots=source.board?.revision==null?[workspace]:[
    path.join(workspace,'revisions','rev-'+String(source.board.revision).padStart(3,'0')),workspace]
  for(const root of roots){
    const file=workspaceFile(workspace,root,'agent','design.json')
    if(fs.existsSync(file))return JSON.parse(fs.readFileSync(file,'utf8'))
  }
  return null
}

export function bypassMeasurements(board,design){
  if(!design)return []
  const pads={}
  for(const p of board.pads){
    const id=p.ref+'.'+p.num
    pads[id]??={...p,id}
  }
  return layoutReview({pads,paths:[],vias:[]},design,{}).bypass
}

const scopeCodes={
  '单引脚网络':'SINGLE_PIN_NET','缺少焊盘':'NET_WITHOUT_PAD','未连接焊盘':'UNCONNECTED_PAD',
  '线宽不足':'TRACK_WIDTH','线间距不足':'TRACK_CLEARANCE','走线与焊盘间距不足':'PAD_CLEARANCE',
  '器件边界重叠':'COMPONENT_BOUNDARY'
}

export async function checkPcbArtifact({source,workspace,revisionDir,scope,signal,withEdaLock,design,verifyNative=checkEdit}){
  const checks=[{id:'format',status:'failed'},{id:'geometry',status:'unavailable'},{id:'native',status:'unavailable'}]
  const blocking=[],advice=[]
  let total=0,native,board,dir
  const fail=(code,target,actual,required,hint)=>{
    blocking.push(violation(code,'error',target,actual,required,hint));total++
  }
  try{
    if(!source.text||!source.name)throw Error('Missing board')
    if(source.sha256&&sha256(source.text)!==source.sha256)throw Error('Hash mismatch')
    if(source.file&&sha256(fs.readFileSync(source.file))!==sha256(source.text))throw Error('Source changed')
    board=parseBoardText(source.text,source.name)
    if(workspace&&revisionDir){
      fs.mkdirSync(revisionDir,{recursive:true})
      dir=fs.mkdtempSync(path.join(revisionDir,'pcb-gate-'))
    }
    const file=dir&&path.join(dir,'check'+path.extname(source.name))
    if(file){
      atomicWrite(file,source.text)
      if(source.name.toLowerCase().endsWith('.epcb2')&&edaStatus().available){
        const format=await withEdaLock(()=>formatValidate(file,{signal,dataDir:dir}),signal)
        if(!format.valueOk||format.summary?.error!==0||format.summary.warning)throw Error('PCB 格式校验未通过')
      }
    }
    checks[0].status='passed'
    const names=board.nets.filter(net=>!String(net).startsWith('["NET",'))
    const geometry=analyzeBoardScope({...board,nets:names},scope)
    // The existing edit primitives reject geometry regressions before this readback.
    // Scope inspection warnings are advisory, including intentionally unused pins.
    checks[1].status='passed'
    for(const row of bypassMeasurements(board,design)){
      // Keep the existing layoutReview advisory threshold.
      if(row.mm===null||row.mm>3){
        advice.push(violation('DECOUPLING_DISTANCE','warning',row.pin,row.mm,3,
          row.ref?'核对并缩短 '+row.ref+' 到供电脚的去耦回路':'核对供电网络与对地电容'))
        total++
      }
    }
    for(const issue of geometry.issues){
      const hint=issue.type
      advice.push(violation(scopeCodes[hint]||'GEOMETRY_ADVISORY','info',issue.target,issue.clearance,
        issue.clearance==null?null:.15,hint))
    }
    total+=geometry.issueCount
    if(file){
      try{
        native=await verifyNative({root:workspace,file,dir,project:source.board?.proof?.project,withEdaLock,signal})
        if(sha256(fs.readFileSync(file))!==sha256(source.text))throw Error('Readback changed')
        if(native?.available!==false&&native?.passed===true&&native.drcCount===0&&native.ratlineCount===0){
          checks[2].status='passed'
        }else if(native?.available!==false){
          checks[2].status='failed'
          fail('NATIVE_DRC','PCB',native?.drcCount,0,'复核原生 DRC 与未连通网络')
        }
      }catch(error){
        signal?.throwIfAborted()
        checks[2].status='failed'
        const count=error.message.match(/DRC (\d+) 飞线 (\d+)/)
        if(count){
          if(+count[1])fail('NATIVE_DRC','PCB',+count[1],0,'修复原生 DRC 违规')
          if(+count[2])fail('UNCONNECTED_NETS','PCB',+count[2],0,'完成飞线对应的布线')
          total+=Math.max(0,+count[1]-1)+Math.max(0,+count[2]-1)
        }else fail('NATIVE_CHECK_ERROR','PCB',null,null,'检查原生 EDA 服务和板图读回')
      }
    }
    if(checks[2].status==='unavailable')fail('NATIVE_UNAVAILABLE','PCB',null,null,'需要原生 EDA 与可核验的工程')
  }catch(error){
    signal?.throwIfAborted()
    if(checks[0].status==='passed'){
      checks[1].status='failed'
      fail('GEOMETRY_CHECK_ERROR','PCB',null,null,'检查板图图元、作用域和工程证据')
    }else fail('BOARD_FORMAT_OR_HASH','PCB',null,null,'检查板图格式、源文件哈希及原生格式校验')
  }finally{if(dir)safeCleanup(dir)}
  return {checks,violations:[...blocking,...advice],total,native,board}
}

export function projectGate(result,snapshotRef,planHash){
  return gateResult({checks:result.checks,violations:result.violations,violationTotal:result.total,
    snapshotRef,planHash})
}
