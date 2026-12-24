import {sha256} from '../core/eda/modular-edit.js'

// Bind adoption to a verified alternative from this exact revision.
// The server reloads all files and runs native checks again on an isolated copy.
export function requireCandidate(job,row,evidence,request,boardSha,schSha){
  const report=job?.result?.report
  const comparison=report?.comparison
  const base=report?.pcbHash
  const zero=v=>v===0
  if(!job?.result?.verified||job.status!=='completed'||!row?.passed||!row.readback||
    ![row.erc,row.drcCount,row.ratlineCount,row.opens].every(zero)||
    !evidence?.passed||!evidence.readback||
    ![evidence.ercErrorCount,evidence.drcCount,evidence.ratlineCount,evidence.geometry?.opens].every(zero)||
    !comparison?.selected||comparison.selected===row.id||!comparison.results.includes(row)||
    !row.key||!row.inputHash||comparison.inputHash!==row.inputHash||
    row.inputHash!==evidence.candidate?.inputHash||evidence.candidate?.key!==row.key||evidence.candidate?.id!==row.id||
    !base||!boardSha||boardSha===base||row.sha!==boardSha||evidence.pcbHash!==boardSha||
    !schSha||schSha!==report.schHash||evidence.schHash!==schSha||
    request.revision!==job.revision||request.sha!==row.sha||request.before!==base)
    throw Error('候选、验证报告或版本已变化，请刷新后重新比较')
  const preflight=evidence.preflight
  if(!preflight||preflight.schema!=='pcb.preflight.v1'||preflight.nativeOk!==true||
    preflight.pcbHash!==boardSha||preflight.schHash!==schSha||preflight.plan?.inputHash!==row.inputHash||
    sha256(JSON.stringify(preflight))!==row.reviewHash)
    throw Error('候选预审与当前板图或原理图不匹配，请重新比较')
  return {id:row.id,sha:row.sha,before:base,revision:job.revision,preflight}
}
