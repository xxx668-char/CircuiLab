import { mm } from './format.js';
import { LayoutConflict } from './router.js';
import {checkDip40Pads} from './package-fit.js';
const snap = (n) => Math.round(4 * n) / 4;
const clean = (n) => +n.toFixed(4);
const rect = (x, y, w, h) => ({ x, y, w, h });
const hits = (a, b, gap) =>
  Math.abs(a.x - b.x) < (a.w + b.w) / 2 + gap && Math.abs(a.y - b.y) < (a.h + b.h) / 2 + gap;
function turn(x, y, deg) {
  const a = (deg * Math.PI) / 180,
    co = Math.cos(a),
    si = Math.sin(a);
  return [clean(x * co - y * si), clean(x * si + y * co)];
}
function bounds(points) {
  const xs = points.map(([x]) => x),
    ys = points.map(([, y]) => y);
  const left = Math.min(...xs),
    right = Math.max(...xs),
    bottom = Math.min(...ys),
    top = Math.max(...ys);
  return {
    left,
    right,
    bottom,
    top,
    ...rect((left + right) / 2, (bottom + top) / 2, clean(right - left), clean(top - bottom)),
  };
}
function polygon(path, minPoints = 3) {
  const data = path?.flat?.(3) ?? [];
  if (data.some((v) => !Number.isFinite(v) && !['L', 'M', 'Z'].includes(v)))
    throw Error('无法核对焊盘多边形');
  const xy = data.filter(Number.isFinite);
  if (xy.length < minPoints * 2 || xy.length % 2) throw Error('焊盘多边形坐标不完整');
  return Array.from({ length: xy.length / 2 }, (_, i) => [mm(xy[i * 2]), mm(xy[i * 2 + 1])]);
}
const corners = (w, h) =>
  [
    [-w, -h],
    [-w, h],
    [w, -h],
    [w, h],
  ].map(([x, y]) => [x / 2, y / 2]);

