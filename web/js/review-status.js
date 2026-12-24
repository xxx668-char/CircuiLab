// Share the server's assessment. No client-side approval flags.
export function deliverySummary(review,esc){
  if(!review?.managed)return ''
  const stale=review.status==='stale'
  const size=review.size?.join(' × ')
  const heading=stale?'本版预审已失效':review.recovered?'已找回本版预审':'预审与板图一致'
  const facts=['修订 '+String(review.revision).padStart(3,'0'),size&&size+' mm',
    review.minMotorMm&&'电机路径最窄 '+review.minMotorMm+' mm'].filter(Boolean)
  return '<aside class="revision-review" data-state="'+esc(review.status)+'">'+
    '<div><b>'+heading+'</b><small>'+esc(facts.join(' · '))+'</small></div>'+
    '<div class="review-badges"><span>原生检查'+(review.native?'通过':'未通过')+'</span>'+
    '<span>'+(review.status==='matched'?'待生产复核':'仅供预审')+'</span></div>'+
    review.issues.map(issue=>'<p>'+esc(issue)+'</p>').join('')+
    (stale?'<p>可继续看板或导出诊断清单。请从已校验的原理图重新布局并核对。</p>':'')+
    '</aside>'
}
export function reviewOptions(review){
  return review?.managed?{revision:review.revision,pcbHash:review.pcbHash}:{}
}
