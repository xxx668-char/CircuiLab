import {version} from './store.js'
import {diff} from './plan.js'
import {check} from './pipeline.js'

const required=['cad','build','wave','full','faults','mcuFull','mcuFaults']
function complete(p,store){
 const {steps}=version(p)
 return required.every(k=>steps[k]?.ok&&check(store,p,steps[k]))&&
   ['full','mcuFull'].every(k=>Number.isFinite(steps[k].nominalP95)&&Number.isFinite(steps[k].disturbedP95))
}

// Only compare independently accepted revisions of this design and the same protocol.
export function comparison(p,store){
 const v=version(p)
 if(!v.parent||!complete(p,store))return ''
 const previous={...p,head:v.parent}
 if(!complete(previous,store))return ''
 const a=version(previous),b=version(p)
 if(a.steps.full.source!==b.steps.full.source||a.steps.full.rules!==b.steps.full.rules)return ''
 const out=['与 V'+v.parent+' 对比，以下是各工况最差的横向误差 P95。']
 const names={nominalP95:'基准',disturbedP95:'扰动'}
 for(const k of ['full','mcuFull']){
  const x=a.steps[k],y=b.steps[k]
  const label=k==='full'?'算法':'固件'
  out.push(label+' '+y.baseline+'/9、'+y.stress+'/45。'+Object.entries(names).map(([field,title])=>
   title+' '+x[field]+' → '+y[field]+' mm'+(x[field]===y[field]?'（持平）':x[field]>y[field]?'（改善）':'（变差）')).join('，'))
 }
 if(diff(a.spec,b.spec).length>1)out.push('本次改变了多项条件，不能单独归因。')
 return out.join('\n')
}

// Retrieve only exact parameter matches backed by files in the current project.
// A candidate is advice, never authority for a change.
export function recall(p,store){
 const current=version(p)
 const found=[]
 for(let i=p.versions.length-1;i>=0&&found.length<3;i--){
  const v=p.versions[i],other={...p,head:i+1}
  if(current.integration?.board.sha256!==v.integration?.board.sha256)continue
  if(diff(current.spec,v.spec).filter(k=>k!=='budget'&&k!=='noPrinter').some(k=>k!=='controlGain'))continue
  if(!complete(other,store)||found.some(item=>item.gain===v.spec.controlGain))continue
  const s=v.steps.mcuFull
  found.push({gain:v.spec.controlGain,text:'V'+(i+1)+' 增益 '+v.spec.controlGain+'　固件 '+s.baseline+'/9、'+s.stress+'/45，最差 P95 基准 '+s.nominalP95+' mm，扰动 '+s.disturbedP95+' mm。'})
 }
 return found.length?['同一项目内尺寸、速度一致且可复核的版本',...found.map(x=>x.text),'可从版本菜单切换，实车表现仍待测。'].join('\n'):'还没有尺寸、速度一致且通过两套验收的版本。建议先运行检查。'
}
