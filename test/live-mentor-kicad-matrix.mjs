// Host-only acceptance: KICAD_CLI_PATH must identify a real KiCad CLI.
// Each small, routed board starts as text in a throwaway project. No user board
// or model request is involved. Native findings and heuristic advice stay separate.
import fs from 'node:fs'
import path from 'node:path'
import assert from 'node:assert/strict'
import {startServer} from '../server/index.js'
import {safeCleanup} from '../core/runtime/project-store.js'
import {sha256} from '../core/eda/modular-edit.js'
import {parseKicad} from '../core/eda/board-loader.js'
import {inspectMentor} from '../core/eda/mentor-engine.js'
import {kicadStatus,runKicadDrc} from '../core/eda/kicad-bridge.js'
import {clearance} from '../web/js/geometry.js'

const rules={min_track_width:.127,min_clearance:.127,min_via_annular_width:.13,min_copper_edge_clearance:.30}
const project=JSON.stringify({board:{design_settings:{rules}},meta:{version:1}})
const conditions={
  width:'track_width',clearance:'clearance',edge:'copper_edge_clearance',via:'annular_width',
  viaShift:'clearance',collision:'courtyards_overlap',decoupling:null,reroute:'tracks_crossing'
}
const nets=['VDD','GND','A','B']
const id=n=>nets.indexOf(n)+1
const net=n=>'(net '+id(n)+' "'+n+'")'
function fixture(kind){
  const rows=['(kicad_pcb (version 20221018) (generator circuilab) (general (thickness 1.6))',
    '(layers (0 "F.Cu" signal) (31 "B.Cu" signal) (44 "Edge.Cuts" user) (47 "F.CrtYd" user "F.Courtyard"))',
    '(gr_rect (start 0 0)(end 25 16)(stroke (width 0.05)(type default))(fill none)(layer "Edge.Cuts"))',...nets.map(net)]
  let points=0
  function footprint(ref,value,x,y,pads,side='F',court=false){
    rows.push('(footprint "'+value+'" (layer "'+side+'.Cu") (at '+x+' '+y+')',
      '(fp_text reference "'+ref+'" (at 0 -1.5)(layer "'+side+'.SilkS") hide (effects(font(size 1 1)(thickness .15))))',
      '(fp_text value "'+value+'" (at 0 1.5)(layer "'+side+'.Fab") hide (effects(font(size 1 1)(thickness .15))))')
    if(court)rows.push('(fp_rect (start -1.1 -0.5)(end 1.1 0.5)(layer "F.CrtYd")(width .05)(fill none))')
    pads.forEach(([x,y,n],i)=>rows.push('(pad "'+(i+1)+'" smd rect (at '+x+' '+y+')(size .6 .6)(layers "'+side+'.Cu" "'+side+'.Mask")'+net(n)+')'))
    rows.push(')')
  }
  const tp=(x,y,n='A',side)=>footprint('TP'+ ++points,'TP',x,y,[[0,0,n]],side)
  function line(x1,y1,x2,y2,n='A',side='F',locked=false,width=.2){
    rows.push('(segment (start '+x1+' '+y1+')(end '+x2+' '+y2+')(width '+width+')(layer "'+side+'.Cu")(net '+id(n)+')'+(locked?' (locked yes)':'')+')')
  }
  if(kind==='width'){
    tp(3,5);tp(20,5)
    line(3,5,8,5,'A','F',false,.1)
    line(8,5,15,5)
    line(15,5,20,5,'A','F',true,.25)
  }else if(kind==='edge'){
    tp(3,5);tp(20,5)
    line(3,.18,20,.18)
    line(3,.18,3,5)
    line(20,.18,20,5)
  }else if(kind==='clearance'||kind==='reroute'){
    tp(3,5);tp(20,5)
    line(3,5,20,5)
    if(kind==='clearance'){
      tp(8,8,'B');tp(14,8,'B')
      line(8,5.27,14,5.27,'B','F',true)
      line(8,5.27,8,8,'B','F',true)
      line(14,5.27,14,8,'B','F',true)
    }else{
      tp(10,4,'B');tp(10,6,'B')
      line(10,4,10,6,'B','F',true)
    }
  }else if(kind==='via'||kind==='viaShift'){
    tp(3,5);tp(20,5,'A','B')
    line(3,5,10,5);line(10,5,20,5,'A','B')
    rows.push('(via (at 10 5)(size '+(kind==='via' ? .42 : .6)+')(drill .3)(layers "F.Cu" "B.Cu")(net 3))')
    if(kind==='viaShift'){
      tp(7,5.48,'B','B');tp(13,5.48,'B','B')
      line(7,5.48,13,5.48,'B','B',true)
    }
  }else if(kind==='collision'){
    footprint('R1','10k',10,8,[[-.7,0,'A'],[.7,0,'B']],'F',true)
    footprint('R2','1k',10,8.9,[[-.7,0,'VDD'],[.7,0,'GND']],'F',true)
    for(const [y,a,b,left,right] of [[8,'A','B',3,20],[8.9,'VDD','GND',5,18]]){
      tp(left,y,a);tp(right,y,b)
      line(left,y,9.3,y,a);line(10.7,y,right,y,b)
    }
  }else if(kind==='decoupling'){
    footprint('C1','100nF',14,8,[[-.7,0,'VDD'],[.7,0,'GND']])
    footprint('U1','IC',6,9,[[0,-1,'VDD'],[0,1,'GND']])
    line(6,8,13.3,8,'VDD')
    line(14.7,8,20,8,'GND');line(20,8,20,10,'GND');line(20,10,6,10,'GND')
  }
  return rows.join('\n')+'\n)'
}
// Measure the parsed copper and footprints, independently of the repair preview.
// Each measure is specific to these unrotated fixture geometries.
function measure(kind,b){
  const [via]=b.vias
  const [a,z]=b.components
  const t=b.tracks
  if(kind==='width')return t[0].width
  if(kind==='edge')return Math.min(...t.map(p=>Math.min(p.y1,p.y2)-p.width/2))
  if(kind==='via')return (via.w-via.drill)/2
  if(kind==='viaShift')return clearance(t.find(p=>p.locked),via)
  if(kind==='collision')return Math.max(0,(a.h+z.h)/2-Math.abs(a.y-z.y))
  if(kind==='decoupling'){
    const [cap,chip]=b.pads.filter(p=>p.net==='VDD')
    return Math.hypot(cap.x-chip.x,cap.y-chip.y)
  }
  return Math.min(...t.filter(p=>p.net==='A').flatMap(p=>t.filter(q=>q.net==='B').map(q=>clearance(p,q))))
}

