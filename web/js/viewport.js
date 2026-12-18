// Batch input at display refresh rate. Interpolating scale and translation
// together keeps the point beneath the pointer stationary while zooming.
export function camera(surface,draw){
  let actual={x:0,y:0,k:1},target=actual,handle=0,last=0
  const reduce=window.matchMedia('(prefers-reduced-motion: reduce)')
  function paint(now){
    handle=0
    const a=reduce.matches?1:1-Math.exp(-Math.max(1,Math.min(45,now-last))/36)
    last=now
    const {x,y,k}=target
    const delta=Math.max(Math.abs(x-actual.x),Math.abs(y-actual.y),Math.abs(k-actual.k)*1000)
    if(delta<.24||a===1)actual=target
    else{
      actual={x:actual.x+(x-actual.x)*a,y:actual.y+(y-actual.y)*a,k:actual.k+(k-actual.k)*a}
      handle=requestAnimationFrame(paint)
    }
    surface.style.transform='translate3d('+actual.x+'px,'+actual.y+'px,0) scale('+actual.k+')'
    draw(actual.k,actual.x,actual.y)
  }
  return function move(x,y,k,mode='ease'){
    if(!Number.isFinite(x+y+k)||k<=0)return
    target={x,y,k}
    if(mode!=='ease')actual=target
    if(mode==='instant'){
      cancelAnimationFrame(handle);paint(performance.now())
    }else if(!handle){
      last=performance.now()
      handle=requestAnimationFrame(paint)
    }
  }
}
export function wheelFactor(e){
  const pixels=e.deltaY*(e.deltaMode===1?16:e.deltaMode===2?400:1)
  return Math.exp(-Math.max(-.65,Math.min(.65,pixels*(e.ctrlKey ? .006:.0019))))
}
