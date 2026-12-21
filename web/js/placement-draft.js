// Geometry here is a drag preview only. The server re-places real footprints.
export function placementDraft(board){
  const edits=new Map(),parts=board.parts
  let ref,drag
  const current=p=>edits.get(p.ref)||p
  const selected=()=>parts.find(p=>p.ref===ref)
  const snap=(v,step)=>+(Math.round(v/step)*step).toFixed(4)
  function set(x,y,rotation){edits.set(ref,{ref,x,y,rotation})}
  function move(point,fine){
    if(!drag)return
    const step=fine ? .05 : .25
    const edge=selected().edge
    set(drag.p.x+(['left','right'].includes(edge)?0:snap(point.x-drag.x,step)),
      drag.p.y+(['top','bottom'].includes(edge)?0:snap(point.y-drag.y,step)),drag.p.rotation)
  }
  function pads(){
    return board.pads.map(p=>{
      const t=edits.get(p.ref)
      if(!t)return p
      const origin=parts.find(q=>q.ref===p.ref)
      const angle=(t.rotation-origin.rotation)*Math.PI/180,c=Math.round(Math.cos(angle)),s=Math.round(Math.sin(angle))
      const x=p.x-origin.x,y=p.y-origin.y
      return {...p,x:t.x+c*x-s*y,y:t.y+s*x+c*y,w:s?p.h:p.w,h:s?p.w:p.h}
    })
  }
  return {
    get selected(){return selected()},
    get moves(){return [...edits.values()]},
    get moving(){return !!drag},
    get nets(){return [...new Set(board.pads.filter(p=>(edits.has(p.ref)||p.ref===ref)&&p.net).map(p=>p.net))]},
    get image(){return {...board,pads:pads()}},
    down(point){
      const choices=[...pads(),...parts.map(current)].map(p=>({p,d:Math.hypot(p.x-point.x,p.y-point.y)})).sort((a,b)=>a.d-b.d)
      ref=choices[0]?.d<=Math.max(1.5,10/point.px)?choices[0].p.ref:null
      const p=selected()
      if(p&&!p.locked)drag={...point,p:current(p),before:edits.get(ref)}
      return !!drag
    },
    move,
    end(cancel){
      if(cancel&&drag){if(drag.before)edits.set(ref,drag.before);else edits.delete(ref)}
      drag=null
    },
    lock(rotate=false){
      const p=selected()
      if(!p||p.locked||drag||rotate&&p.keepRotation)return
      const q=current(p)
      set(q.x,q.y,(q.rotation+(rotate?90:0))%360)
    },
    undo(){if(!drag)edits.delete(ref)}
  }
}
