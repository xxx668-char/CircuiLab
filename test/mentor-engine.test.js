import test from 'node:test'
import assert from 'node:assert/strict'
import {inspectMentor,previewMentor} from '../core/eda/mentor-engine.js'
import {parseBoardText} from '../core/eda/board-loader.js'
import {checkBoardInvariants} from '../core/eda/invariants.js'
import {clearance} from '../web/js/geometry.js'

// Synthetic local geometry fixtures, deliberately not native EDA acceptance.
const mm=n=>n/.0254
const ids={VDD:1,GND:2,A:3,B:4}
const line=(x1,y1,x2,y2,net='A',options={})=>({x1,y1,x2,y2,net,width:.2,...options})
const pcb=(name,{tracks=[],components=[],vias=[],keepout}={})=>{
  const ki=name.endsWith('kicad_pcb'),rows=[]
  function record(type,id,data){rows.push(JSON.stringify({type,id,ticket:rows.length+1})+'||'+JSON.stringify(data)+'|')}
  const layer=i=>i===2?'B.Cu':i===15?'In1.Cu':'F.Cu'
  const lock=o=>o.locked?' (locked yes)':''
  if(ki){
    rows.push('(kicad_pcb (version 20221018) (generator circuilab)',
      '(layers (0 "F.Cu" signal) (31 "B.Cu" signal))',
      '(gr_rect (start 0 0) (end 30 18) (layer "Edge.Cuts"))')
    for(const [net,id] of Object.entries(ids))rows.push('(net '+id+' "'+net+'")')
  }else{
    for(const c of components){
      record('DOCHEAD','h'+c.ref,{docType:'FOOTPRINT',uuid:'fp'+c.ref})
      c.pads.forEach(({x,y},i)=>record('PAD','pad'+c.ref+i,{num:String(i+1),centerX:mm(x),centerY:mm(-y),width:mm(.5),height:mm(.5)}))
    }
    record('DOCHEAD','pcb',{docType:'PCB',uuid:'board'})
    record('POLY','edge',{layerId:11,path:['R',0,0,mm(30),mm(18)]})
    if(keepout)record('REGION','keepout',{regionType:'PROHIBIT',layerId:1,prohibitType:['COPPER'],path:[keepout.map(v=>v==='L'?v:mm(v))]})
  }
  for(const c of components){
    if(ki){
      rows.push('(footprint "case" (layer "F.Cu") (at '+c.x+' '+c.y+')'+lock(c)+
        ' (property "Reference" "'+c.ref+'")(property "Value" "'+c.value+'")')
      c.pads.forEach(({x,y,net},i)=>rows.push('(pad "'+(i+1)+'" smd rect (at '+x+' '+y+')(size .5 .5)(layers "F.Cu")(net '+ids[net]+'))'))
      rows.push(')')
    }else{
      record('COMPONENT',c.ref,{layerId:1,x:mm(c.x),y:mm(-c.y),locked:!!c.locked,attrs:{Footprint:'fp'+c.ref,Value:c.value,Designator:c.ref}})
      c.pads.forEach(({net},i)=>record('PAD_NET',JSON.stringify(['PAD_NET',c.ref,String(i+1)]),{padNet:net}))
    }
  }
  tracks.forEach((t,i)=>{
    if(ki)rows.push('(segment (start '+t.x1+' '+t.y1+')(end '+t.x2+' '+t.y2+')(width '+t.width+')(layer "'+layer(t.layer)+'")(net '+ids[t.net]+')'+lock(t)+')')
    else record('LINE','t'+i,{startX:mm(t.x1),startY:mm(-t.y1),endX:mm(t.x2),endY:mm(-t.y2),netName:t.net,width:mm(t.width),layerId:t.layer||1,locked:!!t.locked})
  })
  vias.forEach((v,i)=>{
    if(ki)rows.push('(via (at '+v.x+' '+v.y+')(size '+v.w+')(drill '+v.drill+')(layers "F.Cu" "B.Cu")(net '+ids[v.net]+')'+lock(v)+')')
    else record('VIA','v'+i,{centerX:mm(v.x),centerY:mm(-v.y),viaDiameter:mm(v.w),holeDiameter:mm(v.drill),netName:v.net,locked:!!v.locked})
  })
  if(ki)rows.push(')')
  return rows.join('\n')
}
function parts(kind){
  const close=kind==='collision',x=close?8:13
  const components=[
    {ref:'C1',x,y:8,value:'100nF',pads:[{x:-.7,y:0,net:'VDD'},{x:.7,y:0,net:'GND'}]},
    {ref:'U1',x:close?8:5,y:close?8.9:8,value:'IC',pads:[{x:0,y:0,net:'VDD'}]}
  ]
  const tracks=[line(5,8,x-.7,8,'VDD'),line(x+.7,8,21,8,'GND')]
  return {components,tracks}
}
function layout(kind){
  switch(kind){
    case 'width':return {tracks:[line(2,5,6,5,'A',{width:.1}),line(6,5,10,5),line(10,5,15,5,'A',{width:.3,locked:true})]}
    case 'clearance':return {tracks:[line(3,4,12,4),line(6,4.27,9,4.27,'B',{locked:true})]}
    case 'edge':return {tracks:[line(3,.18,12,.18),line(3,.18,3,3),line(12,.18,12,3)]}
    case 'reroute':return {tracks:[line(3,5,12,7)]}
    case 'via':return {tracks:[line(3,5,6,5),line(6,5,9,5,'A',{layer:2})],vias:[{x:6,y:5,w:.42,drill:.3,net:'A'}]}
    default:return parts(kind)
  }
}
function find(text,name,kind){
  const result=inspectMentor(text,name).findings.find(f=>f.kind===kind)
  assert.ok(result,'missing '+kind)
  return result
}
test('KiCad • moved pads and body cannot cross a slot even when their traces fit',async()=>{
  const name='slot.kicad_pcb'
  // In this fixture the VDD trace at y=8 clears the slot while the candidate body does not.
  const base=pcb(name,parts('decoupling'))
  const text=base.slice(0,-1)+'(gr_rect (start 1 8.44) (end 10.5 13) (layer "Edge.Cuts"))'+
    '(gr_rect (start 1 3) (end 10.5 7.56) (layer "Edge.Cuts")))'
  await assert.rejects(previewMentor(text,name,find(text,name,'decoupling').id))
})
const close=(a,b)=>assert.ok(Math.abs(a-b)<1e-6,a+' vs '+b)
for(const name of ['mentor.kicad_pcb','mentor.epcb2']){
  for(const kind of ['width','clearance','edge','via','collision','decoupling','reroute']){
    test(name+' · '+kind+' · preview preserves anchors and removes the target warning',async()=>{
      const text=pcb(name,layout(kind)),issue=find(text,name,kind)
      assert.ok(issue.repairable,issue.blockedReason)
      const result=await previewMentor(text,name,issue.id)
      assert.notEqual(text,result.text)
      assert.ok(result.changes.length)
      const next=inspectMentor(result.text,name).findings
      assert.ok(!next.some(f=>f.kind===kind),JSON.stringify(next))
      const before=parseBoardText(text,name),after=parseBoardText(result.text,name)
      assert.ok(checkBoardInvariants(before,after).ok)
      if(kind==='width'){
        close(after.tracks[0].width,.15)
        assert.deepEqual(before.tracks.slice(1),after.tracks.slice(1))
        assert.equal(result.changes.length,1)
      }else if(kind==='via'){
        close(after.vias[0].w,.56)
        close(after.vias[0].drill,.3)
        assert.deepEqual(before.tracks,after.tracks)
      }else if(kind==='clearance'){
        const locked=after.tracks.find(t=>t.locked)
        assert.ok(locked)
        for(const t of after.tracks.filter(t=>!t.locked))assert.ok(clearance(t,locked)>=.127-1e-7)
      }else if(kind==='edge'){
        assert.equal(result.changes.length,3)
        for(const x of [3,12])assert.ok(after.tracks.some(t=>Math.abs(t.x2-x)<1e-6&&Math.abs(t.y2-3)<1e-6))
      }else if(kind==='reroute'){
        assert.equal(after.tracks.length,2)
        close(after.tracks[0].x1,3);close(after.tracks[1].x2,12)
        close(after.tracks[0].y1,5);close(after.tracks[1].y2,7)
      }else{
        assert.deepEqual(before.components[1],after.components[1])
        assert.notDeepEqual(before.components[0],after.components[0])
        for(const pad of after.pads.filter(p=>p.ref==='C1'))
          assert.ok(after.tracks.some(t=>t.net===pad.net&&Math.hypot(t.x1-pad.x,t.y1-pad.y)<1e-6||
            t.net===pad.net&&Math.hypot(t.x2-pad.x,t.y2-pad.y)<1e-6))
      }
    })
    test(name+' · '+kind+' · rejects a locked target or locked continuation',async()=>{
      const input=layout(kind)
      if(kind==='edge')input.tracks[1].locked=true
      else if(kind==='via')input.vias[0].locked=true
      else input.tracks[0].locked=true
      const text=pcb(name,input),issue=find(text,name,kind)
      await assert.rejects(previewMentor(text,name,issue.id),/锁定/)
    })
  }
  for(const mode of ['offset','inner']){
    test(name+' · refuses '+mode+' attachment on bypass capacitor',async()=>{
      const input=parts('decoupling')
      if(mode==='offset')input.tracks[0].x2-=.1
      else input.tracks[0].layer=15
      const text=pcb(name,input),issue=find(text,name,'decoupling')
      await assert.rejects(previewMentor(text,name,issue.id),/偏心|端点|内层/)
    })
  }
  test(name+' · refuses to disconnect a tee at the conflict',async()=>{
    const input=layout('clearance')
    input.tracks.push(line(7.5,4,7.5,3.99,'A',{locked:true}))
    input.tracks[1].y1=input.tracks[1].y2=4.08
    const text=pcb(name,input)
    await assert.rejects(previewMentor(text,name,find(text,name,'clearance').id))
  })
  test(name+' · width preview cannot modify a crowded endpoint',async()=>{
    const input=layout('width')
    input.tracks.push(line(2,5.27,4,5.27,'B'))
    const text=pcb(name,input)
    await assert.rejects(previewMentor(text,name,find(text,name,'width').id),/铜距/)
  })
  test(name+' · stale issue ID never authorizes a fresh edit',async()=>{
    const text=pcb(name,layout('width'))
    await assert.rejects(previewMentor(text+'\n',name,find(text,name,'width').id),/失效/)
  })
  test(name+' · widening can detour when adjacent trace stays locked',async()=>{
    const input=layout('width')
    input.tracks.push(line(3,5.29,5,5.29,'B',{locked:true}))
    const text=pcb(name,input)
    const result=await previewMentor(text,name,find(text,name,'width').id)
    assert.equal(result.changes.length,1)
    const board=parseBoardText(result.text,name),locked=board.tracks.find(t=>t.net==='B')
    assert.ok(board.tracks.length>input.tracks.length)
    for(const t of board.tracks.filter(t=>t.net==='A')){
      assert.ok(t.width>=.15-1e-7)
      assert.ok(clearance(t,locked)>.127-1e-7)
    }
  })
  test(name+' · moving a via follows both connections without changing its drill',async()=>{
    const input=layout('via')
    input.vias[0].w=.6
    input.tracks.push(line(5.8,5.46,6.2,5.46,'B',{locked:true}))
    const text=pcb(name,input)
    const result=await previewMentor(text,name,find(text,name,'via').id)
    assert.equal(result.changes.length,3)
    const board=parseBoardText(result.text,name),v=board.vias[0]
    close(v.w,.6);close(v.drill,.3)
    assert.ok(Math.hypot(v.x-6,v.y-5)>.05)
    for(const layer of ['TOP','BOTTOM'])assert.ok(board.tracks.some(t=>t.layer===layer&&t.net==='A'&&
      Math.min(Math.hypot(t.x1-v.x,t.y1-v.y),Math.hypot(t.x2-v.x,t.y2-v.y))<1e-6))
    assert.ok(!inspectMentor(result.text,name).findings.some(f=>f.kind==='via'))
  })
  test(name+' · vias below minimum drill cannot be repaired by resizing annular rings',async()=>{
    const input=layout('via')
    input.vias[0].drill=.1
    const text=pcb(name,input)
    await assert.rejects(previewMentor(text,name,find(text,name,'via').id),/孔径/)
  })
  test(name+' · an ambiguous power pin requires manual selection',async()=>{
    const input=parts('decoupling')
    input.components.push({...input.components[1],ref:'U2',y:15})
    const text=pcb(name,input)
    await assert.rejects(previewMentor(text,name,find(text,name,'decoupling').id),/多个/)
  })
}
test('mentor.epcb2 · recognize DEVICE capacitance without overriding an instance value',async()=>{
  const name='board.epcb2'
  const make=value=>{
    const example=parts('decoupling')
    example.components[0].value=value
    const board=pcb(name,example).replace('"Footprint":"fpC1"','"Footprint":"fpC1","Device":"partC"')
    return '{"type":"DOCHEAD"}||{"docType":"DEVICE","uuid":"partC"}|\n'+
      '{"type":"META"}||{"attributes":{"Value":"100nF"}}|\n'+board
  }
  const text=make(undefined),issue=find(text,name,'decoupling')
  assert.equal(issue.repairable,true)
  assert.ok((await previewMentor(text,name,issue.id)).changes.length>1)
  for(const value of ['10uF',100,'']){
    assert.equal(find(make(value),name,'decoupling').repairable,false)
  }
})
test('mentor.epcb2 · allow mil rounding at pad centers but reject offset wire ends',async()=>{
  const name='board.epcb2'
  for(const offset of [.0000381,.00006,.003]){
    const example=parts('decoupling')
    example.tracks[0].x2+=offset
    const text=pcb(name,example)
    const result=previewMentor(text,name,find(text,name,'decoupling').id)
    if(offset<.00005)assert.ok((await result).changes.length>1)
    else await assert.rejects(result,/偏心/)
  }
})
test('mentor.epcb2 · preserve keepout bounds while permitting repairs outside',async()=>{
  const name='board.epcb2',input=layout('width')
  input.keepout=[3,-6,'L',3,-4,5,-4,5,-6,3,-6]
  const text=pcb(name,input)
  await assert.rejects(previewMentor(text,name,find(text,name,'width').id),/禁布/)
  input.keepout=[18,-6,'L',18,-4,20,-4,20,-6,18,-6]
  const moved=pcb(name,input)
  const result=await previewMentor(moved,name,find(moved,name,'width').id)
  assert.equal(result.changes.length,1)
  assert.ok(result.text.includes(moved.split('\n').find(line=>line.includes('"REGION"'))))
})
