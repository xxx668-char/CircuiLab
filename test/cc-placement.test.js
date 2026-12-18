import test from 'node:test';
import assert from 'node:assert/strict';
import {ccPullDownPad} from '../core/eda/auto-board/placement.js';

const cc = {ref: 'J1', net: 'USB_CC_A', pinName: 'CC1', isEdgeConnector: true, x: -14, y: -1};
const resistor = {ref: 'R2', pins: {1: 'USB_CC_A', 2: 'GND'}};

test('placement anchors a USB-C sink resistor to its actual CC pad even on a renamed net', () => {
  const other = {...cc, net: 'USB_CC_B', pinName: 'CC2'};
  assert.equal(ccPullDownPad(resistor, {a: cc, b: other}), cc);
});

test('placement preserves user hints and skips ambiguous or unrelated CC circuits', () => {
  for (const part of [
    {...resistor, near: 'J2'},
    {...resistor, locked: true},
    {...resistor, fixed: true},
    {...resistor, pins: {1: 'USB_CC_A', 2: '3V3'}},
    {...resistor, ref: 'C1'},
  ]) assert.equal(ccPullDownPad(part, {a: cc}), undefined);
  assert.equal(ccPullDownPad(resistor, {a: cc, b: {...cc, ref: 'J2'}}), undefined);
  assert.equal(ccPullDownPad(resistor, {a: {...cc, isEdgeConnector: false}}), undefined);
});