export function extents(raw, c) {
  c = {rotation: 0, ...c};
  const records = raw.foot?.[c.ref] ?? [],
    lands = raw.pads[c.ref];
  // A partial, unverified axial resistor pair cannot establish two conflicting axes.
  if (
    !records.length &&
    /^R\d/.test(c.ref) &&
    lands.length === 2 &&
    lands.every(
      (p) => p.defaultPad?.padType === 'RECT' && p.layerId === 1 && !p.padOffsetX && !p.padOffsetY,
    ) &&
    ((lands[0].padAngle ?? 0) - (lands[1].padAngle ?? 0)) % 90
  )
    throw Error(c.ref + ' 缺少原厂封装记录，无法核对非常规焊盘方向');
  const pins = lands.map((p) => {
    const shape = p.defaultPad,
      angle = Number(p.padAngle ?? 0) + c.rotation;
    if (
      ![1, 2, 12].includes(p.layerId) ||
      !Object.hasOwn(c.pins, p.num) ||
      !['RECT', 'ROUNDRECT', 'ROUND_RECT', 'ELLIPSE', 'OVAL', 'ROUND', 'POLYGON', 'POLY'].includes(
        shape?.padType,
      )
    )
      throw Error(c.ref + ' 焊盘层、形状或编号无法核对');
    const cx = mm(p.centerX),
      cy = mm(p.centerY);
    const [anchorX, anchorY] = turn(cx, cy, c.rotation);
    let local = shape.padType.startsWith('POLY')
      ? polygon(shape.path)
      : corners(mm(shape.width), mm(shape.height ?? shape.width));
    let polyAngle = angle;
    if (shape.padType.startsWith('POLY') && (cx || cy)) {
      const rawBox = bounds(local);
      if (Math.hypot(rawBox.x - cx, rawBox.y - cy) < Math.hypot(rawBox.x, rawBox.y)) {
        local = local.map(([u, v]) => [u - cx, v - cy]);
        polyAngle = c.rotation;
      }
    }
    const size = bounds(local),
      minDim = Math.min(size.w, size.h);
    const [dx, dy] = turn(mm(p.padOffsetX ?? 0), mm(p.padOffsetY ?? 0), angle);
    const rotated = local.map(([x, y]) => turn(x, y, polyAngle));
    const box = bounds(rotated);
    const hole = mm(p.hole?.width ?? 0),
      holeHeight = mm(p.hole?.height ?? p.hole?.width ?? 0);
    if (p.hole?.holeType === 'SLOT' && (!(hole > 0) || !(holeHeight > 0)))
      throw Error(c.ref + ' 槽孔尺寸无效');
    if (
      !Number.isFinite(
        anchorX + anchorY + box.w + box.h + hole + holeHeight + dx + dy + Number(p.relativeAngle ?? 0),
      ) ||
      minDim < 0.14 ||
      (!shape.padType.startsWith('POLY') && !(shape.width > 0 && (shape.height ?? shape.width) > 0))
    )
      throw Error(c.ref + ' 焊盘尺寸或编号无法核对');
    // TPcbPad offsets move the drill relative to the land. Keep the native
    // origin, routing center and the conservative drill envelope distinct.
    const x = clean(anchorX + box.x),
      y = clean(anchorY + box.y);
    const drill = bounds(
      corners(hole, holeHeight).map(([u, v]) => turn(u, v, angle + Number(p.relativeAngle ?? 0))),
    );
    const w = hole ? Math.max(box.w, drill.w + 2 * Math.abs(dx - box.x)) : box.w;
    const h = hole ? Math.max(box.h, drill.h + 2 * Math.abs(dy - box.y)) : box.h;
    return {
      x,
      y,
      w,
      h,
      minDim,
      anchorX,
      anchorY,
      num: String(p.num),
      net: c.pins[p.num],
      pinName: c.pinNames?.[p.num],
      through: p.layerId === 12,
      plated: p.plated,
      layer: p.layerId === 2 ? 2 : 1,
      hole,
      holeHeight,
      holeOffset: [dx, dy],
      holeType: p.hole?.holeType,
      angle,
    };
  });
  if (!pins.length || Object.keys(c.pins).some((k) => !pins.some((p) => p.num === k)))
    throw Error(c.ref + ' 符号与封装引脚不匹配');
  let minPitchMm = Infinity;
  for (const [i, p] of pins.entries())
    for (const other of pins.slice(0, i)) {
      const distance = Math.hypot(p.x - other.x, p.y - other.y);
      if (distance > 0.0001) minPitchMm = Math.min(minPitchMm, clean(distance));
    }
  const points = pins.flatMap((p) => [
    [p.x - p.w / 2, p.y - p.h / 2],
    [p.x + p.w / 2, p.y + p.h / 2],
  ]);
  const copper = bounds(points);
  for (const [t, d] of records) {
    if (
      t.type === 'POLY' &&
      d.layerId === 48 &&
      Array.isArray(d.path) &&
      d.path.flat().every((v) => Number.isFinite(v) || ['L', 'M', 'Z'].includes(v))
    )
      for (const [x, y] of polygon(d.path, 2)) points.push(turn(x, y, c.rotation));
  }
  const slots = [];
  for (const [t, d] of records) {
    if (t.type === 'FILL' && d?.layerId === 12 && !d.netName && Array.isArray(d.path)) {
      const items = Array.isArray(d.path[0]) ? d.path : [d.path];
      for (const seg of items) {
        if (seg[0] === 'CIRCLE' && seg.length >= 4 && seg.slice(1, 4).every(Number.isFinite)) {
          const [hx, hy] = turn(mm(seg[1]), mm(seg[2]), c.rotation);
          const r = clean(Math.abs(mm(seg[3])));
          if (r > 0) slots.push({ kind: 'disc', x: hx, y: hy, r });
        } else {
          const nums = (Array.isArray(seg) ? seg.flat(3) : []).filter(Number.isFinite);
          if (nums.length >= 4 && nums.length % 2 === 0) {
            const pts = Array.from({ length: nums.length / 2 }, (_, k) =>
              turn(mm(nums[k * 2]), mm(nums[k * 2 + 1]), c.rotation),
            );
            const b = bounds(pts);
            slots.push({ kind: 'box', x0: b.left, y0: b.bottom, x1: b.right, y1: b.top });
          }
        }
      }
    } else if (t.type === 'HOLE' && Number.isFinite(d?.centerX) && Number.isFinite(d?.centerY)) {
      const [hx, hy] = turn(mm(d.centerX), mm(d.centerY), c.rotation);
      const diam = mm(d.holeDiameter ?? d.diameter ?? d.width ?? 0);
      if (diam > 0) slots.push({ kind: 'disc', x: hx, y: hy, r: clean(diam / 2) });
    }
  }
  const body = bounds(points);
  const isEdgeConnector = Boolean(
    c.edge ||
      /TYPE[-_ ]?C|USB[-_ ]?C|MICRO[-_ ]?USB|USB[-_ ]?MICRO|EDGE[-_ ]?JACK/i.test(
        [c.device, c.name, c.footprint, /^[JPX]/.test(c.ref) ? c.role : ''].join(' '),
      ),
  );
  return { pins, slots, w: body.w, h: body.h, body, copper, minPitchMm, center: [body.x, body.y], isEdgeConnector };
}

