import test from 'node:test'
import assert from 'node:assert/strict'
import {defaults, bill, model} from '../core/plan.js'
import {guide, guideStyle, printable} from '../core/guide.js'

const elf='12345678'.repeat(8)
const pins={sensors:['PD0','PD1','PD2','PD3','PD6'],direction:['PD8','PD9','PD10','PD11'],pwm:['PB0','PB1']}
const build={ok:true,elf,pins}
const run={ok:true,elf,track:'s',row:{elapsedMs:8765,p95Mm:2.4321,lostMs:0}}
const project=(steps={},spec=defaults)=>({head:1,versions:[{spec,steps}]})

test('指导书六个章节由当前版本生成，定位按钮均对应装配体',()=>{
 const p=project({build}),body=guide(p)
 assert.equal((body.match(/class="guide-sheet"/g)||[]).length,6)
 const parts=[...body.matchAll(/data-part="([^"]+)"/g)].map(m=>m[1])
 assert.equal(new Set(parts).size,7)
 const ids=new Set(model(defaults).parts.map(part=>part.id))
 for(const id of parts)assert.ok(ids.has(id),id)
 assert.doesNotMatch(body,/<script|<html|<style|尚无一致的引脚/)
 assert.match(body,/PD0 \/ PD1 \/ PD2 \/ PD3 \/ PD6/)
 assert.match(body,/STBY/)
 assert.match(body,/实车未验证/)
 assert.match(guideStyle,/@page\{size:A4/)
 assert.match(guideStyle,/\[data-theme=dark\]/)
})

test('离线包内联样式图纸，不输出交互控件、用户原话或工具错误',()=>{
 const text='<script>alert("private")</script>'
 const p={...project({cad:{ok:false,error:text},build,mcu:{...run,track:text}}),
   messages:[{text}],name:text,pending:{request:text}}
 const html=printable(p)
 assert.match(html,/^<!doctype html>/i)
 assert.match(html,/<style>/)
 assert.match(html,/当前有未确认的改动/)
 assert.match(html,/请查看工具记录/)
 assert.doesNotMatch(html,/private|<script|<button|data-part=|\bsrc=|<link\b/i)
 assert.throws(()=>guide({...p,head:'1<script>'}),/当前版本/)
 assert.throws(()=>guide(project({},{...defaults,wheelMm:text})),/轮径/)
})

test('更改参数时不沿用旧试跑结果，预算只累加已估算部分',()=>{
 const p=project({build,single:run})
 const spec={...defaults,probeMm:57,noPrinter:true,budget:50,speedMmS:210}
 p.versions.push({spec,steps:{build:{...build,rev:1}}})
 p.head=2
 const html=guide(p),bom=bill(spec)
 assert.match(html,/V2　·　01/)
 assert.match(html,/沿用 V1/)
 assert.match(html,/桌面试跑<\/td><td>待复测/)
 assert.doesNotMatch(html,/2\.4321/)
 assert.match(html,/57 mm/)
 assert.match(html,/切割板材/)
 assert.ok(html.includes(bom.low+'–'+bom.high+' 元'))
 assert.match(html,/1 项未报价/)
 assert.match(html,/已估下限超过预算/)
 assert.match(html,/本版只能试跑/)
})

test('取双控制器各自有效的读数，固件摘要不符和过期记录均不得标为通过',()=>{
 const steps={build,single:run,full:{ok:true,elf,baseline:9,stress:45,maxP95:5.0001},
   mcu:{...run,elf:'f'.repeat(64)},mcuFaults:{ok:true,elf,fault:'TIMEOUT'}}
 const body=guide(project(steps))
 assert.match(body,/8\.765<\/td><td>2\.4321<\/td><td>0<\/td><td>5\.0001/)
 assert.match(body,/固件试跑<\/td><td>待复测/)
 assert.match(body,/固件故障注入<\/td><td>通过/)
 const stale=guide({...project(steps),status:'stale'})
 assert.match(stale,/需重新验证/)
 assert.doesNotMatch(stale,/2\.4321|<td>通过/)
 assert.doesNotMatch(guide(project({...steps,build:{ok:false}})),/2\.4321|<td>通过/)
 assert.match(guide(project({build:{...build,pins:{...pins,pwm:['PB1','PB0']}}})),/尚无一致的引脚/)
})
