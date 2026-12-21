import assert from 'node:assert/strict';
export function importedBoard(src, design) {
  const refmap = Object.fromEntries(design.parts.map((p) => [p.ref, p]));
  const lines = src.trim().split(/\r?\n/);
  const i = lines.findLastIndex((s) => s.startsWith('{"type":"DOCHEAD"'));
  const decode = (s) => {
    let k = s.indexOf('||'),
      d = s.slice(k + 2).replace(/\|$/, '');
    return [JSON.parse(s.slice(0, k)), d ? JSON.parse(d) : null];
  };
  const rows = lines.slice(i).map(decode),
    lib = Object.create(null),
    head = lines.slice(0, i);
  let dest;
  for (const s of head) {
    if (!s.trim()) continue;
    const [h, d] = decode(s);
    if (h.type === 'DOCHEAD') {
      dest = null;
      if (d.docType === 'FOOTPRINT') lib[d.uuid] = dest = [];
    } else if (dest) dest.push([h, d]);
  }
  const attr = (k) =>
    Object.fromEntries(
      rows.filter(([h, d]) => h.type === 'ATTR' && d.key === k).map(([h, d]) => [d.parentId, d.value]),
    );
  assert.equal(rows[0][1].docType, 'PCB');
  if (rows.some(([h]) => ['LINE', 'VIA', 'POUR', 'POURED', 'POLY', 'PAD', 'REGION'].includes(h.type)))
    throw Error('转板目标包含已有布线或板框');
  const refs = attr('Designator'),
    fp = attr('Footprint'),
    foot = {},
    pads = {};
  for (const [id, ref] of Object.entries(refs)) {
    if (!Object.hasOwn(refmap, ref) || Object.hasOwn(foot, ref) || !lib[fp[id]])
      throw Error('转板后器件或封装归属不一致');
    foot[ref] = lib[fp[id]];
    pads[ref] = foot[ref].filter(([h]) => h.type === 'PAD').map(([, d]) => d);
    // PAD_NET names a logical pin, not a physical pad. Retain every factory
    // PAD record (including slots, polygon lands and tabs) in its original order.
    const numbers = new Set(pads[ref].map((p) => String(p.num)));
    assert.deepEqual(
      [...numbers].sort(),
      Object.keys(refmap[ref].pins).sort(),
      ref + ' 符号与封装引脚不匹配',
    );
  }
  assert.deepEqual(Object.keys(pads).sort(), Object.keys(refmap).sort());
  for (const [h, d] of rows)
    if (h.type === 'PAD_NET') {
      const [, id, pin] = JSON.parse(h.id),
        c = refmap[refs[id]];
      if (!c || !Object.hasOwn(c.pins, pin) || (c.pins[pin] || '') !== (d.padNet || ''))
        throw Error('转板后焊盘网络不一致');
    }
  return { rows, head, refs, foot, pads };
}
export const mm = (x) => +(x * 0.0254).toFixed(4),
  m = (x) => +(x / 0.0254).toFixed(4);
