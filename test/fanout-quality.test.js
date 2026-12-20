import test from 'node:test'
import assert from 'node:assert/strict'
import {routeBoard} from '../core/eda/auto-board/router.js'
import {checkLayout} from '../core/eda/auto-board/measure.js'

function board(rows, extra={}) {
  const pads = rows.map(([id, net, x, y, w, h, center, through=false]) =>
    ({id, ref:id.split('.')[0], net, x, y, w, h, center, through, layer:1}))
  return {pads:Object.fromEntries(pads.map(p=>[p.id,p])), paths:[], vias:[],
    width:42, height:46, ...extra}
}

test('sub-micron import noise does not squeeze neighbouring supply escapes', async () => {
  for (const sign of [1, -1]) {
    const m = board([
      ['U1.1','GND',sign*.7501,-4.2499,.27,1.5,[0,0]],
      ['U1.2','3V3_A',sign*1.2499,-4.2499,.27,1.5,[0,0]],
      ['C1.1','GND',sign*.75,-10,.27,1.5,[0,-11]],
      ['C1.2','3V3_A',sign*1.25,-10,.27,1.5,[0,-11]]
    ])
    const original = structuredClone(m.pads)
    await routeBoard(m)
    assert.deepEqual(m.pads, original)
    assert.deepEqual(checkLayout(m).errors, [])
    const legs = Object.values(original).slice(0,2).map(p=>{
      const first = m.paths.find(s=>s.net === p.net && s.a[1] === p.y)
      assert.deepEqual(first.a,[p.x,p.y])
      return m.paths.find(s=>s.net===p.net && s.a[1]===first.b[1] && s.a[0]===p.x).b[0]
    })
    assert.ok(Math.abs(legs[1]-legs[0]) >= .49999)
  }
})

// Four taps per line. A through connector, transceiver, protector and termination.
function bus(extra={}) {
  return board([
    ['J1.1','A',17.55,8,2.5,2.5,[18.05,11.4999],true],
    ['J1.2','B',17.55,11.4999,2.5,2.5,[18.05,11.4999],true],
    ['U1.1','A',9.9501,10.865,1.8,.6,[7.5,11.5]],
    ['U1.2','B',9.9501,12.135,1.8,.6,[7.5,11.5]],
    ['D1.1','A',13,5.3,1,.65,[12,6.25]],
    ['D1.2','B',13,7.2,1,.65,[12,6.25]],
    ['R1.2','B',15.5,3.75,1.1326,1.377,[16.5,3.75]],
    ['R1.1','A',17.5,3.75,1.1326,1.377,[16.5,3.75]],
    ['J1.3','',17.55,15,2.5,2.5,[18.05,11.4999],true],
    ['U1.3','',9.9501,9.595,1.8,.6,[7.5,11.5]],
    ['U1.4','',9.9501,13.405,1.8,.6,[7.5,11.5]],
    ['D1.3','',11,6.25,1,.65,[12,6.25]],
    ['C1.1','',12.5,13.2,.9,.8,[12.5,12.5]],
    ['C1.2','',12.5,11.8,.9,.8,[12.5,12.5]],
    ['U2.1','',0,0,.27,1.5,[0,1.2]]
  ], {diffPairs:[{pos:'A',neg:'B'}], footprints:{R1:{box:{x:16.5,y:3.75,w:3.1,h:1.4}}}, ...extra})
}

test('terminated bus can remove unbalanced vias without changing the netlist', async ()=>{
  const m=bus()
  const saved=structuredClone(m.pads)
  await routeBoard(m)
  assert.deepEqual(m.pads,saved)
  const geometry=checkLayout(m)
  assert.deepEqual(geometry.errors,[])
  assert.equal(m.routing.balancedPairs,1)
  assert.equal(m.vias.length,0)
  assert.ok(geometry.diffPairs[0].deltaMm>.55 && geometry.diffPairs[0].deltaMm<1)
})

test('a tighter length limit keeps the original pair and its via evidence', async ()=>{
  const m=bus({signalRules:{maxSkewMm:.55}})
  await routeBoard(m)
  const geometry=checkLayout(m)
  assert.deepEqual(geometry.errors,[])
  assert.equal(m.routing.balancedPairs,0)
  assert.equal(m.vias.length,2)
  assert.ok(geometry.diffPairs[0].deltaMm<=.55)
})
