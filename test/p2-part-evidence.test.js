import assert from 'node:assert/strict'
import test from 'node:test'
import {partEvidence, summarizePartEvidence} from '../core/eda/auto-board/part-evidence.js'

test('P2: 0/26 PDF matches marks 26 unconfirmed and 0 conflict (missing evidence != error)', () => {
  const items = Array.from({length: 26}, (_, i) => ({
    ref: `R${i + 1}`,
    part: 'C25804',
    name: '10kΩ',
    manufacturerPart: '0603WAF1002T5E',
    footprint: 'R0603',
    footprintUuid: `fp-${i}`,
    pins: [{pinNumber: '1'}, {pinNumber: '2'}],
    previewPads: [{num: '1'}, {num: '2'}],
    has3DModel: i < 10
  }))
  const rows = partEvidence(items, [])
  const summary = summarizePartEvidence(rows)
  assert.equal(summary.total, 26)
  assert.equal(summary.unconfirmed, 26)
  assert.equal(summary.conflict, 0)
  assert.equal(summary.verified, 0)
})

test('P2: detects missing suffix and same-name different MPN ambiguity', () => {
  const items = [
    {
      ref: 'U1', part: 'C8734', name: 'MCU', manufacturerPart: 'STM32F103C8',
      footprint: 'LQFP-48', footprintUuid: 'fp-u1', pins: [{pinNumber: '1'}], previewPads: [{num: '1'}]
    },
    {
      ref: 'U2', part: 'C6186', name: 'LDO', manufacturerPart: 'AMS1117',
      footprint: 'SOT-223', footprintUuid: 'fp-u2', pins: [{pinNumber: '1'}], previewPads: [{num: '1'}]
    },
    {
      ref: 'U3', part: 'C6187', name: 'LDO', manufacturerPart: 'AMS1117',
      footprint: 'SOT-223', footprintUuid: 'fp-u3', pins: [{pinNumber: '1'}], previewPads: [{num: '1'}]
    }
  ]
  const rows = partEvidence(items, [])
  assert.equal(rows[0].identity.suffixStatus, 'missing_suffix')
  assert.equal(rows[1].identity.suffixStatus, 'ambiguous_mpn')
  assert.equal(rows[2].identity.suffixStatus, 'ambiguous_mpn')
  assert.equal(rows[0].status, 'unconfirmed')
})

test('P2: separates photo, 3D model, and project footprint binding independently', () => {
  const items = [
    {
      ref: 'D1', part: 'C2286', name: 'LED', manufacturerPart: 'KT-0603R',
      footprint: 'LED-0603', footprintUuid: 'fp-d1',
      pins: [{pinNumber: '1'}, {pinNumber: '2'}],
      previewPads: [{num: '1'}, {num: '2'}],
      photoUrl: 'https://example.invalid/led.jpg',
      has3DModel: false
    },
    {
      ref: 'D2', part: 'C965799', name: 'LED', manufacturerPart: 'KT-0603G',
      footprint: 'LED-0603',
      pins: [{pinNumber: '1'}, {pinNumber: '2'}],
      previewPads: [{num: '1'}], // Missing pad 2 -> real conflict!
      has3DModel: true
    }
  ]
  const docs = [{name: 'led-ds.pdf', sha256: 'abc123', textExtracted: true, detectedParts: ['KT-0603R']}]
  const rows = partEvidence(items, docs)
  assert.equal(rows[0].status, 'verified')
  assert.equal(rows[0].visualBinding.photo.linked, true)
  assert.equal(rows[0].visualBinding.model3d.linked, false)
  assert.equal(rows[0].visualBinding.projectBinding.bound, true)
  assert.equal(rows[0].electrical.polarityStatus, 'unconfirmed')

  assert.equal(rows[1].status, 'conflict')
  assert.equal(rows[1].visualBinding.photo.linked, false)
  assert.equal(rows[1].visualBinding.model3d.linked, true)
  assert.equal(rows[1].visualBinding.projectBinding.bound, false)
  assert.deepEqual(rows[1].missing, ['2'])
})
