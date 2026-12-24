import fs from 'node:fs'
import path from 'node:path'
import {workspaceFile} from '../runtime/project-store.js'
import {sha256} from './modular-edit.js'
import {revisionPath} from './revision-proof.js'

// RC1 copied the parent's preflight on adoption. Recover only the exact
// candidate sealed by the parent's proof. Never edit the historical files.
function recoverCandidate(root,proof,sheet){
  if(!proof.verified||!Number.isSafeInteger(proof.from)||proof.from<1||!sheet)return
  try{
    const dir=revisionPath(root,proof.from)
    const read=(...names)=>fs.readFileSync(workspaceFile(root,dir,...names))
    const parent=JSON.parse(read('proof.json'))
    const bytes=read('agent','drc-report.json')
    if(!parent.verified||sha256(bytes)!==parent.files?.['drc-report.json'])return
    const report=JSON.parse(bytes),comp=report.comparison
    if(!comp||report.schHash!==sheet||report.pcbHash!==parent.hash)return
    const row=comp.results.find(r=>r.passed&&r.readback&&r.sha===proof.hash&&r.inputHash===comp.inputHash)
    if(!row||!/^L[123]$/.test(row.id)||![row.erc,row.drcCount,row.ratlineCount,row.opens].every(v=>v===0))return
    const candidate=JSON.parse(read('candidates',row.id,'agent','drc-report.json'))
    const r=candidate.preflight
    if(r?.pcbHash===proof.hash&&r.schHash===sheet&&r.plan?.inputHash===comp.inputHash&&
      r.nativeOk===true&&candidate.candidate?.key===row.key&&sha256(JSON.stringify(r))===row.reviewHash)return r
  }catch{ /* Missing evidence leaves the revision available for inspection. */ }
}

// This assessment never promotes a DFM score to a production approval.
// The caller supplies proof already validated by evidence(), never a client flag.
export function revisionReview(root,board){
  const {proof,revision}=board
  const files=proof?.files||{}
  const key='pcb-preflight.json'
  const managed=!!(proof?.reviewRequired||files[key]||files['pcb-plan.json'])
  const native=proof?.verified===true
  const state={revision,pcbHash:proof?.hash,native,managed,status:'untracked',issues:[]}
  if(!managed)return state
  const dir=revisionPath(root,revision)
  const stale=()=>({...state,status:'stale',issues:['本版预审缺失或与板图不匹配，请重新核对当前修订']})
  if(!files[key])return stale()
  const bytes=fs.readFileSync(workspaceFile(root,dir,'agent',key))
  if(sha256(bytes)!==files[key])throw Error('修订预审文件已变化')
  let review=JSON.parse(bytes)
  const sheet=proof.projectFiles?.[path.join('board','sch','Schematic1','P1.esch2')]
  if(review?.pcbHash!==proof.hash||review?.schHash!==sheet){
    review=recoverCandidate(root,proof,sheet)
    if(!review)return stale()
    state.recovered=true
  }
  if(!sheet||review?.schema!=='pcb.preflight.v1'||review.pcbHash!==proof.hash||review.schHash!==sheet||
    !Array.isArray(review.work?.missing)||typeof review.plan?.motor!=='boolean'||!Array.isArray(review.size))return stale()
  const issues=[]
  if(!native||review.nativeOk!==true)issues.push('本版原生检查或回读未通过')
  if(review.work.missing.length)issues.push('封装或焊盘待核对 '+review.work.missing.join('、'))
  const motor=review.plan.motor
  if(motor)issues.push('电机载流未核实，请复核供电、电流与堵转电流、铜厚和温升')
  const widths=(review.routes||[]).filter(r=>['输出','驱动供电'].includes(r.role)&&r.minMm>0).map(r=>r.minMm)
  return {...state,canStep:native&&review.nativeOk===true&&!review.work.missing.length,status:issues.length?'preview':'matched',size:review.size,motor,
    minMotorMm:widths.length?Math.min(...widths):null,issues,missing:review.work.missing}
}

export function checkDelivery(review,{includeNativeGerber,includeStep3D}){
  if(!review.managed||(!includeNativeGerber&&!includeStep3D))return
  if(!review.canStep||includeNativeGerber&&review.status!=='matched')
    throw Error(review.issues.join('。')+'。可先导出诊断清单')
}
