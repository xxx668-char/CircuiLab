import {importedBoard} from './format.js'
import {member} from './native.js'
import {chooseLayout} from './layout-candidates.js'
import {routePolicy} from './router.js'
import {hashRoutingInputs,assertRoutingHashes} from './routing-checkpoint.js'
import {captureEditor,openEditor} from './routing-guidance.js'
import {GuideError} from './route-zone.js'

export function lockPlacement(design,editor,moves){
  const parts=editor?.parts
  if(!parts||!Array.isArray(moves)||!moves.length||moves.length>parts.length)throw new GuideError('没有可用的布局调整')
  const byRef=new Map(parts.map(p=>[p.ref,p]))
  const touched=new Set()
  for(const m of moves){
    const p=byRef.get(m?.ref)
    if(!p||p.locked||p.edge&&(['left','right'].includes(p.edge)?p.x!==m.x:p.y!==m.y)||touched.has(m.ref)||Object.keys(m).some(k=>!['ref','x','y','rotation'].includes(k))||
       ![m.x,m.y,m.rotation].every(Number.isFinite)||Math.abs(m.x)>editor.width/2||Math.abs(m.y)>editor.height/2||
       m.rotation<0||m.rotation>=360||(m.rotation-p.rotation)%90!==0||p.keepRotation&&m.rotation!==p.rotation)
      throw new GuideError('位号受保护、坐标越界或角度无效')
    touched.add(m.ref)
    byRef.set(m.ref,{...p,...m})
  }
  // Freeze the complete reviewed image so a later spacing retry cannot silently reflow it.
  return {...design,width:editor.width,height:editor.height,fixedSize:true,autoFitBoard:false,
    reviewedPlacement:[...touched],reviewedDrive:editor.driveNets,reviewedFanout:editor.driveFanout,parts:design.parts.map(c=>{
      const {x,y,rotation}=byRef.get(c.ref)
      if((c.fixed||c.locked)&&(x!==c.x||y!==c.y||rotation!==(c.rotation??0)))throw new GuideError('原锁定器件已变化')
      return {...c,edge:byRef.get(c.ref).edge,x,y,rotation,fixed:true,autoCoord:false,autoRotation:false,keepRotation:true}
    })}
}

export function checkLocks(design,positions){
  for(const c of design.parts){
    if(!design.reviewedPlacement&&c.userPlacement?.mode!=='lock')continue
    const [x,y,a]=positions[c.ref]??[]
    if(!Number.isFinite(x+y+a)||Math.hypot(x-c.x,y-c.y)>.0001||(a-c.rotation)%360!==0)
      throw new GuideError(c.ref+' 的位置或角度与确认的布局不符')
  }
}

export function planPlacement(cp,revision,guide,transfer){
  if(!revision||revision!==guide.revision)throw new GuideError('布局断点已变化',[],'GUIDE_STALE')
  if(cp.branches?.length||cp.routedPaths.length||cp.routedVias.length||cp.routedNets.length||
    Object.keys(guide).some(k=>!['revision','moves'].includes(k)))throw new GuideError('仅能在布线前确认布局')
  const design=lockPlacement(transfer.prepared.design,cp.editor,guide.moves)
  const inputText=transfer.boardFiles.get(member).toString('utf8')
  const {attempt,repair}=cp.retryParams
  let layout
  try{layout=chooseLayout(importedBoard(inputText,design),design,attempt,repair,{strategy:'balanced'})}
  catch(e){throw new GuideError(e.message)}
  checkLocks(design,layout.pos)
  Object.assign(layout,{driveNets:design.reviewedDrive,driveFanout:design.reviewedFanout,profile:design.profile,diffPairs:design.diffPairs,signalRules:design.signalRules,
    repairAvoid:repair.repairAvoid,priorityNets:repair.priorityNets,clearanceBoostMm:repair.clearanceBoostMm,stitchGnd:design.stitchGnd})
  const {width,height,holes,footprintHoles,layers,pads}=layout
  const hashes=hashRoutingInputs({inputText,pads,rules:{design,repair,layers,width,height,holes,footprintHoles,policy:routePolicy(layout,attempt)}})
  assertRoutingHashes(cp,{inputHash:hashes.inputHash,netlistHash:hashes.netlistHash})
  const next={...cp,...hashes,editor:captureEditor(layout,design),endpoints:[],retryParams:{attempt,repair,strategy:'balanced'}}
  const nets=[...new Set(Object.values(pads).filter(p=>design.reviewedPlacement.includes(p.ref)&&p.net).map(p=>p.net))]
  transfer.prepared={...transfer.prepared,design}
  return {next,preview:{ok:true,board:openEditor(next,revision),nets,message:'布局预检通过 · 交还后锁定整份布局 · '+nets.join('、')}}
}
