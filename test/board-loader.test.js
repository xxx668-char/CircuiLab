import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import JSZip from 'jszip'
import {loadBoard,parseEpcb2,parseKicad,createSyntheticLargeBoard} from '../core/eda/board-loader.js'
import {analyzeBoardScope} from '../core/eda/erc-drc.js'
import {buildBoard3DScene} from '../core/eda/enclosure-3d.js'
import {applyScopedPatch,sha256} from '../core/eda/modular-edit.js'
import {selectBox} from '../web/js/geometry.js'
const epcb=[
  ['DOCHEAD','doc',{docType:'PCB',uuid:'1234567890abcdef'}],
  ['POLY','outline',{layerId:11,path:['R',10,20,1000,500,0,0],polyType:'BOARD_OUTLINE'}],
  ['COMPONENT','c',{x:120,y:-125,angle:0,attrs:{},layerId:1}],
  ['ATTR','c1',{parentId:'c',key:'Designator',value:'U1'}],
  ['LINE','l',{layerId:1,netName:'3V3',width:8,startX:120,startY:-125,endX:500,endY:-125,locked:false}],
  ['PAD','p',{layerId:1,centerX:120,centerY:-125,num:'1',netName:'3V3',defaultPad:{padType:'RECT',width:30,height:25}}],
  ['VIA','v',{netName:'3V3',centerX:500,centerY:-125,holeDiameter:12,viaDiameter:24}]
].map(([type,id,d],ticket)=>JSON.stringify({type,ticket,id})+'||'+JSON.stringify(d)+'|').join('\n')
const kicad='(kicad_pcb (version 20240108) (paper "A4") (layers (0 "F.Cu" signal) (31 "B.Cu" signal)) (net 1 "3V3") (net 2 "GND") (gr_rect (start 10 10)(end 50 40)(layer "Edge.Cuts")) (footprint "SOIC" (layer "F.Cu")(at 15 15 90)(fp_text reference "U12")(pad "1" smd rect (at 1 0 90)(size 1 1)(layers "F.Cu")(net 1 "3V3"))) (segment (start 15 14)(end 20 14)(width 0.2)(layer "F.Cu")(net 1)) (segment (start 18 14.7)(end 21 14.7)(width 0.2)(layer "F.Cu")(net 2))(via (at 20 14)(size 0.7)(drill 0.3)(net 1)))'
fs.mkdirSync('tmp/verify',{recursive:true})
const dir=fs.mkdtempSync('tmp/verify/pcb-')
test('嘉立创双 JSON 记录、目录和压缩工程',async()=>{
  const b=parseEpcb2(epcb)
  assert.equal(b.width,25.4);assert.equal(b.components[0].ref,'U1')
  assert.equal(b.vias.length,1);assert.equal(b.pads.length,1)
  fs.mkdirSync(dir+'/test.eprj3')
  fs.writeFileSync(dir+'/test.eprj3/main.epcb2',epcb)
  fs.writeFileSync(dir+'/test.eprj3/project.json','{"pcb":"main"}')
  assert.equal((await loadBoard(dir+'/test.eprj3')).tracks.length,1)
  const bytes=await new JSZip().file('PCB/main.epcb2',epcb).generateAsync({type:'nodebuffer'})
  assert.equal((await loadBoard('test.epro2',{buffer:bytes})).height,12.7)
  const patch=await applyScopedPatch(epcb,{net:'3V3',widthMm:.254})
  assert.equal(parseEpcb2(patch.text).tracks[0].width,.254)
})
test('KiCad 原生语法、旋转焊盘和间距',()=>{
  const b=parseKicad(kicad)
  assert.deepEqual([b.width,b.height,b.paper,b.pads[0].y,b.vias[0].net,b.components[0].ref],[40,30,'A4',4,'3V3','U12'])
  assert.ok(Math.abs(analyzeBoardScope(b).minClearance-.5)<1e-6)
})
test('三维视图保留两种格式的可见位号、位置与面别',()=>{
  const kicadWithRefs=kicad.replace('(fp_text reference "U12")',
    '(property "Reference" "U12" (at 2 -1 90)(layer "B.SilkS")(effects (font (size 1 .8))(justify left mirror)))')
    .replace('(via (at', '(footprint "SOT23" (at 18 18)(layer "F.Cu")'+
      '(fp_text reference "Q1" (at 0 0)(layer "F.SilkS") hide (effects (font (size 1 1))))) (via (at')
  const visible=buildBoard3DScene(parseKicad(kicadWithRefs)).silkscreen
  assert.deepEqual(visible,[{text:'U12',x:4,y:3,angle:-90,width:1,height:.8,layer:'BOTTOM',
    mirror:true,align:'left',vertical:'middle'}])

  const nativeWithRefs=epcb.replace('"key":"Designator","value":"U1"',
    '"key":"Designator","value":"U1","valueVisible":true,"layerId":3,"x":110,"y":-120,'+
    '"fontSize":40,"origin":"LEFT_TOP","angle":90')
  const native=buildBoard3DScene(parseEpcb2(nativeWithRefs)).silkscreen
  assert.equal(native.length,1)
  assert.deepEqual({text:native[0].text,layer:native[0].layer,angle:native[0].angle,
    align:native[0].align,vertical:native[0].vertical},{text:'U1',layer:'TOP',angle:-90,align:'left',vertical:'top'})
  assert.ok(Math.abs(native[0].x-2.54)<1e-10)
  assert.ok(Math.abs(native[0].y-3.556)<1e-10)
  assert.equal(native[0].height,1.016)
  assert.equal(buildBoard3DScene(parseEpcb2(epcb)).silkscreen.length,0)

  const line=(id,data)=>JSON.stringify({type:'STRING',id})+'||'+JSON.stringify(data)+'|'
  const dimensions={x:110,y:-120,fontSize:40}
  const marked=parseEpcb2([nativeWithRefs,
    line('top',{...dimensions,text:'SWD',layerId:3,angle:90}),
    line('bottom',{...dimensions,text:'GND',layerId:4,mirror:true}),
    line('copper',{...dimensions,text:'DO NOT RENDER',layerId:1}),
    line('invalid',{...dimensions,x:null,text:'DO NOT RENDER',layerId:3})
  ].join('\n')).silkscreen
  assert.deepEqual(marked.map(({text,layer,angle,mirror})=>[text,layer,angle||0,mirror]),
    [['U1','TOP',-90,false],['SWD','TOP',-90,false],['GND','BOTTOM',0,true]])
  assert.ok(Math.abs(marked[1].x-2.54)<1e-10)
  assert.ok(Math.abs(marked[1].y-3.556)<1e-10)
})
test('限域调整间距且不改变其他网络',async()=>{
  const scope={nets:['3V3']}
  const {text}=await applyScopedPatch(kicad,{net:'3V3',clearanceMm:.53},{scope})
  const b=parseKicad(text)
  assert.deepEqual(b.tracks.map(t=>t.width),[.14,.2])
  assert.ok(Math.abs(analyzeBoardScope(b,scope).minClearance-.53)<1e-6)
  await assert.rejects(applyScopedPatch(kicad,{net:'GND',widthMm:.14},{scope}),/范围内/)
})
test('压力板与穿越框选区的线段、网络范围',()=>{
  const b=createSyntheticLargeBoard()
  assert.deepEqual([b.width,b.height,b.layers.length,b.components.length,b.nets.length,b.tracks.length],[140,95,4,150,60,1400])
  const scope=selectBox(b,{x1:54,y1:38,x2:76,y2:59})
  assert.ok(scope.components.includes('U1'))
  assert.equal(analyzeBoardScope(b,scope).trackCount,scope.trackCount)
  assert.deepEqual(Object.keys(analyzeBoardScope(b,{nets:['CAN_H']}).widths),['CAN_H'])
  const slice=selectBox(parseKicad(kicad),{x1:7,y1:3,x2:7.5,y2:5})
  assert.equal(slice.trackCount,1)
})
test('修改隔离副本，校验哈希，间距恶化及自定义复核失败均回滚',async()=>{
  const file=dir+'/original.kicad_pcb',outputFile=dir+'/copy.kicad_pcb'
  fs.writeFileSync(file,kicad)
  const action={net:'3V3',widthMm:.3}
  const patch=await applyScopedPatch(file,action,{outputFile})
  assert.equal(patch.before,sha256(kicad));assert.equal(patch.after,sha256(fs.readFileSync(outputFile)))
  await assert.rejects(applyScopedPatch(file,{...action,widthMm:1.3},{outputFile}),/回滚/)
  await assert.rejects(applyScopedPatch(file,action,{outputFile,postCheck:()=>false}),/回滚/)
  assert.equal(fs.readFileSync(file,'utf8'),kicad);assert.equal(sha256(fs.readFileSync(outputFile)),patch.after)
})
