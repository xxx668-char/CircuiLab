import test from 'node:test'
import assert from 'node:assert/strict'
import {boardPoint,branchPads,recoverGuide,traceTo} from '../web/js/routing-editor.js'

const board={width:40,height:20,revision:'revisionA',remainingNets:['PA8','GND'],pads:[
  {id:'P1',x:-8,y:0,net:'PA8',layer:1},
  {id:'P2',x:8,y:0,net:'PA8',through:true},
  {id:'P3',x:0,y:1,net:'PA8',unavailable:true},
  {id:'P4',x:4,y:1,net:'GND'},
  {id:'P5',x:2,y:0,net:'CLK'},
  {id:'P6',x:6,y:0,net:'CLK'}
]}
const branch={revision:board.revision,from:'P1',to:'P2',points:[[-8,0,1],[-5,0,1],[-5,0,2]],
  zone:{x1:0,x2:2,y1:-5,y2:-2,layer:2,mode:'must'}}

test('handoff · board coordinates track CSS letterboxing, translation and scale with +Y up',()=>{
  const canvas={width:1800,height:1170}
  for(const r of [{width:480,height:720,left:-20,top:65},{width:1880,height:560,left:240,top:-150}]){
    canvas.getBoundingClientRect=()=>r
    const k=Math.min(41.5*r.width/1800,50.5*r.height/1170)
    const {x,y}=boardPoint(canvas,board,r.left+r.width/2-8*k,r.top+r.height/2-4*k)
    assert.ok(Math.abs(x+8)<1e-8&&Math.abs(y-4)<1e-8)
  }
})
test('handoff · all octants and both elbow choices remain 45° or axial, with exact destination',()=>{
  const start=[.333332,1.99999,2]
  for(const x of [-3.75,0,.333332,3.7])for(const y of [-4.05,1.99999,2.3])for(const flip of [false,true]){
    const points=[start,...traceTo([start],x,y,flip)]
    assert.deepEqual(points.at(-1),[x,y,2])
    for(let i=1;i<points.length;i++){
      const dx=Math.abs(points[i][0]-points[i-1][0]),dy=Math.abs(points[i][1]-points[i-1][1])
      assert.ok(dx+dy>0&&Math.min(dx,dy,Math.abs(dx-dy))<1e-7)
    }
  }
  assert.deepEqual(traceTo([[0,0,1]],6,2),[[4,0,1],[6,2,1]])
  assert.deepEqual(traceTo([[0,0,1]],6,2,true),[[2,2,1],[6,2,1]])
})
test('handoff · only available endpoints of incomplete branches are selectable',()=>{
  assert.deepEqual(branchPads(board).map(p=>p.id),['P1','P2'])
})
test('handoff · reload accepts only same-revision, same-net on-board guide data',()=>{
  assert.deepEqual(recoverGuide({...branch,board,unexpected:4},board),branch)
  for(const invalid of [{revision:'old'},{from:'P3'},{to:'P3'},{to:'P1'},{to:'P4'},{points:[]},
    {points:[[-8,0,1],[Infinity,1,1]]},{points:[[-8,0,2]]},{points:[[-8,0,1],[1,1,3]]},
    {points:Array(130).fill([-8,0,1])},{zone:{...branch.zone,mode:'foo'}},{zone:{...branch.zone,x1:-40}}]){
    assert.equal(recoverGuide({...branch,...invalid},board),undefined)
  }
})
