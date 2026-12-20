import { mm } from './format.js';
import { LayoutConflict } from './router.js';
import {checkDip40Pads} from './package-fit.js';
const snap = (n) => Math.round(4 * n) / 4;
const snapHalf = (n) => Math.round(2 * n) / 2;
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
  const isEdgeConnector =
    c.edge !== false &&
    Boolean(
      c.edge ||
        /TYPE[-_ ]?C|USB[-_ ]?C|MICRO[-_ ]?USB|USB[-_ ]?MICRO|EDGE[-_ ]?JACK|CONN[-_ ]?TH|XH2\.54|PH2\.0|JST|KF301|TERMINAL|POWER[-_ ]?(?:IN|JACK|HDR)|HEADER|HDR[-_ ]?TH|PIN[-_ ]?HEADER|排针|接线端子/i.test(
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
const powerInputPattern = /^(?:5V|VIN|VBUS|VCC|PWR|\+?(?:9|12|24)V)$/i;
const isTwoPinPassive = (c, pins) => /^[RCDL]\d/i.test(c.ref) && pins.length === 2;
function priority({ c, pins, isEdgeConnector }) {
  if (isEdgeConnector) return 0;
  if (pins.length >= 8 || /^U\d/.test(c.ref)) return 1;
  if (/^[YX]\d/.test(c.ref)) return 2;
  if (c.near || /^C\d/.test(c.ref)) return 3;
  return 4;
}
function connectedNetCount(c, placedNets) {
  let count = 0;
  const seen = new Set();
  for (const net of Object.values(c.pins || {})) {
    if (!net || net === 'GND' || seen.has(net)) continue;
    seen.add(net);
    if (placedNets.has(net)) count++;
  }
  return count;
}
function chooseEdgeRotation(raw, c, edge) {
  if (c.locked || c.fixed) return c.rotation ?? 0;
  const base = extents(raw, c);
  if (base.pins.length < 2) return c.rotation ?? 0;
  const span = (ext) => {
    const xs = ext.pins.map((p) => p.x),
      ys = ext.pins.map((p) => p.y);
    return [Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys)];
  };
  const wantVertical = edge === 'left' || edge === 'right';
  const [bx, by] = span(base);
  if ((wantVertical && by >= bx - 1e-4) || (!wantVertical && bx >= by - 1e-4)) return c.rotation ?? 0;
  for (const r of [0, 90, 180, 270]) {
    if (r === (c.rotation ?? 0)) continue;
    const ext = extents(raw, { ...c, rotation: r });
    const [sx, sy] = span(ext);
    if ((wantVertical && sy >= sx - 1e-4) || (!wantVertical && sx >= sy - 1e-4)) return r;
  }
  return c.rotation ?? 0;
}
function outwardFromHost(ax, ay, hostBox, selfW, selfH, gap = 2.0) {
  const dx = ax - hostBox.x,
    dy = ay - hostBox.y;
  if (Math.abs(dx) < 1e-3 && Math.abs(dy) < 1e-3) return [ax, ay];
  const rx = Math.abs(dx) / Math.max(hostBox.w / 2, 0.5);
  const ry = Math.abs(dy) / Math.max(hostBox.h / 2, 0.5);
  if (rx >= ry) {
    const side = dx >= 0 ? 1 : -1;
    return [snapHalf(hostBox.x + side * (hostBox.w / 2 + selfW / 2 + gap)), snapHalf(ay)];
  }
  const side = dy >= 0 ? 1 : -1;
  return [snapHalf(ax), snapHalf(hostBox.y + side * (hostBox.h / 2 + selfH / 2 + gap))];
}
function targetFor(c, pads, usage, footprints = {}, selfBody = { w: 2, h: 2 }) {
  const nets = Object.values(c.pins).filter((net) => net && net !== 'GND');
  if (!nets.length) return;
  const placed = Object.values(pads);
  const crystal =
    /^C\d/.test(c.ref) &&
    placed.find((p) => /^[YX]\d/.test(p.ref) && oscillator.test(p.net) && nets.includes(p.net));
  if (!c.near && /^[YX]\d/.test(c.ref)) {
    const clockPads = placed.filter(p => oscillator.test(p.net) && nets.includes(p.net));
    const hostRef = clockPads[0]?.ref;
    if (hostRef && clockPads.every(p => p.ref === hostRef)) {
      const host = footprints[hostRef]?.box;
      const x = clockPads.reduce((sum, p) => sum + p.x, 0) / clockPads.length;
      const y = clockPads.reduce((sum, p) => sum + p.y, 0) / clockPads.length;
      if (host) return outwardFromHost(x, y, host, selfBody.w, selfBody.h);
    }
  }
  if (crystal || c.near) {
    const near = crystal?.ref ?? c.near;
    const host = placed.filter((p) => p.ref === near);
    let matching = host.filter((p) => nets.includes(p.net));
    const preferred = matching.filter(
      (p) => /^(?:VDD|VCC|VIN|VOUT)|OSC|HSE|XTAL/i.test(p.pinName) || oscillator.test(p.net),
    );
    if (preferred.length) matching = preferred;
    if (!matching.length && c.near) matching = host;
    if (!matching.length) return;
    return ['x', 'y'].map((k) => snap(matching.reduce((sum, p) => sum + p[k], 0) / matching.length));
  }
  const isBulk =
    /^C\d/.test(c.ref) &&
    Object.values(c.pins).includes('GND') &&
    /储能|输入|bulk|input/i.test(String(c.role || ''));
  if (isBulk) {
    const connPins = placed.filter((p) => p.isEdgeConnector && nets.includes(p.net));
    if (connPins.length) {
      const host = connPins[0].ref;
      const hostBox = footprints[host]?.box;
      const ax = connPins.reduce((s, p) => s + p.x, 0) / connPins.length;
      const ay = connPins.reduce((s, p) => s + p.y, 0) / connPins.length;
      return hostBox ? outwardFromHost(ax, ay, hostBox, selfBody.w, selfBody.h, 2.2) : [snapHalf(ax), snapHalf(ay)];
    }
  }
  // Distribute bypass caps across IC supply banks rather than clustering all at the package origin.
  if (/^C\d/.test(c.ref) && !nets.some((n) => oscillator.test(n))) {
    const icHost = placed.filter((p) => /^U\d/.test(p.ref));
    let matching = icHost.filter((p) => nets.includes(p.net));
    const preferred = matching.filter(
      (p) => /^(?:VDD|VCC|VIN|VOUT)|OSC|HSE|XTAL/i.test(p.pinName) || oscillator.test(p.net),
    );
    if (preferred.length) matching = preferred;
    if (matching.length) {
      const distance = (p) => (usage.get(p.id) ?? 0) * 1000 + Math.hypot(p.x - c.x, p.y - c.y);
      matching.sort((a, b) => distance(a) - distance(b));
      const pick = matching[0];
      usage.set(pick.id, (usage.get(pick.id) ?? 0) + 1);
      const hostBox = footprints[pick.ref]?.box;
      if (hostBox && (hostBox.w >= 2 || hostBox.h >= 2)) {
        return outwardFromHost(pick.x, pick.y, hostBox, selfBody.w, selfBody.h, 2.0);
      }
      return [snapHalf(pick.x), snapHalf(pick.y)];
    }
  }
  // General topological placement for unlocked 2-pin/3-pin components.
  if (!/^(?:[RCDLQ]|FB)\d/i.test(c.ref)) return;
  const matched = placed.filter((p) => nets.includes(p.net));
  if (!matched.length) return;
  const refs = [...new Set(matched.map((p) => p.ref))];
  if (refs.length === 1) {
    const host = refs[0];
    const ax = matched.reduce((s, p) => s + p.x, 0) / matched.length;
    const ay = matched.reduce((s, p) => s + p.y, 0) / matched.length;
    const hostBox = footprints[host]?.box;
    if (hostBox) return outwardFromHost(ax, ay, hostBox, selfBody.w, selfBody.h, 2.0);
    return [snapHalf(ax), snapHalf(ay)];
  }
  const centers = refs.map((ref) => {
    const group = matched.filter((p) => p.ref === ref);
    return [
      group.reduce((s, p) => s + p.x, 0) / group.length,
      group.reduce((s, p) => s + p.y, 0) / group.length,
    ];
  });
  return [
    snapHalf(centers.reduce((s, p) => s + p[0], 0) / centers.length),
    snapHalf(centers.reduce((s, p) => s + p[1], 0) / centers.length),
  ];
}
function scorePassivePose(x, y, pins, pads, hostCenter) {
  const placed = Object.values(pads);
  let cost = 0;
  for (const p of pins) {
    if (!p.net) continue;
    const peers = placed.filter((o) => o.net === p.net);
    if (!peers.length) continue;
    const px = x + p.x,
      py = y + p.y;
    let nearest = peers[0],
      bestD = Infinity;
    for (const o of peers) {
      const d = Math.abs(px - o.x) + Math.abs(py - o.y);
      if (d < bestD) {
        bestD = d;
        nearest = o;
      }
    }
    cost += bestD * (p.net === 'GND' ? 0.35 : 2.5);
    if (p.net !== 'GND' && hostCenter) {
      const cx = x + (pins[0].x + pins[1].x) / 2;
      const cy = y + (pins[0].y + pins[1].y) / 2;
      const padDist = Math.hypot(px - nearest.x, py - nearest.y);
      const centerDist = Math.hypot(cx - nearest.x, cy - nearest.y);
      if (padDist > centerDist + 0.15) cost += 2.2;
    }
  }
  return cost;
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
  let width = design.width + grow,
    height = design.height + grow;
  const items = design.parts
    .map((c) => ({ c, ...extents(raw, c) }))
    .sort((a, b) => priority(a) - priority(b) || b.w * b.h - a.w * a.h);
  if (!dual && !design.fixedSize && repair.widenBoard !== false) {
    const sumArea = items.reduce((s, it) => s + (it.w + 2.2) * (it.h + 2.2), 0);
    const edgeCount = items.filter((it) => it.isEdgeConnector && it.c.edge !== false).length;
    const hasLargeIc = items.some((it) => !it.isEdgeConnector && it.pins.length >= 24);
    if (edgeCount >= 4 && hasLargeIc) {
      width = Math.max(width, 36);
      height = Math.max(height, 44);
    }
    const needArea = sumArea * 2.2;
    if (width * height < needArea) {
      const scale = Math.sqrt(needArea / (width * height));
      width = Math.ceil((width * scale) / 2) * 2;
      height = Math.ceil((height * scale) / 2) * 2;
    }
    if (height > width * 2.2) width = Math.ceil(height / 2.0 / 2) * 2;
    if (width > height * 2.2) height = Math.ceil(width / 2.0 / 2) * 2;
  }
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
    usage = new Map(),
    placedNets = new Set(),
    placedPassives = [],
    edgeCounts = { left: 0, right: 0, top: 0, bottom: 0 };
  const primaryIc = !dual
    ? items
        .filter((it) => !it.isEdgeConnector && /^U\d/i.test(it.c.ref) && it.pins.length >= 4 && !it.c.locked && !it.c.fixed && !it.c.edge)
        .sort((a, b) => b.pins.length - a.pins.length || b.w * b.h - a.w * a.h)[0]?.c.ref
    : undefined;
  // A breakout's header positions should follow the IC pin banks. Place the
  // host first so routing can start with fewer crossings around its escapes.
  const autoHeaders = new Set(items.filter(({ c, pins, isEdgeConnector }) =>
    isEdgeConnector && c.edge === undefined && !c.locked && !c.fixed && pins.length > 1 && pins.every(p => p.through)
      && (pins.every(p => Math.abs(p.x - pins[0].x) < 0.01) || pins.every(p => Math.abs(p.y - pins[0].y) < 0.01)))
    .map(it => it.c.ref));
  const topologyEdges = Boolean(primaryIc && items.find(it => it.c.ref === primaryIc).pins.length >= 24
    && autoHeaders.size >= 4);
  while (items.length) {
    const minPrio = Math.min(...items.map((it) => priority(it)));
    let pickIdx = items.findIndex((it) => priority(it) === minPrio && (!it.c.near || pos[it.c.near]));
    if (pickIdx === -1) pickIdx = items.findIndex(({ c }) => !c.near || pos[c.near]);
    if (pickIdx === -1) pickIdx = 0;
    const hostIndex = topologyEdges ? items.findIndex(it => it.c.ref === primaryIc && (!it.c.near || pos[it.c.near])) : -1;
    if (hostIndex >= 0) {
      pickIdx = hostIndex;
    } else if (minPrio >= 3) {
      let bestScore = -1;
      for (let idx = 0; idx < items.length; idx++) {
        const it = items[idx];
        if (priority(it) !== minPrio || (it.c.near && !pos[it.c.near])) continue;
        const conn = connectedNetCount(it.c, placedNets);
        if (conn > bestScore) {
          bestScore = conn;
          pickIdx = idx;
        }
      }
    }
    let item = items.splice(pickIdx, 1)[0];
    let { c, pins, slots, w, h, body, copper, isEdgeConnector, minPitchMm } = item;
    let [sx, sy] = [(c.x * width) / design.width, (c.y * height) / design.height];
    const isPowerConn =
      isEdgeConnector &&
      (Object.values(c.pins || {}).some((n) => powerInputPattern.test(n)) ||
        /电源|power|vin|vbus|5v/i.test(String(c.role || '')));
    const isAutoEdge = isEdgeConnector && c.edge === undefined && !dual;
    const edgePeers = new Map();
    if (topologyEdges && autoHeaders.has(c.ref)) {
      const hostPins = Object.values(pads).filter(p => p.ref === primaryIc && p.net);
      for (const p of pins) {
        const peers = hostPins.filter(q => q.net === p.net);
        if (peers.length === 1) edgePeers.set(p.num, peers[0]);
      }
    }
    let candidateEdges;
    if (c.edge === false) {
      candidateEdges = [undefined];
    } else if (c.edge) {
      candidateEdges = [c.edge];
    } else if (isAutoEdge) {
      if (isPowerConn && edgeCounts.left === 0) {
        candidateEdges = ['left', 'right', 'bottom', 'top', undefined];
      } else {
        const sides = ['left', 'right', 'top', 'bottom'];
        const tall = height >= width;
        sides.sort((a, b) => {
          const penA = (tall ? (a === 'top' || a === 'bottom' ? 0.5 : 0) : (a === 'left' || a === 'right' ? 0.5 : 0));
          const penB = (tall ? (b === 'top' || b === 'bottom' ? 0.5 : 0) : (b === 'left' || b === 'right' ? 0.5 : 0));
          return edgeCounts[a] + penA - (edgeCounts[b] + penB);
        });
        candidateEdges = [...sides, undefined];
      }
    } else {
      candidateEdges = [undefined];
    }
    const baseC = c;
    const baseItem = item;
    const baseSx = sx, baseSy = sy;
    let best, chosenEdge, bestEdgeScore = Infinity;
    for (const tryEdge of candidateEdges) {
      if (!tryEdge && best) break;
      let edgeBest;
      let edge = tryEdge;
      c = baseC;
      item = baseItem;
      ({ pins, slots, w, h, body, copper, isEdgeConnector, minPitchMm } = item);
      sx = baseSx;
      sy = baseSy;
      if (edge && isEdgeConnector && !dual) {
        const rot = chooseEdgeRotation(raw, c, edge);
        if (rot !== (c.rotation ?? 0)) {
          c = { ...c, rotation: rot };
          item = { c, ...extents(raw, c) };
          ({ pins, slots, w, h, body, copper, isEdgeConnector, minPitchMm } = item);
        }
        if (c.autoCoord && !c.edge) {
          if (edge === 'left' || edge === 'right') sy = 0;
          else sx = 0;
        }
      }
      const ccPad = ccPullDownPad(c, pads);
      const target =
        dual && c.bulk
          ? null
          : ccPad
            ? null
            : c.ref === primaryIc && (c.autoCoord || Math.hypot(sx, sy) > Math.min(width, height) * 0.25)
              ? [0, 0]
              : targetFor(c, pads, usage, footprints, { w, h });
      if (ccPad) [sx, sy] = [(sx + ccPad.x) / 2, (sy + ccPad.y) / 2];
      const passiveOpt =
        !dual && !edge && !c.locked && !c.fixed && isTwoPinPassive(c, pins);
      [sx, sy] = target ?? [passiveOpt ? snapHalf(sx) : snap(sx), passiveOpt ? snapHalf(sy) : snap(sy)];
      const anchor = dual?.rows.includes(c.ref);
      if (anchor) {
        sx = c.x;
        sy = c.y;
      }
      const computeLimits = (extPins, extCopper, extBody, marginMm) => {
        const lim = {};
        for (const [side, size, sign] of [
          ['left', width, -1],
          ['right', width, 1],
          ['bottom', height, -1],
          ['top', height, 1],
        ]) {
          const flush = side === edge;
          const axis = side === 'left' || side === 'right' ? 'x' : 'y';
          const access = Math.max(...extPins.map((p) => sign * p[axis] + (p.net ? 0.6 : 0)));
          lim[side] =
            sign *
            (size / 2 -
              Math.max(
                sign * extCopper[side] + (flush ? 0.42 : marginMm),
                sign * extBody[side] - (flush ? 0.55 : 0),
                access,
              ));
        }
        return lim;
      };
      const safeEdgeMargin = !dual && !edge ? Math.min(2.0, Math.max(0.65, Math.min(width, height) * 0.08)) : 0.55;
      const marginsToTry = safeEdgeMargin > 0.56 ? [safeEdgeMargin, 0.55] : [0.55];
      const rotation = c.rotation ?? 0;
      const orientedEdge = Boolean(edge && edgePeers.size);
      const rotations = passiveOpt ? [rotation, ...[0, 90, 180, 270].filter((r) => r !== rotation)]
        : orientedEdge && c.autoRotation !== false ? [rotation, (rotation + 180) % 360] : [rotation];
      const variants = rotations.map((rotation) => {
        const ext = rotation === (c.rotation ?? 0) ? item : extents(raw, { ...c, rotation });
        return { rotation, ext };
      });
      const hostRef = passiveOpt
        ? Object.values(pads).find((p) => p.net && p.net !== 'GND' && Object.values(c.pins).includes(p.net))?.ref
        : undefined;
      const hostCenter = hostRef ? footprints[hostRef]?.center : undefined;
      const small = target && Math.max(w, h) <= 3.5;
      let score = Infinity;
      for (const marginMm of marginsToTry) {
        if (edgeBest) break;
        const variantLimits = variants.map((v) => ({ ...v, limits: computeLimits(v.ext.pins, v.ext.copper, v.ext.body, marginMm) }));
        const baseLim = variantLimits[0].limits;
        let tsx = sx,
          tsy = sy;
        if (edge === 'left' || edge === 'right') tsx = clean(baseLim[edge]);
        if (edge === 'top' || edge === 'bottom') tsy = clean(baseLim[edge]);
        let firstBestD = Infinity;
        function candidate(x, y, d) {
          for (const { rotation, ext, limits } of variantLimits) {
            if (
              x < limits.left - 0.0001 ||
              x > limits.right + 0.0001 ||
              y < limits.bottom - 0.0001 ||
              y > limits.top + 0.0001
            )
              continue;
            const box = rect(x + ext.body.x, y + ext.body.y, ext.w, ext.h);
            let blocked = false;
            for (const other of boxes) {
              const gap = dual ? 0.62 : (small || other.small) && other.ref ? 1.05 + attempt * 0.3 : 1.15 + attempt * 0.35;
              if (hits(box, other, gap + (!dual && (extra.has(c.ref) || extra.has(other.ref)) ? 0.6 : 0))) {
                blocked = true;
                break;
              }
            }
            if (blocked) continue;
            let value;
            if (passiveOpt) {
              const padCost = scorePassivePose(x, y, ext.pins, pads, hostCenter);
              const anchorDist = Math.hypot(x - tsx, y - tsy);
              const alignBonus = placedPassives.some((p) => Math.abs(x - p.x) < 0.05 || Math.abs(y - p.y) < 0.05) ? -0.45 : 0;
              const dY = height / 2 - Math.abs(y),
                dX = width / 2 - Math.abs(x);
              const mlccEdgeBonus =
                /^C\d/i.test(c.ref) && Math.min(dX, dY) < 3.5
                  ? dY < dX
                    ? ext.w >= ext.h
                      ? -0.25
                      : 0.15
                    : ext.h >= ext.w
                      ? -0.25
                      : 0.15
                  : 0;
              value = anchorDist * 0.8 + padCost + (x !== tsx && y !== tsy ? 0.2 : 0) + alignBonus + mlccEdgeBonus;
            } else if (orientedEdge) {
              const axis = edge === 'left' || edge === 'right' ? 'x' : 'y';
              const tangent = axis === 'x' ? 'y' : 'x';
              const direction = edge === 'left' || edge === 'bottom' ? -1 : 1;
              const host = footprints[primaryIc].center;
              value = edgeCounts[edge] * 3 + Math.hypot(x - tsx, y - tsy) * 0.15;
              for (const p of ext.pins) {
                const peer = edgePeers.get(p.num);
                if (!peer) continue;
                const dx = x + p.x - peer.x, dy = y + p.y - peer.y;
                const nx = peer.x - host[0], ny = peer.y - host[1];
                const projection = direction * (axis === 'x' ? nx : ny) / Math.max(Math.abs(nx), Math.abs(ny), 0.01);
                const along = tangent === 'x' ? dx : dy;
                value += (Math.hypot(dx, dy) + 20 * (1 - projection) + 0.15 * Math.abs(along)) / edgePeers.size;
              }
            } else {
              value = (x - tsx) ** 2 + (y - tsy) ** 2 + (x !== tsx && y !== tsy ? 0.35 : 0);
            }
            if (value < score) {
              score = value;
              edgeBest = { x, y, box, rotation, ext, small };
            }
            if (firstBestD === Infinity) firstBestD = d;
          }
        }
        const max = anchor ? 0 : Math.ceil(Math.max(width, height) * 2);
        for (let d = 0; d <= max; d++) {
          if (passiveOpt) {
            if (firstBestD !== Infinity && d > firstBestD + 6) break;
          } else if (!orientedEdge && (d * d) / 4 > score) {
            break;
          }
          if (edge) {
            for (const v of [d / 2, -d / 2]) {
              if (edge === 'left' || edge === 'right') candidate(tsx, tsy + v, d);
              else candidate(tsx + v, tsy, d);
            }
            continue;
          }
          for (let k = -d; k <= d; k++) {
            candidate(tsx + d / 2, tsy + k / 2, d);
            if (d) candidate(tsx - d / 2, tsy + k / 2, d);
            if (Math.abs(k) !== d) {
              candidate(tsx + k / 2, tsy + d / 2, d);
              candidate(tsx + k / 2, tsy - d / 2, d);
            }
          }
        }
        if (edgeBest && score < bestEdgeScore) {
          best = edgeBest;
          chosenEdge = edge;
          bestEdgeScore = score;
        }
      }
      if (best && !orientedEdge) break;
    }
    if (!best) throw new LayoutConflict('空间不足，无法保证 ' + c.ref + ' 与其他器件、固定孔和板边的间距');
    const edge = chosenEdge;
    if (edge && Object.hasOwn(edgeCounts, edge)) edgeCounts[edge]++;
    const { x, y, box, rotation, ext, small } = best;
    c = { ...c, rotation };
    ({ pins, slots, w, h, body, copper, isEdgeConnector, minPitchMm } = ext);
    boxes.push({ ...box, ref: c.ref, small, edge });
    if (isTwoPinPassive(c, pins)) placedPassives.push({ x, y, ref: c.ref });
    pos[c.ref] = [x, y, c.rotation];
    const center = [box.x, box.y];
    footprints[c.ref] = { center, minPitchMm, isEdgeConnector, edge, box, body, copper, pins };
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
      if (p.net && p.net !== 'GND') placedNets.add(p.net);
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
  // Global recentering and optional compact board fit before silkscreen generation.
  if (!dual && !holes.length && !design.parts.some((p) => p.locked || p.fixed)) {
    const partBoxes = boxes.filter((b) => b.ref);
    const shiftRef = (ref, dx, dy) => {
      if (!dx && !dy) return;
      pos[ref][0] = clean(pos[ref][0] + dx);
      pos[ref][1] = clean(pos[ref][1] + dy);
      const fp = footprints[ref];
      fp.center = [clean(fp.center[0] + dx), clean(fp.center[1] + dy)];
      fp.box = rect(clean(fp.box.x + dx), clean(fp.box.y + dy), fp.box.w, fp.box.h);
      const b = partBoxes.find((o) => o.ref === ref);
      if (b) {
        b.x = fp.box.x;
        b.y = fp.box.y;
      }
      for (const p of Object.values(pads)) {
        if (p.ref !== ref) continue;
        p.x = clean(p.x + dx);
        p.y = clean(p.y + dy);
        p.anchorX = clean(p.anchorX + dx);
        p.anchorY = clean(p.anchorY + dy);
        p.center = fp.center;
      }
      for (const s of footprintHoles) {
        if (s.ref !== ref) continue;
        if (s.kind === 'disc') {
          s.x = clean(s.x + dx);
          s.y = clean(s.y + dy);
        } else {
          s.x0 = clean(s.x0 + dx);
          s.x1 = clean(s.x1 + dx);
          s.y0 = clean(s.y0 + dy);
          s.y1 = clean(s.y1 + dy);
        }
      }
    };
    const bboxOf = (list) => {
      const left = Math.min(...list.map((b) => b.x - b.w / 2));
      const right = Math.max(...list.map((b) => b.x + b.w / 2));
      const bottom = Math.min(...list.map((b) => b.y - b.h / 2));
      const top = Math.max(...list.map((b) => b.y + b.h / 2));
      return { left, right, bottom, top, w: right - left, h: top - bottom, cx: (left + right) / 2, cy: (top + bottom) / 2 };
    };
    if (partBoxes.length) {
      const bb = bboxOf(partBoxes);
      const edgeBoxes = partBoxes.filter((b) => b.edge);
      const hasLR = edgeBoxes.some((b) => b.edge === 'left' || b.edge === 'right');
      const hasTB = edgeBoxes.some((b) => b.edge === 'top' || b.edge === 'bottom');
      const utilization = (bb.w * bb.h) / (width * height);
      const avgMargin = ((width - bb.w) / 2 + (height - bb.h) / 2) / 2;
      if (design.autoFitBoard && !design.fixedSize && (utilization < 0.45 || avgMargin > 5.5)) {
        const nextW = Math.min(width, Math.max(20, Math.ceil((bb.w + 8.5) / 2) * 2));
        const nextH = Math.min(height, Math.max(16, Math.ceil((bb.h + 8.5) / 2) * 2));
        if (nextW < width || nextH < height) {
          const proposedShifts = new Map();
          const nonEdge = partBoxes.filter((b) => !b.edge);
          const core = nonEdge.length ? bboxOf(nonEdge) : bb;
          const dcX = snapHalf(-core.cx);
          const dcY = snapHalf(-core.cy);
          for (const b of partBoxes) {
            const fp = footprints[b.ref];
            let dx = dcX,
              dy = dcY;
            if (b.edge === 'left' || b.edge === 'right') {
              const sign = b.edge === 'left' ? -1 : 1;
              const access = Math.max(...fp.pins.map((p) => sign * p.x + (p.net ? 0.6 : 0)));
              const targetX = sign * (nextW / 2 - Math.max(sign * fp.copper.left * (sign < 0 ? 1 : 0) + sign * fp.copper.right * (sign > 0 ? 1 : 0) + 0.42, sign * (sign < 0 ? fp.body.left : fp.body.right) - 0.55, access));
              dx = clean(targetX - pos[b.ref][0]);
            }
            if (b.edge === 'top' || b.edge === 'bottom') {
              const sign = b.edge === 'bottom' ? -1 : 1;
              const access = Math.max(...fp.pins.map((p) => sign * p.y + (p.net ? 0.6 : 0)));
              const targetY = sign * (nextH / 2 - Math.max(sign * (sign < 0 ? fp.copper.bottom : fp.copper.top) + 0.42, sign * (sign < 0 ? fp.body.bottom : fp.body.top) - 0.55, access));
              dy = clean(targetY - pos[b.ref][1]);
            }
            proposedShifts.set(b.ref, [dx, dy]);
          }
          const movedBoxes = partBoxes.map((b) => {
            const [dx, dy] = proposedShifts.get(b.ref);
            return { ...b, x: b.x + dx, y: b.y + dy };
          });
          const fitsBoard = movedBoxes.every((b) => {
            const padM = b.edge ? 0.3 : 1.0;
            return (
              Math.abs(b.x) + b.w / 2 <= nextW / 2 - padM + 0.05 &&
              Math.abs(b.y) + b.h / 2 <= nextH / 2 - padM + 0.05
            );
          });
          const noClash = movedBoxes.every((a, i) =>
            movedBoxes.slice(0, i).every((b) => !hits(a, b, 1.05)),
          );
          if (fitsBoard && noClash) {
            width = nextW;
            height = nextH;
            for (const b of partBoxes) {
              const [dx, dy] = proposedShifts.get(b.ref);
              shiftRef(b.ref, dx, dy);
            }
          }
        }
      } else {
        const safeMargin = Math.min(2.0, Math.max(0.65, Math.min(width, height) * 0.08));
        const dxRaw = hasLR ? 0 : snapHalf(-bb.cx);
        const dyRaw = hasTB ? 0 : snapHalf(-bb.cy);
        const clampShift = (delta, axis, size) => {
          if (!delta) return 0;
          let lo = -Infinity,
            hi = Infinity;
          for (const b of partBoxes) {
            const half = (axis === 'x' ? b.w : b.h) / 2;
            const m = b.edge ? 0.55 : Math.min(safeMargin, size / 2 - half - Math.abs(b[axis]) >= safeMargin ? safeMargin : 0.55);
            const limit = size / 2 - half - m;
            if (limit < 0) continue;
            lo = Math.max(lo, -limit - b[axis]);
            hi = Math.min(hi, limit - b[axis]);
          }
          return clean(Math.max(lo, Math.min(hi, delta)));
        };
        const dx = clampShift(dxRaw, 'x', width);
        const dy = clampShift(dyRaw, 'y', height);
        if (dx || dy) for (const b of partBoxes) shiftRef(b.ref, dx, dy);
      }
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
