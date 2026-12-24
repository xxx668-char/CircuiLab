import {version,digest} from './store.js'
import {bill,diff} from './plan.js'
import {quality} from './vehicle.js'
import protocol from '../sim/training.json' with {type:'json'}

// The same ordered graph drives the preview, the executor and the exported record.
export function sequence(spec,competition=true){
 const standard=spec.speedMmS===250
 return ['cad','build','single',...(standard?['full']:[]),'faults','wave','mcu',
    ...(standard?['mcuFull']:[]),'mcuFaults',...(competition&&standard?['training']:[])]
}

export function qualifiedTraining(r){
 // Reconcile the summary with the paired runs. A qualifying suite may have some misses.
 if(!r||r.protocol!==protocol.protocol||!Array.isArray(r.mismatches)||r.mismatches.length)return false
 const perTrack=protocol.offsetsMm.length*protocol.seeds.length
 let passed=0
 for(const track of protocol.tracks){
   const n=r.perTrack?.native?.[track]
   if(!Number.isSafeInteger(n)||n<protocol.minimumPerTrack||n>perTrack||n!==r.perTrack?.mcu?.[track])return false
   passed+=n
 }
 return r.suite==='full'&&r.config?.speedMmS===protocol.targetMmS&&r.ok===true&&r.qualified===true&&
   r.cadMatched===true&&r.total===180&&r.matched===90&&r.critical===0&&
   passed>=protocol.minimumPerBackend&&r.passed===passed*2&&/^[0-9a-f]{64}$/.test(r.trainingElf)
}

const labels={wheelMm:'轮径',trackMm:'轮距',probeMm:'探头前伸',controlGain:'控制增益',speedMmS:'速度',budget:'预算',noPrinter:'加工方式'}
export function mission(p,rules){
 const v=version(p),prev=p.versions[v.parent-1],i=v.integration,s=v.spec,steps=v.steps
 const standard=s.speedMmS===250
 const stages=sequence(s).map(key=>{
  const r=steps[key]
  const status=p.status==='stale'||p.boardStale?'stale':!r?'waiting':
   r.ok===true&&(key!=='training'||qualifiedTraining(r.training))?'passed':'failed'
  return {key,status,from:r?.rev,reason:r?.ok?undefined:r?.error||r?.fault}
 })
 const pending=stages.filter(t=>t.status!=='passed')
 const stale=p.boardStale||p.status==='stale'
 const native=i?.native
 const issues=[]
 if(p.boardStale)issues.push('PCB 文件已变更，请重新关联快照。')
 if(p.status==='stale')issues.push('证据已失效，请重新验证。')
 if(p.pending)issues.push('有待审阅的候选，当前检查仅针对已保存版本。')
 if(i&&!i.mapping.ok)issues.push('接口存在 '+i.mapping.findings.length+' 处待核项，试跑仅使用参考控制器。')
 if(i&&!native?.ok)issues.push('没有与该板匹配的原生验收记录。')
 if(p.physical&&p.physical.sha256!==i?.board.sha256)issues.push('设计稿与实板记录不同，禁止套用实板结论。')
 if(!standard)issues.push('当前速度仅用于探索。标准 288 场要求 250 mm/s。')
 if(rules&&rules.status!=='none')issues.push('赛事规则需复核，通用训练不代替比赛裁判。')
 const bom=bill(s)
 if(s.budget&&bom.low>s.budget)issues.push('已估部分超预算 '+(bom.low-s.budget)+' 元。')
 const changed=prev?diff(prev.spec,s):[]
 const impact=changed.map(k=>labels[k]+' '+prev.spec[k]+' → '+s[k])
 if(prev&&prev.integration?.board.sha256!==i?.board.sha256)impact.push('板卡变更，重新核对接线及控制器')
 if(changed.includes('probeMm'))impact.push('复核支柱、底板前缘、线束余量及探头视野')
 const completed=stages.filter(t=>t.status==='passed')
 const count=completed.reduce((n,t)=>n+({full:54,mcuFull:54,training:180}[t.key]||0),0)
 const scope=quality(v)
 const route=i?scope.title:/转接板|载板|扩展板/.test(p.name)?'建议增加五路转接板':'现成模块优先'
 const token=digest([p.id,p.head,v.key,i||null,p.pending||null])
 return {schema:'vehicle.plan.v1',token,route,revision:p.head,standard,count,stages,impact,
   referenceOnly:true,hardwareVerified:false,softwarePassed:standard&&!stale&&!pending.length,
   next:pending[0]?.key||null,issues,rules,estimate:{low:bom.low,high:bom.high,unquoted:bom.unknown+(i?.carrier?1:0)}}
}
