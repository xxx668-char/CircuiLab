import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { safeCleanup } from '../core/runtime/project-store.js';
import { buildCarrier, carrierDesign, inspectCarrier } from '../core/eda/vehicle-carrier.js';

const order = ['3V3', 'GND', 'S1', 'S2', 'S3', 'S4', 'S5'];
function fixture() {
  const components = [{ ref: 'J1' }, { ref: 'J2' }];
  return {
    components,
    pads: components.flatMap(({ ref }, i) => order.map((net, j) => ({
      ref, net, num: j + 1, x: 2.54 * j, y: 7.62 * i, drill: 1, plated: true,
    }))),
  };
}

test('passive vehicle carrier keeps five signals, 3V3 and ground in the same pin order', () => {
  const design = carrierDesign();
  assert.deepEqual(design.parts.map(p => p.ref), ['J1', 'J2']);
  for (const part of design.parts) assert.deepEqual(Object.values(part.pins), order);
  design.parts[0].pins[1] = '5V';
  assert.equal(carrierDesign().parts[0].pins[1], '3V3');
  const check = inspectCarrier(fixture());
  assert.equal(check.ok, true);
  assert.deepEqual(check.pins[6], { pin: '7', net: 'S5', from: 'J1.7', to: 'J2.7' });
});

test('carrier rejects miswired, unplated, missing, duplicated and misaligned headers', () => {
  for (const change of [
    b => { b.pads[0].net = '5V'; },
    b => { b.pads[12].net = 'S3'; b.pads[11].net = 'S4'; },
    b => { b.pads[2].plated = false; },
    b => { b.pads[9].num = 2; },
    b => { b.pads.pop(); },
    b => { b.pads[4].x += 0.2; },
    b => { b.pads.slice(7).forEach(p => { p.x = 15.24 - p.x; }); },
    b => { b.pads.slice(7).forEach(p => { p.y -= 2.54; }); },
    b => { b.components.push({ ref: 'U1' }); },
  ]) {
    const board = fixture();
    change(board);
    assert.equal(inspectCarrier(board).ok, false);
  }
});

test('carrier refuses populated workspaces and cancellation before touching EDA', async () => {
  const root = fileURLToPath(new URL('../tmp/', import.meta.url));
  fs.mkdirSync(root, { recursive: true });
  const workspace = fs.mkdtempSync(path.join(root, 'vehicle-carrier-test-'));
  try {
    await assert.rejects(buildCarrier({ workspace: '.', signal: AbortSignal.abort() }), { name: 'AbortError' });
    await assert.rejects(buildCarrier({ workspace: '.' }), /绝对路径/);
    fs.writeFileSync(path.join(workspace, 'board.txt'), 'original');
    await assert.rejects(buildCarrier({ workspace }), /空目录/);
    assert.deepEqual(fs.readdirSync(workspace), ['board.txt']);
    assert.equal(fs.readFileSync(path.join(workspace, 'board.txt'), 'utf8'), 'original');
  } finally {
    safeCleanup(workspace);
  }
});
