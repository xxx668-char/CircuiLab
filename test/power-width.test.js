import test from 'node:test';
import assert from 'node:assert/strict';
import {checkLayout} from '../core/eda/auto-board/measure.js';
import {widenPowerRoutes} from '../core/eda/auto-board/layout-review.js';

function board() {
  return {
    width: 8, height: 8, pads: {}, vias: [],
    paths: [
      {a: [-2, 0], b: [0, 0], net: 'VBUS', layer: 1, width: 0.16},
      {a: [0, 0], b: [2, 0], net: 'VBUS', layer: 1, width: 0.36},
    ],
  };
}

test('power widening preserves the exact route and keeps normal clearance', () => {
  const layout = board();
  const before = structuredClone(layout.paths);
  assert.deepEqual(widenPowerRoutes(layout), [{net: 'VBUS', fromMm: 0.16, toMm: 0.25}]);
  assert.deepEqual(layout.paths, [{...before[0], width: 0.25}, before[1]]);
  assert.deepEqual(checkLayout(layout).errors, []);
});

test('analog and digital rails can widen without capturing adjacent control nets or a paired signal', () => {
  for (const net of ['3V3_A', '3V3_D', 'AVCC', '3V3_ADC_EN', '3V3_ALERT', 'VDD_SENSE']) {
    const layout = board();
    for (const p of layout.paths) p.net = net;
    assert.equal(widenPowerRoutes(layout).length, ['3V3_A','3V3_D','AVCC'].includes(net) ? 1 : 0);
    assert.deepEqual(checkLayout(layout).errors, []);
  }
  const pair = board();
  pair.diffPairs = [{pos:'VBUS',neg:'SENSE'}];
  assert.deepEqual(widenPowerRoutes(pair), []);
});

test('power widening preserves the neck width where clearance or a lock requires it', () => {
  const layout = board();
  layout.paths.push({a: [-2, 0.29], b: [-0.6, 0.29], net: 'SIGNAL', layer: 1, width: 0.10});
  const before = structuredClone(layout.paths);
  assert.deepEqual(checkLayout(layout).errors, []);
  assert.deepEqual(widenPowerRoutes(layout), []);
  assert.deepEqual(layout.paths, before);
  const locked = board();
  locked.paths[0].locked = true;
  assert.deepEqual(widenPowerRoutes(locked), []);
  assert.equal(locked.paths[0].width, 0.16);
});
