// Small, local raster previews only. No raw PCB data or path in the browser cache.
const cacheKey = 'circuilab.projectThumbs.v1'
function previews(){
  try {
    const rows = JSON.parse(localStorage.getItem(cacheKey) || '[]')
    return Array.isArray(rows) ? rows.slice(0, 24) : []
  } catch { return [] }
}

export function rememberPreview(board, revision){
  if (!board.projectId || !board.width || !board.height) return
  try {
    const canvas = document.createElement('canvas')
    canvas.width = 144
    canvas.height = 88
    const c = canvas.getContext('2d')
    const scale = Math.min(132/board.width, 76/board.height)
    c.translate(72,44)
    c.scale(scale, scale)
    c.translate(-board.width/2,-board.height/2)
    c.beginPath()
    for (const line of board.outline) {
      if (!line.length) continue
      c.moveTo(...line[0])
      for (const point of line.slice(1)) c.lineTo(...point)
    }
    c.fillStyle = '#164747'
    c.strokeStyle = '#509b92'
    c.lineWidth = 1/scale
    c.fill('evenodd')
    c.stroke()
    for (const t of board.tracks.slice(0, 1500)) {
      c.strokeStyle = t.layer === 'TOP' ? '#ed9162' : '#5b93e0'
      c.lineWidth = Math.max(t.width, 1/scale)
      c.beginPath()
      c.moveTo(t.x1,t.y1)
      c.lineTo(t.x2,t.y2)
      c.stroke()
    }
    for (const item of board.components.slice(0, 500)) {
      c.save()
      c.translate(item.x,item.y)
      c.rotate((item.angle || 0)*Math.PI/180)
      c.fillStyle = '#131e2f'
      c.fillRect(-item.w/2,-item.h/2,item.w,item.h)
      c.restore()
    }
    c.fillStyle = '#f6cc72'
    for (const p of board.pads.slice(0, 1600)) {
      const w = Math.max(p.w, 1.6/scale), h = Math.max(p.h, 1.6/scale)
      c.fillRect(p.x-w/2,p.y-h/2,w,h)
    }
    const id = board.projectId
    const row = {id, revision:revision?.revision ?? 0, timestamp:revision?.timestamp, image:canvas.toDataURL()}
    localStorage.setItem(cacheKey, JSON.stringify([row,...previews().filter(r=>r?.id!==id)].slice(0,24)))
  } catch { /* Storage limits must never block opening a board. */ }
}

// Decode directly into canvas. The app's self-only CSP intentionally disallows data: images.
async function paintThumb(button, png){
  const canvas=button.querySelector('canvas')
  const fallback=button.querySelector('.thumb-missing')
  if(canvas.preview===png)return
  canvas.preview=png
  canvas.hidden=true
  fallback.hidden=false
  if(!png || png.length>100000 || !/^data:image\/png;base64,iVBORw0KGgo[A-Za-z0-9+/=]+$/.test(png))return
  try{
    const bytes=Uint8Array.from(atob(png.split(',')[1]),c=>c.charCodeAt(0))
    const size=new DataView(bytes.buffer)
    if(size.getUint32(16)!==144||size.getUint32(20)!==88)return
    const bitmap=await createImageBitmap(new Blob([bytes],{type:'image/png'}))
    if(canvas.preview===png){
      canvas.getContext('2d').drawImage(bitmap,0,0)
      canvas.hidden=false
      fallback.hidden=true
    }
    bitmap.close()
  }catch{ /* Corrupt cache entries fall back to a chip icon. */ }
}

export function updateRecent(root, jobs, labels){
  const cache = previews()
  for (const button of root.querySelectorAll('[data-recent],.home-job[data-board]')) {
    const id = button.dataset.recent || button.dataset.board
    const task = jobs.find(t=>button.dataset.jump ? t.id===button.dataset.jump : t.projectId===id)
    const preview = cache.find(p=>p?.id===id)
    const newer = jobs.find(t=>t.projectId===id && t.status==='completed' && t.result?.artifact && t.revision>(preview?.revision??-1))
    const state = button.querySelector('.project-state')
    state.textContent = labels[task?.status] || '已打开'
    state.dataset.status = task?.status || ''
    const time = button.querySelector('time')
    const date = new Date((newer ? newer.ended : preview?.timestamp) ?? (button.dataset.board ? task?.ended : undefined))
    if (Number.isFinite(+date)) {
      time.dateTime = date.toISOString()
      time.textContent = date.toLocaleString('zh-CN',{year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hour12:false})
    } else {
      time.removeAttribute('datetime')
      time.textContent = '时间未知'
    }
    paintThumb(button, newer ? null : preview?.image)
  }
}

// Restrict counts to the board revision on screen. A failed task may have no native evidence.
export function checkCounts(board, verification, tasks){
  const revision=board?.revision??0
  const native=verification?.native
  const report=board?.projectId && tasks.find(t=>t.projectId===board.projectId && t.revision===revision &&
    t.status==='completed' && t.result?.report)?.result.report
  const evidence=native?.status==='invalidated'||report?.available===false ? {} :
    native?.status==='passed'||native?.status==='failed' ? {...report,...native} : report || {}
  return [['ERC',evidence.ercErrorCount],['DRC',evidence.drcCount],['未连接',evidence.ratlineCount]]
    .map(([label,n])=>[label,Number.isSafeInteger(n)&&n>=0?n:null])
}

// Route frames carry a net name even when the scheduler coalesces granular steps.
export function splitRouting(timeline, task, activeNet){
  return timeline.flatMap(row=>{
    if(row.label!=='布局布线')return [row]
    const done=row.state==='is-done'
    const routed=done||Boolean(activeNet)||Boolean(task.routingSeal)
    const placed=routed||Boolean(task.placement?.selected)||Boolean(task.layoutSeal)
    const current=row.state==='is-current'
    return [
      {label:'器件布局',state:placed?'is-done':row.state},
      {label:'逐网布线',state:done?'is-done':current&&placed&&!task.layoutSeal?'is-current':''}
    ]
  })
}