assert.ok(kicadStatus().available,'KiCad CLI missing')
fs.mkdirSync('tmp',{recursive:true})
const dir=fs.mkdtempSync(path.resolve('tmp/mentor-ki-matrix-'))
const options={dataDir:path.join(dir,'data'),projectsRoot:path.join(dir,'projects'),headless:true}
const digest=f=>sha256(fs.readFileSync(f))
let runtime
async function post(route,body){
  const res=await fetch(runtime.url+'/api/'+route,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)})
  const data=await res.json()
  assert.ok(res.ok,data.error)
  return data
}
async function stop(){
  if(!runtime)return
  runtime.server.closeAllConnections()
  await new Promise(resolve=>runtime.server.close(resolve))
  runtime=null
}
async function exercise(kind){
  const input=fixture(kind),file=path.join(dir,kind+'.kicad_pcb'),pro=path.join(dir,kind+'.kicad_pro')
  fs.writeFileSync(file,input)
  fs.writeFileSync(pro,project)
  const before=await runKicadDrc(file)
  assert.equal(before.ratlineCount,0)
  if(conditions[kind])assert.ok(before.groups.some(g=>g.name===conditions[kind]),JSON.stringify(before))
  else assert.equal(before.drcCount,0,'decoupling is a local recommendation only')
  const {projectId}=await post('boards/open',{path:file})
  const mentor=(op,args)=>post('mentor/'+op,{projectId,...args})
  const scan=await mentor('inspect')
  const finding=scan.findings.find(f=>f.kind===(kind==='viaShift'?'via':kind)&&f.repairable)
  assert.ok(finding,JSON.stringify(scan.findings))
  const preview=await mentor('preview',{sourceHash:scan.sourceHash,findingId:finding.id})
  const saved=await mentor('apply',{previewId:preview.previewId})
  const ref={revisionId:saved.revisionId}
  assert.equal(saved.status,'pending')
  assert.deepEqual(saved.changes,preview.changes)
  const candidate=fs.readFileSync(saved.file,'utf8')
  assert.notEqual(candidate,input)
  const original=parseKicad(input),fixed=parseKicad(candidate)
  const locks=b=>b.tracks.filter(t=>t.locked).map(({index,...t})=>t)
  assert.deepEqual(locks(fixed),locks(original))
  assert.deepEqual(fixed.nets,original.nets)
  assert.deepEqual(fixed.layers,original.layers)
  const pins=b=>b.pads.map(p=>[p.ref,p.num,p.layer,p.net])
  assert.deepEqual(pins(fixed),pins(original))
  assert.deepEqual(inspectMentor(candidate,file,{rules}).findings,[])
  const beforeMm=+measure(kind,original).toFixed(6),afterMm=+measure(kind,fixed).toFixed(6)
  assert.equal(beforeMm,finding.actual)
  if(kind==='collision'||kind==='decoupling')assert.ok(afterMm<=finding.required&&afterMm<beforeMm)
  else assert.ok(afterMm>=finding.required&&afterMm>beforeMm)
  if(kind==='via'||kind==='viaShift')assert.equal(fixed.vias[0].drill,original.vias[0].drill)
  if(kind==='viaShift')assert.equal(fixed.vias[0].w,original.vias[0].w)
  if(kind==='width')assert.deepEqual(fixed.tracks.slice(1),original.tracks.slice(1))
  if(kind==='collision'||kind==='decoupling')assert.deepEqual(fixed.components.slice(1),original.components.slice(1))
  else assert.deepEqual(fixed.components,original.components)
  await stop()
  runtime=await startServer(options)
  const reopened=(await mentor('inspect')).revisions[0]
  assert.equal(reopened.revisionId,saved.revisionId)
  assert.equal(reopened.status,'pending')
  const result=await mentor('verify',ref)
  if(result.status!=='passed')console.error(JSON.stringify(await runKicadDrc(saved.file)))
  assert.equal(result.status,'passed',JSON.stringify(result.native))
  const report=await mentor('report',ref)
  const n=report.native
  assert.equal(n.pcbHash,sha256(candidate))
  assert.equal(n.readback,true)
  assert.equal(n.drcCount,0)
  assert.equal(n.unconnected,0)
  assert.equal(n.erc,'not_run')
  assert.equal(report.manufacturing,'not_run')
  assert.equal(report.hardware,'not_run')
  assert.equal(n.rules,'kicad_pro')
  assert.equal(n.minWidthMm,rules.min_track_width)
  assert.equal(n.minClearanceMm,rules.min_clearance)
  assert.equal(report.sourceHash,sha256(input))
  assert.equal(digest(saved.file),sha256(candidate))
  assert.equal(digest(path.join(saved.directory,'source.kicad_pro')),sha256(project))
  assert.equal((await mentor('undo',ref)).status,'undone')
  assert.equal(digest(saved.file),sha256(input))
  assert.equal(digest(file),sha256(input))
  assert.equal(digest(pro),sha256(project))
  console.log(JSON.stringify({test:'mentor-kicad',kind,sourceHash:sha256(input),before:before.groups,initialDrc:before.drcCount,initialUnconnected:before.ratlineCount,
    beforeMm,afterMm,requiredMm:finding.required,changes:saved.changes,...n,restarted:true,undo:true,sourceUnchanged:true}))
}
try{
  runtime=await startServer(options)
  let failed=0
  for(const kind of Object.keys(conditions)){
    try{await exercise(kind)}
    catch(e){console.error(kind,e);failed++}
  }
  assert.equal(failed,0,'KiCad native repair cases failed')
}finally{await stop();safeCleanup(dir)}
