import {createHash,randomUUID} from 'node:crypto'
import Ajv2020 from 'ajv/dist/2020.js'
import taskSchema from './schemas/pcb.task.v1.json' with {type:'json'}
import gateSchema from './schemas/pcb.gate.v1.json' with {type:'json'}
import errorSchema from './schemas/pcb.error.v1.json' with {type:'json'}
import rollbackSchema from './schemas/pcb.rollback.v1.json' with {type:'json'}

export const MAX_VIOLATIONS = 10
const ajv = new Ajv2020({strict:true,allowUnionTypes:true})
const validators = new Map([taskSchema,gateSchema,errorSchema,rollbackSchema].map(schema =>
  [schema.properties.schema.const,ajv.compile(schema)]))

export function assertContract(value, schema=value?.schema){
  const validate=validators.get(schema)
  if(!validate?.(value))throw Error('Invalid '+(schema||'PCB contract')+' payload')
  return value
}

const bounded=(value,limit)=>String(value).slice(0,limit)
const numeric=value=>Number.isFinite(value)?value:null
export function violation(code,severity,target,actual,required,hint){
  return {code,severity,target:bounded(target||'PCB',120),actual:numeric(actual),
    required:numeric(required),hint:bounded(hint,220)}
}
export function gateResult({checks,violations=[],violationTotal=violations.length,snapshotRef,planHash,artifactRefs=[]}){
  return assertContract({schema:'pcb.gate.v1',passed:checks.every(check=>check.status==='passed'),checks,
    violations:violations.slice(0,MAX_VIOLATIONS),violation_total:violationTotal,snapshot_ref:snapshotRef,
    artifact_refs:artifactRefs,...(planHash?{plan_hash:planHash}:{})})
}
export const reference=()=>randomUUID()
export function taskResult(mode,transactionId,snapshotRef,summary,artifactRefs=[]){
  return assertContract({schema:'pcb.task.v1',mode,transaction_id:transactionId,snapshot_ref:snapshotRef,
    summary:bounded(summary,300),artifact_refs:artifactRefs})
}
export function errorResult(code,category,message,snapshotRef){
  return assertContract({schema:'pcb.error.v1',code,category,message:bounded(message,300),
    ...(snapshotRef?{snapshot_ref:snapshotRef}:{})})
}
export function rollbackResult(transactionId,snapshotRef,restored){
  return assertContract({schema:'pcb.rollback.v1',transaction_id:transactionId,snapshot_ref:snapshotRef,restored})
}

function canonical(value){
  if(Array.isArray(value))return value.map(canonical)
  if(!value||typeof value!=='object')return value
  return Object.fromEntries(Object.keys(value).sort().map(key=>[key,canonical(value[key])]))
}
export const digestPlan=plan=>createHash('sha256').update(JSON.stringify(canonical(plan))).digest('hex')