export function ccPullDownPad(component, pads) {
  if (!/^R\d/.test(component.ref) || component.near || component.edge || component.locked || component.fixed)
    return undefined;
  const nets = Object.values(component.pins);
  if (nets.length !== 2 || nets.filter(net => net === 'GND').length !== 1) return undefined;
  const signal = nets.find(net => net && net !== 'GND');
  if (!signal) return undefined;
  const anchors = Object.values(pads).filter(pad => pad.isEdgeConnector && pad.net === signal &&
    /^CC[12]$/i.test(String(pad.pinName ?? '').trim()));
  return anchors.length === 1 ? anchors[0] : undefined;
}

const oscillator = /HSE|OSC|XTAL/i;
function priority({ c, pins, isEdgeConnector }) {
  if (isEdgeConnector) return 0;
  if (pins.length >= 8 || /^U\d/.test(c.ref)) return 1;
  if (/^[YX]\d/.test(c.ref)) return 2;
  if (c.near || /^C\d/.test(c.ref)) return 3;
  return 4;
}
function targetFor(c, pads, usage) {
  const nets = Object.values(c.pins).filter((net) => net && net !== 'GND');
  const placed = Object.values(pads);
  const crystal = /^C\d/.test(c.ref) && placed.find(p =>
    /^[YX]\d/.test(p.ref) && oscillator.test(p.net) && nets.includes(p.net));
  const near = crystal?.ref ?? c.near;
  const host = placed.filter((p) => (near ? p.ref === near : /^U\d/.test(p.ref)));
  if (!host.length || (!c.near && !/^[CYX]\d/.test(c.ref))) return;
  let matching = host.filter((p) => nets.includes(p.net));
  const preferred = matching.filter(
    (p) => /^(?:VDD|VCC|VIN|VOUT)|OSC|HSE|XTAL/i.test(p.pinName) || oscillator.test(p.net),
  );
  if (preferred.length) matching = preferred;
  if (!matching.length && c.near) matching = host;
  if (!matching.length) return;
  // Distribute bypass caps across supply banks rather than clustering all at the package origin.
  if (/^C\d/.test(c.ref) && !nets.some((n) => oscillator.test(n))) {
    const distance = (p) => (usage.get(p.id) ?? 0) * 1000 + Math.hypot(p.x - c.x, p.y - c.y);
    matching.sort((a, b) => distance(a) - distance(b));
    usage.set(matching[0].id, (usage.get(matching[0].id) ?? 0) + 1);
    matching.length = 1;
  }
  return ['x', 'y'].map((k) => snap(matching.reduce((sum, p) => sum + p[k], 0) / matching.length));
}

