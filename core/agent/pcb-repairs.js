import {applyComponentMove,applyCopper,applyScopedPatch,applyScopedReroute,sha256} from '../eda/modular-edit.js'
import {parseBoardText} from '../eda/board-loader.js'
import {scoped} from '../eda/erc-drc.js'
import {diffBoards} from '../eda/revision-diff.js'

export const MAX_REPAIR_ROUNDS=3
const MAX_ACTIONS=16
const positive=(value,max)=>Number.isFinite(value)&&value>0&&value<=max
const kinds={
  move:{target:'component',other:'pad',fields:['toward_ref','distance_mm'],valid:p=>positive(p.distance_mm,200)},
  set_width:{target:'net',fields:['width_mm'],valid:p=>positive(p.width_mm,10)},
  add_via:{target:'pad',other:'pad',fields:['to_ref','width_mm'],valid:p=>p.width_mm===undefined||positive(p.width_mm,10)},
  reroute_net:{target:'net',fields:['width_mm','layer'],valid:p=>(p.width_mm===undefined||positive(p.width_mm,10))&&
    (p.layer===undefined||['TOP','BOTTOM'].includes(p.layer))}
}
const padKey=p=>[p.ref,String(p.num)]

function fits(object,region){
  if(!region)return true
  const points='x1' in object?[[object.x1,object.y1],[object.x2,object.y2]]:[[object.x,object.y]]
  return points.every(([x,y])=>x>=region.x1&&x<=region.x2&&y>=region.y1&&y<=region.y2)
}
function touchedCopper(diff){
  return [...diff.addedTracks,...diff.removedTracks,...diff.changedTracks.flatMap(change=>[change.from,change.to]),
    ...diff.addedVias,...diff.removedVias]
}
export class RejectedPlan extends Error{
  constructor(code,target,message){super(message);this.code=code;this.target=target}
}

export function parseRepairs(actions,tokens){
  if(!Array.isArray(actions)||!actions.length||actions.length>MAX_ACTIONS)
    throw new RejectedPlan('INVALID_PLAN','PCB','提供 1 至 16 条结构化指令')
  return actions.map(action=>{
    const spec=action&&Object.hasOwn(kinds,action.op)&&kinds[action.op]
    if(!spec||Object.keys(action).some(k=>!['op','target_ref',...spec.fields].includes(k))||!spec.valid(action))
      throw new RejectedPlan('INVALID_PLAN','PCB','检查指令类型和数值参数')
    const target=tokens.get(action.target_ref)
    const other=spec.other?tokens.get(action.toward_ref??action.to_ref):undefined
    if(target?.kind!==spec.target||spec.other&&other?.kind!==spec.other)
      throw new RejectedPlan('INVALID_SCOPE','PCB','目标需由本任务的 pcb_inspect 返回')
    return {action,target,other}
  })
}

function findPad(board,token,accept){
  const candidates=board.pads.map((pad,index)=>({pad,index})).filter(({pad})=>accept(pad)&&
    JSON.stringify(padKey(pad))===JSON.stringify(token.value))
  if(candidates.length!==1)throw new RejectedPlan('INVALID_SCOPE',token.label,'目标须是作用域内的唯一焊盘')
  return candidates[0]
}

export async function executeRepairs(source,actions,scope,signal){
  let {text,name}=source,board=source.board,changed=0
  for(const {action,target,other} of actions){
    signal?.throwIfAborted()
    const accept=scoped(board,scope)
    const opts={scope,signal,name,expectedHash:sha256(text)}
    let patch
    try{
      if(action.op==='set_width')patch=await applyScopedPatch(text,{net:target.value,widthMm:action.width_mm},opts)
      if(action.op==='reroute_net'){
        const params={net:target.value,widthMm:action.width_mm,layer:action.layer}
        patch=await applyScopedReroute(text,params,opts)
      }
      if(action.op==='move'){
        const part=board.components.find(p=>p.ref===target.value)
        const {pad}=findPad(board,other,accept)
        if(!part||!fits(part,scope.bboxMm))throw new RejectedPlan('INVALID_SCOPE',target.label,'器件不在当前作用域')
        const lands=board.pads.filter(p=>p.ref===part.ref&&accept(p)&&p.net===pad.net&&p.net)
        const nearest=lands.sort((a,b)=>Math.hypot(a.x-pad.x,a.y-pad.y)-Math.hypot(b.x-pad.x,b.y-pad.y))[0]
        if(!nearest)throw new RejectedPlan('INVALID_SCOPE',target.label,'移动需指向作用域内的同网焊盘')
        const x=pad.x-nearest.x,y=pad.y-nearest.y,length=Math.hypot(x,y)
        if(length<=action.distance_mm)throw new RejectedPlan('INVALID_PLAN',target.label,'移动距离必须小于当前焊盘间距')
        const fraction=action.distance_mm/length
        patch=await applyComponentMove(text,{ref:part.ref,dxMm:x*fraction,dyMm:y*fraction},{...opts,follow:true})
      }
      if(action.op==='add_via'){
        const a=findPad(board,target,accept),b=findPad(board,other,accept)
        if(!a.pad.net||a.pad.net!==b.pad.net||a.pad.layer===b.pad.layer||
          ![a.pad.layer,b.pad.layer].every(layer=>['TOP','BOTTOM'].includes(layer)))
          throw new RejectedPlan('INVALID_PLAN',target.label,'换层过孔需要两个同网、分属顶底层的焊盘')
        const via={x:(a.pad.x+b.pad.x)/2,y:(a.pad.y+b.pad.y)/2}
        patch=await applyCopper(text,{kind:'wire',index:a.index,to:b.index,via,width:action.width_mm},opts)
      }
    }catch(error){
      signal?.throwIfAborted()
      if(error instanceof RejectedPlan)throw error
      throw new RejectedPlan('EDIT_REJECTED',target.label,'现有编辑预检拒绝该操作，核对锁定、间距和走线范围')
    }
    const after=parseBoardText(patch.text,name)
    const changes=diffBoards(board,after)
    if(touchedCopper(changes).some(p=>!accept(p)||!fits(p,scope.bboxMm)))
      throw new RejectedPlan('INVALID_SCOPE',target.label,'变更触及作用域外的铜箔')
    text=patch.text;changed+=patch.changed;board=after
  }
  return {text,changed}
}
