import {createHash} from 'node:crypto'

export function electricalBaseline(board){
  const pads=new Map()
  for(const pad of board.pads??[]){
    if(!pad.ref||pad.num==null||pad.num==='')continue
    if(!pads.has(pad.ref))pads.set(pad.ref,{})
    pads.get(pad.ref)[String(pad.num)]=pad.net??''
  }
  return {design:{parts:board.components.map(c=>({ref:c.ref,part:c.value||c.footprint||'原板器件',
    footprint:c.footprint,pins:pads.get(c.ref)??{}}))}}
}

function connections(prepared){
  const rows=new Map()
  const inventory=new Map((prepared?.catalog??[]).map(c=>[c.part,c]))
  for(const p of prepared?.design?.parts??[]){
    const c=inventory.get(p.part)
    rows.set(p.ref,[...new Set([p.part,c?.manufacturerPart,p.footprint,c?.footprint,p.value,c?.value].filter(Boolean))].join(' · '))
    for(const [pin,net] of Object.entries(p.pins))rows.set(p.ref+'.'+pin,net||'未连接')
  }
  return rows
}
export function reviewChanges(identity,previous,next){
  // Raw KiCad source plans carry their parsed PCB instead of a design.parts list.
  if(!previous.design&&previous.board)previous={...previous,...electricalBaseline(previous.board)}
  if(!next.design&&next.board)next={...next,...electricalBaseline(next.board)}
  const before=connections(previous),after=connections(next)
  const diff=[]
  for(const target of new Set([...before.keys(),...after.keys()])){
    if(before.get(target)===after.get(target))continue
    const part=next.plan?.pinReview?.parts?.find(r=>r.ref===target.split('.')[0])
    diff.push({target,before:before.get(target)??'无',after:after.get(target)??'无',
      impact:target.includes('.')?'引脚连接变化':'器件或封装变化',source:part?.source||'需核对器件记录'})
  }
  if(!diff.length&&!next.plan?.pinReview?.needsReview?.length)return
  const hash=createHash('sha256').update(JSON.stringify([identity,previous.design,next.design,diff,next.plan?.pinReview])).digest('hex')
  return {hash,diff}
}