// For a DIP40 module the generated 1x20 headers are a single mechanical
// interface. Their 15.24 mm separation must survive grid snap and retries.
export function dualRowPlan(design){
  const rows=design.parts.filter(c=>design.moduleFit?design.moduleFit.rows.includes(c.ref):Object.keys(c.pins||{}).length===20&&/HDR|HEADER|排针/i.test(c.footprint||''))
  if(rows.length!==2||!design.dip40&&!/DIP[ -]?40/i.test([design.name,...rows.map(c=>c.role)].join(' ')))return null
  if(rows.some(c=>c.locked||c.fixed||c.edge)||design.width<50.8||design.height<17.8)return null
  const pair=rows.slice().sort((a,b)=>a.ref.localeCompare(b.ref,undefined,{numeric:true}))
  const parts=design.parts.map(c=>{
    const i=pair.indexOf(c)
    if(i!==-1)return {...c,x:0,y:i?7.62:-7.62,rotation:i?180:0}
    if(design.dip40&&!c.locked&&!c.fixed&&!c.edge){
      // Keep the oscillator exits clear and place the larger reservoir cap
      // near a supply entry instead of making it compete with local bypasses.
      const hasRail=n=>/^(3V3|VDD|VCC|3\.3V)$/i.test(n)
      if(/^C\d/.test(c.ref)&&Object.values(c.pins).some(hasRail)&&/储能|bulk|reservoir/i.test(c.role)){
        const top=Object.values(pair[1].pins).some(hasRail)&&!Object.values(pair[0].pins).some(hasRail)
        return {...c,bulk:true,near:undefined,x:(top?1:-1)*snap(design.width/2-8),y:top?3:-3}
      }
      if(/^Y\d/.test(c.ref)&&/3225/.test(c.footprint)&&/OSC_IN|HSE_IN/.test(c.pins[1]))return {...c,rotation:180}
      if(/^C\d/.test(c.ref)&&c.x<0&&/0603/.test(c.footprint)&&c.rotation===0)return {...c,rotation:180}
    }
    if(!c.locked&&!c.fixed&&/LQFP[-_ ]?48/i.test(c.footprint)&&/STM32F103/i.test([c.role,c.device].join(' ')))
      return {...c,rotation:270}
    return c
  })
  return {parts,rows:pair.map(c=>c.ref)}
}

export function verifyRows(rows,pads){
  const banks=rows.map(ref=>Object.values(pads).filter(p=>p.ref===ref).sort((a,b)=>Number(a.num)-Number(b.num)))
  for(const [side,bank] of banks.entries()){
    if(bank.length!==20||bank.some((p,i)=>!p.through||Number(p.num)!==i+1||
      Math.abs(p.x-(side?-1:1)*(i-9.5)*2.54)>.01||Math.abs(p.y-(side?7.62:-7.62))>.01))
      throw Error('DIP40 排针封装未通过 2.54 mm 脚距与 15.24 mm 排距核对，请核对封装方向')
  }
}

