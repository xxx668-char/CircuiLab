// This review consumes real pad measurements. It cannot certify signal integrity.
export function reviewEvidence(geometry,plan){
  const checks=[]
  for(const pad of geometry?.review?.bypass??[]){
    const {pin,ref,net,mm}=pad
    const device=plan?.pinReview?.parts?.find(p=>p.ref===pin.split('.')[0])
    const trial=geometry.placement?.candidates?.filter(c=>['inlet','bypass'].includes(c.strategy))
      .map(c=>{
        const change=c.pinChanges?.find(d=>d.target===pin)
        return {strategy:c.strategy,change,reason:c.rejected||
          (c.duplicateOf?'与 '+c.duplicateOf+' 布局相同':c.strategy===geometry.placement.selected?'已采用':
            change?'综合排序未采用':'该供电脚距离未改善')}
      })
    checks.push({id:'DECOUPLING_DISTANCE',target:pin,ref,net,actual:mm,unit:'mm',advisoryMm:3,
      status:mm==null?'unknown':mm>3?'review':'measured',
      method:'同网供电脚和对地电容焊盘中心直线距离，回流路径待复核',
      pinSource:device?.source??'库引脚',basis:'CircuiLab layout-review v1 · 布局提醒',
      ...(mm==null||mm>3?{trial,action:'核对容值、回路和锁定状态后再调整'}:{})})
  }
  return {checks,pending:['实际回流路径','电源纹波与温升','EMC','实物装配','上电与固件']}
}
