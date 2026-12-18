import {distance} from '../../../web/js/geometry.js'
export const profiles={
 mcu:{title:'MCU 通用',hint:'时钟靠近主控，检查去耦与回流路径'},
 usb:{title:'USB 接口',hint:'明确差分对 diffPairs，优先同层并行，减少换层'},
 analog:{title:'模拟采集',hint:'模拟输入远离开关节点，保持连续参考平面'},
 power:{title:'电源控制',hint:'缩短功率回路，按负载复核铜宽和温升'}
}
export function signalReview(layout,geometry,rules={}){
 const {paths,vias}=layout
 const warnings=[]
 const pairs=geometry.diffPairs.map(pair=>{
   const side=n=>paths.filter(p=>p.net===n)
   const count=n=>vias.filter(v=>v.net===n).length
   const a=side(pair.pos),b=side(pair.neg)
   const line=p=>({x1:p.a[0],y1:p.a[1],x2:p.b[0],y2:p.b[1]})
   let gap=Infinity
   for(const p of a)for(const q of b)if(p.layer===q.layer)
     gap=Math.min(gap,distance(line(p),line(q))-(p.width+q.width)/2)
   const name=pair.pos+' / '+pair.neg
   if(count(pair.pos)!==count(pair.neg))warnings.push(name+' 换层数量不一致')
   if(!Number.isFinite(gap))warnings.push(name+' 未找到同层线段')
   if(Number.isFinite(rules.maxSkewMm)&&pair.deltaMm>rules.maxSkewMm)warnings.push(name+' 超出长度差限制')
   if(Number.isFinite(rules.minPairGapMm)&&gap<rules.minPairGapMm)warnings.push(name+' 对内间距不足')
   return {...pair,minGapMm:Number.isFinite(gap)?gap:null,vias:[count(pair.pos),count(pair.neg)]}
 })
 for(const v of vias)if(!v.stitch&&v.net!=='GND'&&pairs.some(p=>[p.pos,p.neg].includes(v.net))&&
    !vias.some(z=>z.net==='GND'&&Math.hypot(z.x-v.x,z.y-v.y)<=2))
   warnings.push(v.net+' 换层附近 2 mm 内未找到地过孔，复核回流')
 return {pairs,warnings:[...new Set(warnings)],lengthMm:geometry.perLayer.reduce((a,b)=>a+b,0),viaCount:vias.length,
    impedanceVerified:false,referencePlaneVerified:false}
}