export function placeBoard(raw, design, attempt = 0, repair = {}) {
  const dual=dualRowPlan(design)
  if(dual){
    design={...design,parts:dual.parts}
    if(dual.rows.some(r=>!raw.pads[r]?.length))throw Error('缺少 DIP40 排针焊盘')
  }
  const grow = dual || design.fixedSize || repair.widenBoard === false ? 0 : attempt * 4;
  const extra = new Set(repair.extraGapRefs);
  const width = design.width + grow,
    height = design.height + grow;
  const holes = design.mountingHoles
    ? [-1, 1].flatMap((i) => [-1, 1].map((k) => [i * (width / 2 - 4), k * (height / 2 - 4)]))
    : [];
  const boxes = holes.map(([x, y]) => rect(x, y, 7.6, 7.6));
  const pos = {},
    pads = {},
    labels = {},
    notes = [],
    footprints = {},
    footprintHoles = [],
    usage = new Map();
  const items = design.parts
    .map((c) => ({ c, ...extents(raw, c) }))
    .sort((a, b) => priority(a) - priority(b) || b.w * b.h - a.w * a.h);
  while (items.length) {
    const ready = items.findIndex(({ c }) => !c.near || pos[c.near]);
    const { c, pins, slots, w, h, body, copper, isEdgeConnector, minPitchMm } = items.splice(
      Math.max(0, ready),
      1,
    )[0];
    let best,
      score = Infinity;
    const target = dual && c.bulk ? null : targetFor(c, pads, usage);
    let [sx, sy] = [(c.x * width) / design.width, (c.y * height) / design.height];
    const ccPad = ccPullDownPad(c, pads);
    // Share the space with power fan-out. Preserve part of the requested placement
    // instead of packing the two CC resistors against the connector body.
    if (ccPad) [sx, sy] = [(sx + ccPad.x) / 2, (sy + ccPad.y) / 2];
    [sx, sy] = target ?? [snap(sx), snap(sy)];
    const anchor=dual?.rows.includes(c.ref)
    if(anchor){sx=c.x;sy=c.y}
    const edge =
      c.edge ||
      (isEdgeConnector &&
        (Math.abs(sx / width) > Math.abs(sy / height)
          ? sx < 0
            ? 'left'
            : 'right'
          : sy > 0
            ? 'top'
            : 'bottom'));
    const limits = {};
    for (const [side, size, sign] of [
      ['left', width, -1],
      ['right', width, 1],
      ['bottom', height, -1],
      ['top', height, 1],
    ]) {
      const flush = side === edge;
      const axis = side === 'left' || side === 'right' ? 'x' : 'y';
      const access = Math.max(...pins.map((p) => sign * p[axis] + (p.net ? 0.6 : 0)));
      limits[side] =
        sign *
        (size / 2 -
          Math.max(
            sign * copper[side] + (flush ? 0.42 : 0.55),
            sign * body[side] - (flush ? 0.55 : 0),
            access,
          ));
    }
    if (edge === 'left' || edge === 'right') sx = clean(limits[edge]);
    if (edge === 'top' || edge === 'bottom') sy = clean(limits[edge]);
    const small = target && Math.max(w, h) <= 3.5;
    function candidate(x, y) {
      if (
        x < limits.left - 0.0001 ||
        x > limits.right + 0.0001 ||
        y < limits.bottom - 0.0001 ||
        y > limits.top + 0.0001
      )
        return;
      const box = rect(x + body.x, y + body.y, w, h);
      for (const other of boxes) {
        const gap = dual ? 0.62 : (small || other.small) && other.ref ? 1.05 + attempt * 0.3 : 1.15 + attempt * 0.35;
        if (hits(box, other, gap + (!dual&&(extra.has(c.ref) || extra.has(other.ref)) ? 0.6 : 0))) return;
      }
      const value = (x - sx) ** 2 + (y - sy) ** 2 + (x !== sx && y !== sy ? 0.35 : 0);
      if (value < score) {
        score = value;
        best = { x, y, box };
      }
    }
    const max = anchor ? 0 : Math.ceil(Math.max(width, height) * 2);
    for (let d = 0; d <= max && (d * d) / 4 <= score; d++) {
      if (edge) {
        for (const v of [d / 2, -d / 2]) {
          if (edge === 'left' || edge === 'right') candidate(sx, sy + v);
          else candidate(sx + v, sy);
        }
        continue;
      }
      for (let k = -d; k <= d; k++) {
        candidate(sx + d / 2, sy + k / 2);
        if (d) candidate(sx - d / 2, sy + k / 2);
        if (Math.abs(k) !== d) {
          candidate(sx + k / 2, sy + d / 2);
          candidate(sx + k / 2, sy - d / 2);
        }
      }
    }
    if (!best) throw new LayoutConflict('空间不足，无法保证 ' + c.ref + ' 与其他器件、固定孔和板边的间距');
    const { x, y, box } = best;
    boxes.push({ ...box, ref: c.ref, small });
    pos[c.ref] = [x, y, c.rotation];
    const center = [box.x, box.y];
    footprints[c.ref] = { center, minPitchMm, isEdgeConnector, edge, box };
    for (const s of slots) {
      if (s.kind === 'disc') footprintHoles.push({ ...s, ref: c.ref, x: clean(x + s.x), y: clean(y + s.y) });
      else
        footprintHoles.push({
          ...s,
          ref: c.ref,
          x0: clean(x + s.x0),
          y0: clean(y + s.y0),
          x1: clean(x + s.x1),
          y1: clean(y + s.y1),
        });
    }
    if (x !== c.x || y !== c.y) notes.push(c.ref + ' 已根据封装、引脚或板边调整位置');
    const count = new Map();
    for (const p of pins) {
      const n = (count.get(p.num) ?? 0) + 1;
      count.set(p.num, n);
      const id = c.ref + '.' + p.num + (n > 1 ? '#' + n : '');
      pads[id] = {
        ...p,
        id,
        ref: c.ref,
        x: clean(x + p.x),
        y: clean(y + p.y),
        anchorX: clean(x + p.anchorX),
        anchorY: clean(y + p.anchorY),
        minPitchMm,
        center,
        isEdgeConnector,
        fine: minPitchMm <= 0.65 || p.minDim <= 0.36,
      };
    }
  }
  if(dual)verifyRows(dual.rows,pads)
  if(design.moduleFit){
    checkDip40Pads(design.moduleFit,Object.values(pads).map(p=>({
      ...p,x:p.anchorX+p.holeOffset[0],y:-(p.anchorY+p.holeOffset[1]),drill:p.hole,
      layer:p.through?'ALL':p.layer===1?'TOP':'BOTTOM',slot:p.holeType==='SLOT'
    })))
  }
  const occupied = boxes.slice();
  for (const b of boxes.filter((b) => b.ref)) {
    const n = b.ref;
    for (const size of [1.04, 0.85]) {
      const w = n.length * size * 0.79 + 0.4,
        h = size + 0.18;
      const gap = size === 1.04 ? 0.26 : 0.18;
      function label(x, y) {
        const r = rect(clean(x), clean(y), w, h);
        if (
          2 * Math.abs(x) + w > width - 0.8 ||
          2 * Math.abs(y) + h > height - 0.8 ||
          occupied.some((o) => hits(r, o, gap))
        )
          return false;
        labels[n] = [r.x, r.y, 0, size];
        occupied.push(r);
        return true;
      }
      for (let d = gap + 0.01; d < (size === 1.04 ? 3 : 15) && !labels[n]; d += 0.4) {
        const dx = (w + b.w) / 2 + d,
          dy = (h + b.h) / 2 + d;
        for (const shift of [0, w / 2, -w / 2, w, -w])
          if (
            label(b.x + shift, b.y + dy) ||
            label(b.x + shift, b.y - dy) ||
            label(b.x + dx, b.y + shift) ||
            label(b.x - dx, b.y + shift)
          )
            break;
      }
      if (!labels[n] && size === 0.85) {
        for (let y = -height / 2 + h / 2 + 0.4; y < height / 2 && !labels[n]; y += 0.4)
          for (let x = -width / 2 + w / 2 + 0.4; x < width / 2; x += 0.4) if (label(x, y)) break;
      }
      if (labels[n]) break;
    }
    if (!labels[n]) throw new LayoutConflict('无法给 ' + n + ' 留出清晰的位号空间');
  }
  const layers = design.layers === 4 ? 4 : 2;
  const counts = new Map();
  for (const { net } of Object.values(pads)) if (net) counts.set(net, (counts.get(net) ?? 0) + 1);
  const plane = counts.has('GND');
  let innerPowerNet;
  if (layers === 4) {
    const requested = design.innerPowerNet;
    const rail = /^(3V3|3\.3V|VCC_3V3|5V|VBUS|VCC|VDD|VIN)$/i;
    innerPowerNet = typeof requested === 'string' && requested.trim() && counts.has(requested)
      ? requested
      : [...counts].find(([net, n]) => n >= 2 && rail.test(net))?.[0] ?? (plane ? 'GND' : undefined);
  }
  return {
    width,
    height,
    layers,
    innerPowerNet,
    holes,
    footprintHoles,
    ...(dual?{dualRow:true,compactModule:!!design.dip40}:{}),
    pos,
    pads,
    labels,
    footprints,
    notes,
    paths: [],
    vias: [],
    plane,
  };
}