import { createHash } from 'node:crypto';
export function encodeBoard(
  original,
  { pos = {}, lockedRefs = [], labels = {}, paths = [], vias = [], marks = [], stripes = [], holes = [], width: w, height: h },
) {
  const { head, refs } = original,
    rows = structuredClone(original.rows);
  let ticket = Math.max(...rows.map(([h]) => h.ticket || 0)),
    index = 0;
  assert.ok(!rows.find(([h]) => ['LINE', 'VIA', 'POUR', 'POLY', 'PAD'].includes(h.type)));
  for (const [h, d] of rows) {
    if (h.type === 'PREFERENCE') d.preferenceConfig ??= '';
    if (h.type === 'PRIMITIVE') d.display ??= true;
    if (h.type === 'CANVAS')
      Object.assign(d, {
        unit: 'mm',
        gridXSize: m(0.25),
        gridYSize: m(0.25),
        snapXSize: m(0.05),
        snapYSize: m(0.05),
      });
    if (h.type === 'COMPONENT' && pos[refs[h.id]]) {
      const [x, y, angle = 0] = pos[refs[h.id]];
      Object.assign(d, { x: m(x), y: m(y), angle });
      if (lockedRefs.includes(refs[h.id])) d.locked = true;
    }
    if (h.type === 'ATTR' && d.key === 'Designator' && pos[d.value]) {
      const [x, y, angle = 0, size = 1] = labels[d.value] ?? [pos[d.value][0], pos[d.value][1] + 1.65, 0, 1];
      Object.assign(d, {
        x: m(x),
        y: m(y),
        angle,
        origin: 'CENTER_MIDDLE',
        fontSize: m(size),
        strokeWidth: m(size < 1 ? 0.14 : 0.16),
        valueVisible: true,
      });
    }
  }
  const add = (type, d) =>
    rows.push([
      {
        type,
        ticket: ++ticket,
        id: createHash('sha256')
          .update(rows[0][1].uuid + ' ' + type + ' ' + index++)
          .digest('hex')
          .slice(0, 16),
      },
      { partitionId: '', groupId: '', locked: false, zIndex: 1500 + index, ...d },
    ]);
  const poly = (layerId, pts, width = 0) =>
    add('POLY', {
      layerId,
      netName: '',
      width: m(width),
      path: pts.map((z) => (typeof z === 'number' ? m(z) : z)),
      polyType: 'NORMAL',
      specialColor: null,
    });
  poly(11, [-w / 2, -h / 2, 'L', w / 2, -h / 2, w / 2, h / 2, -w / 2, h / 2, -w / 2, -h / 2]);
  for (const [x, y] of holes)
    add('PAD', {
      layerId: 12,
      netName: '',
      num: '',
      centerX: m(x),
      centerY: m(y),
      padAngle: 0,
      hole: { holeType: 'ROUND', width: m(3.2), height: m(3.2) },
      defaultPad: { padType: 'ELLIPSE', width: m(3.2), height: m(3.2) },
      specialPad: [],
      padOffsetX: 0,
      padOffsetY: 0,
      relativeAngle: 0,
      plated: false,
      padType: 'NORMAL',
      topSolderExpansion: 0,
      bottomSolderExpansion: 0,
      topPasteExpansion: 0,
      bottomPasteExpansion: 0,
      connectMode: null,
      spokeSpace: null,
      spokeWidth: null,
      spokeAngle: null,
      padLen: 0,
    });
  for (const {
    net,
    locked,
    width,
    layer,
    a: [x, y],
    b: [u, v],
  } of paths)
    add('LINE', {
      locked: locked===true,
      netName: net,
      layerId: layer,
      width: m(width),
      startX: m(x),
      startY: m(y),
      endX: m(u),
      endY: m(v),
    });
  for (const { x, y, net, diam, hole, locked } of vias)
    add('VIA', {
      locked: locked===true,
      netName: net,
      ruleName: '',
      centerX: m(x),
      centerY: m(y),
      holeDiameter: m(hole),
      viaDiameter: m(diam),
      viaType: 'NORMAL',
      topSolderExpansion: null,
      bottomSolderExpansion: null,
      unusedInnerLayers: [],
      propagationDelay: 0,
    });
  const mark = (text, x, y, size = 1, angle = 0, layerId = 3) =>
    add('STRING', {
      layerId,
      x: m(x),
      y: m(y),
      text,
      fontFamily: 'default',
      fontSize: m(size),
      strokeWidth: m(Math.max(0.15, size * 0.175)),
      bold: false,
      italic: false,
      origin: 'CENTER_MIDDLE',
      angle,
      reverse: false,
      expansion: 0,
      mirror: false,
      specialColor: null,
    });
  for (const a of marks) mark(...a);
  for (const a of stripes) poly(...a);
  return head
    .map((l) => l.replace(/\|$/, ''))
    .concat(rows.map(([h, d]) => JSON.stringify(h) + '||' + (d == null ? '' : JSON.stringify(d))))
    .join('|\n');
}
