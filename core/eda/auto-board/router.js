import {distance} from '../../../web/js/geometry.js'
import {GuideError,inside,middle} from './route-zone.js'
// Two-layer, millimetre grid. The geometric gate rechecks the continuous
// segments against the exact library pads after the grid search.
import { checkLayout } from './measure.js';
import {powerNet} from './layout-review.js';
import {signalReview} from './signal-review.js';
const dirs = [
  [1, 0],
  [1, 1],
  [0, 1],
  [-1, 1],
  [-1, 0],
  [-1, -1],
  [0, -1],
  [1, -1],
];
class Queue {
  data = [];
  push(p) {
    const a = this.data;
    let i = a.length;
    while (i > 0) {
      const j = (i - 1) >> 1;
      if (a[j].f <= p.f) break;
      a[i] = a[j];
      i = j;
    }
    a[i] = p;
  }
  pop() {
    const a = this.data,
      p = a[0],
      last = a.pop();
    if (!a.length) return p;
    let i = 0;
    for (;;) {
      let k = 2 * i + 1;
      if (k >= a.length) break;
      if (k + 1 < a.length && a[k + 1].f < a[k].f) k++;
      if (last.f <= a[k].f) break;
      a[i] = a[k];
      i = k;
    }
    a[i] = last;
    return p;
  }
}
export class LayoutConflict extends Error {
  constructor(message, diagnostics = {}) {
    super(message);
    this.diagnostics = {
      drcCount: null,
      ratlineCount: null,
      groups: [],
      sampleViolations: [],
      ...diagnostics,
    };
  }
}
const clean = (x) => +x.toFixed(5);
const isClock = (n) => /HSE|LSE|OSC|XTAL/i.test(n);
const knownPairs = [
  ['USB_DP','USB_DM'], ['USB_D+','USB_D-'], ['D+','D-'], ['DP','DM'],
  ['DP1','DN1'], ['DP2','DN2'], ['CANH','CANL'],
];
const fine = (p) => p.fine || p.minPitchMm <= 0.65 || Math.min(p.w, p.h) <= 0.36;
const mask = (p) => (p.through ? 3 : (p.layer ?? 1));
const xy = (p) => [p.x, p.y];

// Nominal half-grid pad centres can differ by a fraction of a micron after
// library unit conversion. Keep the pin pitch instead of rounding both escape
// lanes inward. This moves a candidate grid node only, never the pad or pin.
function supplyEscapeLanes(pads, pitch, paired) {
  const lanes = new Map();
  const groups = Object.groupBy(pads.filter(p => p.ref && fine(p) && !p.through &&
    powerNet.test(p.net) && !paired.has(p.net)), p => p.ref);
  for (const pins of Object.values(groups)) {
    for (const p of pins) {
      const [across, along] = p.w > p.h ? ['y', 'x'] : ['x', 'y'];
      const coord = p[across] / pitch;
      const lane = Math.floor(coord) + 1;
      if (Math.round(coord) === lane || Math.abs(coord - lane + .5) > .004) continue;
      if (pins.some(q => q.net !== p.net && mask(q) === mask(p) &&
          Math.abs(q[along] - p[along]) < .001 && q[across] < p[across] &&
          p[across] - q[across] <= .651 &&
          Math.abs(q[across] / pitch - Math.round(q[across] / pitch) + .5) <= .004)) {
        lanes.set(p, lane * pitch);
      }
    }
  }
  return lanes;
}

// Prefer clean, low-via escapes first. Retry with different physical costs
// without changing pin assignments, reducing clearance or bypassing DRC.
export function routePolicy(model,attempt=0){
  const denseBoard = model.dualRow || (model._complexBoard ??
    new Set(Object.values(model.pads ?? {}).map(p => p.net).filter(Boolean)).size >= 16)
  if(denseBoard&&!model.onlyNet&&!model.traceWidth&&!model.diffPairs?.length){
    const index=model.compactModule?[3,2,1,0][attempt]:attempt
    const [via,power,bend]=[[3.6,.22,8],[2.5,.18,7],[1.8,.16,7],[1.2,.16,6]][index]||[1.2,.16,6]
    return {via,power,bend,groundEscape:0.16}
  }
  const groundEscape = !attempt && !model.onlyNet && !model.diffPairs?.length && model.footprints ? 0.2 : 0.16
  return {via:attempt===2?4:7,power:attempt===0 ? .36 : attempt===1 ? .28 : .24,bend:6,reverse:attempt===1,groundEscape}
}

// Unknown and special-purpose nets retain their established routing order.
export const ordinarySignal=n=>/^(?:P[A-K]\d{1,2}|GPIO_?\d+|(?:UART\d?_)?[RT]X[D]?|ENC\d+_[AB]|TRK\d+|MOT_STBY)$/i.test(n)
export function nearbyRoute(plan,obstacles,paired,isClock){
  for(const p of obstacles){
    if(!ordinarySignal(p.net)||!['track','via'].includes(p.kind)||paired.has(p.net)||isClock(p.net))continue
    const auto=plan.find(r=>r.net===p.net)
    if(auto&&![...auto.paths,...auto.vias].some(v=>v.locked||v.manual))return auto
  }
}

export async function routeBoard(model, { attempt = 0, signal, onPreview, onRepair, onNet = async () => {}, checkpoint = null, onCheckpoint = null, shouldPause, onPause, branch, expandedLimit = null, seenLimit = 5000000 } = {}) {
  signal?.throwIfAborted();
  let routeStartMs = Date.now();
  async function externalWait(fn,payload){
    if(!fn)return
    const start=Date.now()
    try{await fn(payload)}finally{routeStartMs+=Date.now()-start}
  }
  // Compact dual-row modules and complex multi-net boards use MST branch
  // splitting and PathFinder negotiated-congestion rip-up.
  const all = Object.values(model.pads),
    nets = new Map();
  for (const p of all)
    if (p.net && (!model.onlyNet || p.net === model.onlyNet)) {
      if (!nets.has(p.net)) nets.set(p.net, []);
      nets.get(p.net).push(p);
    }
  const complexBoard = nets.size >= 16;
  // A guided branch contracts exactly one terminal into another. Keep every
  // physical pad as an obstacle and route all other terminals of the net.
  const joined=new Set(checkpoint?.branches?.map(b=>b.from))
  if(joined.size)for(const [n,pads] of nets)nets.set(n,pads.filter(p=>!joined.has(p.id)))
  model._complexBoard = complexBoard;
  const dense = (model.dualRow === true || complexBoard) && !model.onlyNet && !model.traceWidth && !model.diffPairs?.length;
  const complexSearch = dense && !model.dualRow;
  const fanout = complexSearch && model.driveFanout===true && !branch;
  const policy = routePolicy(model, attempt);
  const candidates = model.diffPairs ?? knownPairs.map(([pos,neg])=>({pos,neg}));
  if (!Array.isArray(candidates)) throw Error('差分对格式无效');
  model.diffPairs = candidates.map(pair=>Array.isArray(pair) ? {pos:pair[0],neg:pair[1]} : pair)
    .filter(p=>p && p.pos !== p.neg && nets.has(p.pos) && nets.has(p.neg))
    .map(({pos,neg})=>({pos,neg}));
  const paired = new Set(model.diffPairs.flatMap(({pos,neg})=>[pos,neg]));
  const priority = new Set(model.priorityNets);
  const boost = Number(model.clearanceBoostMm || 0);
  if (!Number.isFinite(boost) || boost < 0) throw Error('布线间距增量无效');
  const rank = (n) => {
    if (isClock(n)) return -1000;
    if (n === 'GND') return dense?3:model.plane?1000:500;
    if (priority.has(n)) return -750;
    if (paired.has(n)) return -500;
    return (!dense && attempt===1?-1:1) * Math.min(499,nets.get(n).length);
  };
  const span=n=>{const a=nets.get(n);return Math.max(...a.map(p=>Math.hypot(p.x-a[0].x,p.y-a[0].y)))};
  const order = [...nets.keys()].sort((a, b) => rank(a) - rank(b) || (dense?span(a)-span(b):0)||a.localeCompare(b));
  const pitch = all.some(fine) ? 0.1 : all.some((p) => Math.min(p.w, p.h) < 0.6) ? 0.125 : 0.2;
  const lanes = !attempt && !branch && !model.onlyNet && !model.traceWidth
    ? supplyEscapeLanes(all, pitch, paired) : new Map();
  const X = Math.ceil(model.width / pitch / 2),
    Y = Math.ceil(model.height / pitch / 2);
  const W = X * 2 + 1,
    H = Y * 2 + 1,
    N = W * H;
  if (!Number.isSafeInteger(N) || N > 4500000) throw new LayoutConflict("布线网格过大");
  const at = (x, y, l = 1) => Math.round(x / pitch) + X + (Y + Math.round(y / pitch)) * W + (l - 1) * N;
  const point = (i) => [clean(((i % W) - X) * pitch), clean((Math.floor((i % N) / W) - Y) * pitch)];
  const layer = (i) => (i < N ? 1 : 2);
  const blocked = new Uint8Array(2 * N),
    cost = new Uint8Array(2 * N),
    neck = new Uint8Array(2 * N);
  const noHole = new Uint8Array(N),
    history = new Uint8Array(2 * N);
  const best = new Float64Array(2 * N),
    parent = new Int32Array(2 * N);
  const drill = 0.3,
    // Preserve the default native via drill, including for narrow tracks.
    diam = dense?0.55:0.65,
    viaRadius = diam / 2;
  // Tentative routes stay private until an entire pass succeeds. Stream each
  // accepted net once so a rejected topology never becomes a saved frame.
  const paths = [...model.paths],
    vias = [...model.vias];
  const shapes = [];
  let width, narrow, net, seen, pass, failedPair;
  const wireWidth = (i) => (neck[i] ? narrow : width);
  function obstacle(x0, y0, x1, y1, kind, r, layers, other = true, small = false) {
    const viaGap = viaRadius + 0.2 + r + boost;
    const margin = Math.max(width / 2 + 0.6 + r + boost, viaGap);
    const minX = Math.max(0, Math.floor((Math.min(x0, x1) - margin) / pitch) + X),
      maxX = Math.min(W - 1, Math.ceil((Math.max(x0, x1) + margin) / pitch) + X);
    const minY = Math.max(0, Math.floor((Math.min(y0, y1) - margin) / pitch) + Y),
      maxY = Math.min(H - 1, Math.ceil((Math.max(y0, y1) + margin) / pitch) + Y);
    const u = x1 - x0,
      v = y1 - y0,
      den = u * u + v * v || 1;
    if (other && layers) shapes.push({ x0, y0, u, v, den, kind, r, layers, small });
    for (let y = minY; y <= maxY; y++)
      for (let x = minX; x <= maxX; x++) {
        const i = y * W + x,
          a = (x - X) * pitch - x0,
          b = (y - Y) * pitch - y0;
        const t = Math.max(0, Math.min(1, (a * u + b * v) / den));
        const dx = kind === 'box' ? Math.max(0, -a, a - u) : a - u * t,
          dy = kind === 'box' ? Math.max(0, -b, b - v) : b - v * t;
        const d = dx * dx + dy * dy;
        if (d < viaGap * viaGap && (other || kind !== 'line')) noHole[i] = 1;
        if (!other) continue;
        for (let k = 0; k < 2; k++)
          if (layers & (1 << k)) {
            const ix = i + k * N;
            const req = wireWidth(ix) / 2 + (small || neck[ix] ? 0.16 : 0.185) + r + boost;
            // Cover the half-diagonal between adjacent samples, including corners.
            if (d < req * req + (pitch * pitch) / 2 - 1e-9) blocked[ix] = 1;
            else if (d < (req + 0.32) ** 2) cost[ix] = Math.max(cost[ix], d < (req + 0.12) ** 2 ? 4 : 1);
          }
      }
  }
  function obstacles(pads) {
    shapes.length = 0;
    blocked.fill(0);
    noHole.fill(0);
    cost.fill(0);
    const preferred = model.preferredLayer ?? (paired.has(net) ? 1 : 0);
    if (preferred) cost.fill(4, preferred === 1 ? N : 0, preferred === 1 ? 2*N : N);
    neck.fill(0);
    const radius = 2 - Math.SQRT2 * pitch;
    if (!isClock(net))
      for (const p of all.filter(fine)) {
        const center = at(p.x, p.y),
          range = Math.ceil(radius / pitch);
        for (let y = -range; y <= range; y++)
          for (let x = -range; x <= range; x++) {
            const i = center + x + y * W;
            if (i < 0 || i >= N) continue;
            const [u, v] = point(i);
            if (Math.hypot(u - p.x, v - p.y) > radius) continue;
            if (mask(p) & 1) neck[i] = 1;
            if (mask(p) & 2) neck[i + N] = 1;
          }
      }
    for (let y = 0; y < H; y++)
      for (let x = 0; x < W; x++) {
        const d = Math.min(
          model.width / 2 - Math.abs(x - X) * pitch,
          model.height / 2 - Math.abs(y - Y) * pitch,
        );
        const i = y * W + x;
        if (d < 0.42 + wireWidth(i) / 2) blocked[i] = 1;
        if (d < 0.42 + wireWidth(i + N) / 2) blocked[i + N] = 1;
        if (d < 0.8) noHole[i] = 1;
      }
    for (const p of all)
      obstacle(
        p.x - p.w / 2,
        p.y - p.h / 2,
        p.x + p.w / 2,
        p.y + p.h / 2,
        'box',
        0,
        mask(p),
        p.net !== net,
        fine(p),
      );
    for (const [x, y] of model.holes ?? []) obstacle(x, y, x, y, 'disc', 3.55, 3);
    for (const h of model.footprintHoles ?? []) {
      if (h.kind === 'disc') obstacle(h.x, h.y, h.x, h.y, 'disc', h.r + 0.18, 3);
      else obstacle(h.x0, h.y0, h.x1, h.y1, 'box', 0.18, 3);
    }
    for (const p of paths)
      obstacle(...p.a, ...p.b, 'line', p.width / 2, p.layer, p.net !== net, p.width <= 0.16);
    for (const p of vias) obstacle(p.x, p.y, p.x, p.y, 'disc', p.diam / 2, 3, p.net !== net);
    for (const [name, [x, y, , size]] of Object.entries(model.labels ?? {}))
      obstacle(
        x - name.length * size * 0.4,
        y - size / 2,
        x + name.length * size * 0.4,
        y + size / 2,
        'box',
        0,
        0,
        false,
      );
    const addCost = (x0, y0, x1, y1, val, layers) => {
      const a0 = Math.max(0, Math.floor(Math.min(x0, x1) / pitch) + X),
        a1 = Math.min(W - 1, Math.ceil(Math.max(x0, x1) / pitch) + X);
      const b0 = Math.max(0, Math.floor(Math.min(y0, y1) / pitch) + Y),
        b1 = Math.min(H - 1, Math.ceil(Math.max(y0, y1) / pitch) + Y);
      for (let y = b0; y <= b1; y++)
        for (let x = a0; x <= a1; x++)
          for (let k = 0; k < 2; k++)
            if (layers & (1 << k)) {
              const ix = y * W + x + k * N;
              cost[ix] = Math.max(cost[ix], val);
            }
    };
    if(soft){
      for(const r of soft){
        if(r.net===net){
          // A sibling branch can share copper, but its drilled holes still
          // need the same clearance they have during a hard-obstacle pass.
          for(const v of r.vias) obstacle(v.x,v.y,v.x,v.y,'disc',v.diam/2,3,false);
          continue;
        }
        for(const p of r.paths){
          const n=Math.max(1,Math.ceil(Math.hypot(p.a[0]-p.b[0],p.a[1]-p.b[1])/.12))
          for(let j=0;j<=n;j++){
            const x=p.a[0]+(p.b[0]-p.a[0])*j/n,y=p.a[1]+(p.b[1]-p.a[1])*j/n
            // This is a provisional route used to choose which branches to rip up.
            // Charging a large cost per sample makes a short crossing cost more
            // than exploring much of the board.
            addCost(x-.30,y-.30,x+.30,y+.30,fanout?65:complexSearch?24:pass>100?160:80,p.layer)
          }
        }
        for(const v of r.vias)addCost(v.x-.46,v.y-.46,v.x+.46,v.y+.46,fanout?95:complexSearch?35:pass>100?220:120,3)
      }
    }
    if (!isClock(net)) {
      for (const p of all) if (isClock(p.net)) {
        const dx = p.w/2 + 0.55, dy = p.h/2 + 0.55;
        addCost(p.x-dx,p.y-dy,p.x+dx,p.y+dy,18,3);
      }
      for (const {a,b,net:other} of paths) if (isClock(other)) {
        const count = Math.ceil(Math.hypot(a[0]-b[0],a[1]-b[1])/0.5) || 1;
        for (let j=0;j<=count;j++) {
          const x=a[0]+(b[0]-a[0])*j/count, y=a[1]+(b[1]-a[1])*j/count;
          addCost(x-0.55,y-0.55,x+0.55,y+0.55,18,3);
        }
      }
    }
    for (const {x,y,r=0.35,layer=3} of model.repairAvoid ?? []) {
      if (!Number.isFinite(x+y+r) || r<=0) continue;
      if (attempt <= 1 || pads.some(p=>Math.hypot(p.x-x,p.y-y)<r+width/2+0.2+boost))
        addCost(x-r,y-r,x+r,y+r,28,layer);
      else obstacle(x,y,x,y,'disc',r,layer);
    }
    for (const p of all) {
      if (!p.net || p.net === net || !fine(p) || p.through) continue;
      if (p.w > p.h) {
        const s = Math.sign(p.x - (p.center?.[0] ?? p.x)) || 1;
        addCost(p.x + s * (p.w / 2), p.y - p.h * 0.45, p.x + s * (p.w / 2 + 1.1), p.y + p.h * 0.45, 16, mask(p));
      } else {
        const s = Math.sign(p.y - (p.center?.[1] ?? p.y)) || 1;
        addCost(p.x - p.w * 0.45, p.y + s * (p.h / 2), p.x + p.w * 0.45, p.y + s * (p.h / 2 + 1.1), 16, mask(p));
      }
    }
    const fineGroups = new Map();
    for (const p of all) if (p.ref && fine(p) && !p.through) (fineGroups.get(p.ref) ?? fineGroups.set(p.ref, []).get(p.ref)).push(p);
    for (const list of fineGroups.values()) {
      if (list.length < 8) continue;
      const lx = Math.min(...list.map((p) => p.x)) + 1.5,
        hx = Math.max(...list.map((p) => p.x)) - 1.5;
      const ly = Math.min(...list.map((p) => p.y)) + 1.5,
        hy = Math.max(...list.map((p) => p.y)) - 1.5;
      if (hx > lx && hy > ly) addCost(lx, ly, hx, hy, dense?3:24, 1);
    }
    const bodyCost = dense ? (pass === 0 ? 12 : 0) : 160;
    if (bodyCost > 0 && pass < 2 && model.footprints) {
      for (const [ref, fp] of Object.entries(model.footprints)) {
        const b = fp?.box;
        if (!b || b.w <= 0 || b.h <= 0 || fp.isEdgeConnector) continue;
        const refPads = all.filter((p) => p.ref === ref);
        const onThisNet = refPads.some((p) => p.net === net);
        if (!onThisNet) {
          const ix = Math.min(0.25, b.w * 0.15),
            iy = Math.min(0.25, b.h * 0.15);
          if (b.w - 2 * ix > 0.1 && b.h - 2 * iy > 0.1) {
            addCost(b.x - b.w / 2 + ix, b.y - b.h / 2 + iy, b.x + b.w / 2 - ix, b.y + b.h / 2 - iy, bodyCost, 1);
          }
        } else if (/^[RCDL]\d/i.test(ref) && refPads.length === 2 && refPads.every((p) => !p.through)) {
          const alongX = Math.abs(refPads[0].x - refPads[1].x) >= Math.abs(refPads[0].y - refPads[1].y);
          const hw = alongX ? b.w * 0.25 : b.w * 0.4;
          const hh = alongX ? b.h * 0.4 : b.h * 0.25;
          if (hw > 0.05 && hh > 0.05) {
            addCost(b.x - hw, b.y - hh, b.x + hw, b.y + hh, bodyCost, 1);
          }
        }
      }
    }
    if (model.plane === true && !dense && net === 'GND' && !model.onlyNet && !model.preferredLayer) {
      for (let i = 0; i < N; i++) cost[i] = Math.min(255, cost[i] + 6);
    }
  }

  // The raster alone cannot certify the off-grid elbow. Bound the closest
  // point between consecutive samples on each of its two straight segments.
  function clearStub(center, elbow, grid, l, w) {
    for (const { x0, y0, u, v, den, kind, r, layers, small } of shapes) {
      if (!(layers & l)) continue;
      const req = r + w / 2 + (small || w <= 0.16 ? 0.16 : 0.185) + boost;
      if (
        Math.max(center[0], grid[0]) < Math.min(x0, x0 + u) - req ||
        Math.min(center[0], grid[0]) > Math.max(x0, x0 + u) + req ||
        Math.max(center[1], grid[1]) < Math.min(y0, y0 + v) - req ||
        Math.min(center[1], grid[1]) > Math.max(y0, y0 + v) + req
      )
        continue;
      for (const [from, to] of [
        [center, elbow],
        [elbow, grid],
      ]) {
        const sx = to[0] - from[0],
          sy = to[1] - from[1];
        const count = Math.ceil(Math.hypot(sx, sy) / 0.04) || 1;
        const limit = req ** 2 + (sx ** 2 + sy ** 2) / (4 * count ** 2);
        for (let k = 0; k <= count; k++) {
          const a = from[0] + (sx * k) / count - x0,
            b = from[1] + (sy * k) / count - y0;
          const t = Math.max(0, Math.min(1, (a * u + b * v) / den));
          const dx = kind === 'box' ? Math.max(0, -a, a - u) : a - u * t;
          const dy = kind === 'box' ? Math.max(0, -b, b - v) : b - v * t;
          if (dx * dx + dy * dy < limit) return false;
        }
      }
    }
    return true;
  }

  const preRoutedNets = new Set(checkpoint?.routedNets ?? []);
  if (checkpoint?.routedPaths?.length) {
    for (const p of checkpoint.routedPaths) paths.push(p);
  }
  if (checkpoint?.routedVias?.length) {
    for (const v of checkpoint.routedVias) vias.push(v);
  }
  const fixedPathCount = paths.length, fixedViaCount = vias.length;
  function collectNearbyObstacles(anchors, radiusMm = 2.5) {
    const pts = anchors.filter(Boolean).map(p => [p.x, p.y]);
    if (!pts.length) return [];
    const near = [];
    const minDist = (x, y) => Math.min(...pts.map(([ax, ay]) => Math.hypot(x - ax, y - ay)));
    for (const p of all) {
      if (anchors.some(a => a?.id === p.id)) continue;
      const d = minDist(p.x, p.y);
      if (d <= radiusMm) near.push({ kind: 'pad', id: p.id, net: p.net || '', distMm: +d.toFixed(3) });
    }
    for (const t of paths) {
      const mx = (t.a[0] + t.b[0]) / 2, my = (t.a[1] + t.b[1]) / 2;
      const d = minDist(mx, my);
      if (d <= radiusMm) near.push({ kind: 'track', net: t.net || '', layer: t.layer, distMm: +d.toFixed(3) });
    }
    for (const v of vias) {
      const d = minDist(v.x, v.y);
      if (d <= radiusMm) near.push({ kind: 'via', net: v.net || '', distMm: +d.toFixed(3) });
    }
    return near.sort((a, b) => a.distMm - b.distMm).slice(0, 12);
  }
  function makeRoutingError(message, failureCode, anchors = [], extra = {}) {
    return new LayoutConflict(message, {
      failureCode,
      endpoints: anchors.filter(Boolean).map(p => p.id),
      nearbyObstacles: collectNearbyObstacles(anchors),
      observationOnly: true,
      isConfirmedRootCause: false,
      ...extra
    });
  }
  let bestCheckpoint;
  function captureCheckpoint(failure = null, anchors = []) {
    if (!onCheckpoint) return;
    const finished = new Set(plan.map(r => r.job));
    const unfinished = new Set(order.filter(job => !finished.has(job)).map(job => dense ? job.name : job));
    const complete = plan.filter(r => !unfinished.has(r.net));
    const routedNets = [...new Set([...preRoutedNets, ...complete.map(r => r.net)])];
    // A failed branch can leave tentative copper behind. Seal only whole nets
    // and keep the best prefix if a rip-up later makes less progress.
    if (!bestCheckpoint || routedNets.length >= bestCheckpoint.routedNets.length) {
      bestCheckpoint = {
        routedNets, remainingNets: [...unfinished],
        routedPaths: [...paths.slice(model.paths.length,fixedPathCount), ...complete.flatMap(r => r.paths)],
        routedVias: [...vias.slice(model.vias.length,fixedViaCount), ...complete.flatMap(r => r.vias)]
      };
    }
    onCheckpoint({
      ...bestCheckpoint,
      ...(checkpoint?.branches?.length?{branches:checkpoint.branches}:{}),
      endpoints: anchors.filter(Boolean).map(p => ({ id: p.id, net: p.net || '', x: p.x, y: p.y, layer: p.layer ?? 1 })),
      retryParams: { attempt, pass, pitchMm: pitch, dense, expandedLimit: expandedLimit ?? Math.min(2 * N, 450000), seenLimit },
      failure
    });
  }

  // Escape along the pad's long axis, preferring the end away from the package.
  // Stop exactly on a grid node. Even a non-grid pad gets a real center segment.
  function access(p, direct = false) {
    const entries = [];
    const center = xy(p);
    if(p.wireTip){
      // A wire tip has no package or lead length. Join a nearby grid point
      // without ever backing up along the user's last segment.
      const [dx,dy]=p.direction
      const i0=at(p.x,p.y,p.layer)
      for(const i of [i0,...dirs.map(([x,y])=>i0+x+y*W)]){
        if(blocked[i]||layer(i)!==p.layer)continue
        const grid=point(i),[a,b]=[grid[0]-p.x,grid[1]-p.y]
        if(a*dx+b*dy< -1e-9)continue
        const k=Math.min(Math.abs(a),Math.abs(b))
        const elbow=[p.x+Math.sign(a)*k,p.y+Math.sign(b)*k]
        if(!clearStub(center,elbow,grid,p.layer,width))continue
        entries.push({i,center,elbow,grid,l:p.layer})
        if(!a&&!b)break
      }
      if(entries.length)return entries
      throw makeRoutingError(net+' 无法从手绘线头安全引出','LOCAL_ESCAPE_BLOCKED',[p])
    }
    const hasOffset = p.center && (Math.abs(p.x - p.center[0]) > 0.01 || Math.abs(p.y - p.center[1]) > 0.01);
    const axis =
      fine(p) || p.through || !hasOffset
        ? p.w > p.h
          ? 0
          : 1
        : Math.abs(p.x - p.center[0]) >= Math.abs(p.y - p.center[1])
          ? 0
          : 1;
    const outward = Math.sign(center[axis] - (p.center?.[axis] ?? 0)) || 1;
    const reach = Math.min(1.1, Math.max(p.w, p.h) / 2 + 0.2);
    for (const l of [1, 2]) {
      if (!(mask(p) & l) || (l === 2 && isClock(net))) continue;
      const distance = outward * reach;
      const offsets = direct ? [0] :
        fine(p) && !p.through
          ? dense
            ? [0, distance, -distance]
            : [distance, distance * 0.75, -distance, 0]
          : !p.through && hasOffset && !p.isEdgeConnector
            ? [outward * Math.min(0.8, Math.max(p.w, p.h) / 2 + 0.25), 0]
            : [0];
      const transverse = lanes.has(p) ? [lanes.get(p), center[1-axis]] : [center[1-axis]];
      escape: for (const offset of offsets) for (const lane of transverse) {
        const end = [...center];
        end[axis] += offset;
        end[1-axis] = lane;
        const i = at(...end, l),
          grid = point(i);
        if (blocked[i]) continue;
        const elbow = [...center];
        elbow[axis] = grid[axis];
        if (!clearStub(center, elbow, grid, l, wireWidth(i))) continue;
        entries.push({ i, center, elbow, grid, l });
        break escape;
      }
    }
    if (!entries.length) throw makeRoutingError(net + ' 无法从 ' + p.id + ' 焊盘安全引出', 'LOCAL_ESCAPE_BLOCKED', [p]);
    return entries;
  }
  function line(a, b, layer, width) {
    // Guided endpoints may have four decimal places after native unit
    // conversion. Preserve their exact leads instead of dropping tiny stubs.
    if (Math.hypot(a[0] - b[0], a[1] - b[1]) >= (branch ? 1e-6 : .005)) paths.push({ net, width, layer, a, b });
  }
  function search(start, goal, targets, reverse = false) {
    failedPair = [start, goal];
    const end = at(goal.x, goal.y),
      gx = end % W,
      gy = Math.floor(end / W),
      q = new Queue();
    const viaPrice = ((polishing?8:!dense&&pass>1?4:fanout?1.4:policy.via) * 10) / pitch;
    best.fill(Infinity);
    // In a dense fanout the same cell can otherwise consume most of the
    // search budget through repeated arrivals. Only close a popped cell.
    const closed=fanout?new Uint8Array(2*N):null
    const hWeight = reverse ? 3 : polishing || !dense ? 1 : fanout ? (soft?1.4:1.12) : complexSearch ? (soft ? 2.5 : 1.6) : 1.25;
    const congestionScale = reverse ? 0.25 : 1;
    function visit(i, g, prev) {
      if (closed?.[i] || blocked[i] || g >= best[i]) return;
      best[i] = g;
      parent[i] = prev;
      const u = Math.abs(gx - (i % W)),
        v = Math.abs(gy - Math.floor((i % N) / W));
      const h = Math.max(u, v) * 10 + Math.min(u, v) * 4;
      q.push({ i, g, f: g + (hWeight === 1 ? h : Math.round(h * hWeight)) });
    }
    for (const { i } of start.entries) visit(i, start.wireTip?Math.round(10*Math.hypot(point(i)[0]-start.x,point(i)[1]-start.y)/pitch):0, -1);
    let expanded = 0;
    const maxExpanded = expandedLimit ?? (dense ? Math.min(2 * N, fanout?48000:140000) : Math.min(2 * N, 300000));
    while (q.data.length) {
      const { i, g } = q.pop();
      if (g !== best[i]) continue;
      if(closed)closed[i]=1
      if (targets.has(i)) {
        const path = [];
        for (let k = i; k !== -1; k = parent[k]) path.push(k);
        return path.reverse();
      }
      if (++expanded > maxExpanded || ++seen > seenLimit) {
        throw makeRoutingError(net + ' 搜索空间过大', 'SEARCH_BUDGET_EXCEEDED', [start, goal], {
          budget: { expanded, expandedLimit: maxExpanded, seen, seenLimit }
        });
      }
      const last = parent[i],
        lastDir = last < 0 || Math.abs(i - last) === N ? 0 : i - last;
      for (const [dx, dy] of dirs) {
        if(last===-1&&start.wireTip&&dx*start.direction[0]+dy*start.direction[1]<-1e-8)continue
        const dir = dx + dy * W,
          j = i + dir;
        if (blocked[j]) continue;
        const bend = lastDir && lastDir !== dir;
        if (bend) {
          const ly = Math.round(lastDir / W),
            lx = lastDir - ly * W;
          if (lx * dx + ly * dy < 0) continue;
        }
        const turn = bend ? Math.round((polishing?10:fanout?2.2:policy.bend) / pitch) : 0;
        visit(j, g + (dx && dy ? 14 : 10) + turn + congestionScale * (cost[j] + history[j]) + (i >= N ? 1 : 0), i);
      }
      if (!noHole[i % N] && !isClock(net)) {
        const j = i >= N ? i - N : i + N;
        const congestion = soft ? congestionScale * (complexSearch ? 2 : 8) * (cost[i] + cost[j]) : 0;
        visit(j, g + viaPrice + congestion, i);
      }
    }
    throw makeRoutingError(net + ' 连接 ' + start.id + ' 到 ' + goal.id + ' 时没有安全通道', 'NO_SAFE_PATH_FOUND', [start, goal], {
      budget: { expanded, expandedLimit: maxExpanded, seen, seenLimit }
    });
  }
  function via(i) {
    const [x, y] = point(i);
    vias.push({ net, x, y, hole: drill, diam });
    obstacle(x, y, x, y, 'disc', viaRadius, 3, false);
  }
  // Collapse short staircases during the final pass. Only use equally wide
  // cells on the same layer, with no increase in obstacle or bend costs.
  function straighten(path) {
    for (let i = 1; i + 2 < path.length; i++) {
      const step = path[i] - path[i - 1]
      if (step === path[i + 1] - path[i] || Math.abs(step) === N) continue
      let left = i - 1, right = i + 1
      while (left > 0 && path[left] - path[left - 1] === step) left--
      const middle = path[right] - path[i]
      if (Math.abs(middle) === N) continue
      while (right + 1 < path.length && path[right + 1] - path[right] === middle) right++
      if (path[right + 1] - path[right] !== step) continue
      while (right + 1 < path.length && path[right + 1] - path[right] === step) right++
      const run = path.slice(left, right + 1)
      const first = run[0]
      if (run.some(cell => wireWidth(cell) !== wireWidth(first))) continue
      const turnsSafely = (a, b) => {
        if (Math.abs(a) === N) return true
        const ay = Math.round(a / W), by = Math.round(b / W)
        return (a - ay * W) * (b - by * W) + ay * by > 0
      }
      if (!turnsSafely(step, middle)) continue
      const middleCount = run.filter((cell,k) => k && cell - run[k-1] === middle).length
      const outerCount = run.length - 1 - middleCount
      const penalty = cells => cells.reduce((sum, cell) => sum + cost[cell], 0)
      for (const middleFirst of [false, true]) {
        const a = middleFirst ? middle : step, b = middleFirst ? step : middle
        if (left && !turnsSafely(first - path[left-1], a)) continue
        if (right + 1 < path.length && !turnsSafely(path[right+1] - path[right], b)) continue
        const pivot = middleFirst ? middleCount : outerCount
        const trial = run.map((_, k) => first + Math.min(k, pivot) * a + Math.max(0,k - pivot) * b)
        if (trial.some(cell => blocked[cell] || wireWidth(cell) !== wireWidth(first))) continue
        if (penalty(trial) > penalty(run)) continue
        path.splice(left, run.length, ...trial)
        break
      }
    }
  }
  function commit(path, targets) {
    if (polishing && !paired.has(net) && !isClock(net)) straighten(path);
    for (const i of path) targets.add(i);
    const size = (k) => Math.min(wireWidth(path[k]), wireWidth(path[k + 1]));
    for (let k = 0; k + 1 < path.length; ) {
      const a = path[k],
        dir = path[k + 1] - a,
        w = size(k);
      k++;
      if (Math.abs(dir) === N) {
        via(a);
        continue;
      }
      while (k + 1 < path.length && path[k + 1] - path[k] === dir && size(k) === w) k++;
      line(point(a), point(path[k]), layer(a), w);
    }
  }
  function routeNet(n, termination) {
    net = n;
    const power = /^(?:GND|VCC|VDD|VBUS|VIN|3V3|5V|\+\d)/.test(n);
    width = isClock(n) || paired.has(n) ? 0.18 : power ? policy.power : 0.2;
    narrow = power && !paired.has(n) ? (n === 'GND' ? policy.groundEscape : 0.16) : 0.15;
    if(dense&&!power)width=narrow;
    if (model.traceWidth) narrow = width = model.traceWidth;
    const pads = nets.get(n);
    obstacles(pads);
    // Bias the second member toward an adjacent lane without relaxing obstacles.
    if(paired.has(n)&&model.profile==='usb'&&attempt===0){
      const pair=model.diffPairs.find(p=>p.pos===n||p.neg===n)
      const sibling=pair.pos===n?pair.neg:pair.pos
      const tracks=paths.filter(p=>p.net===sibling)
      if(tracks.length){
        const near=new Uint8Array(cost.length)
        for(const {a,b,layer:l} of tracks){
          const steps=Math.max(1,Math.ceil(Math.hypot(b[0]-a[0],b[1]-a[1])/pitch))
          for(let j=0;j<=steps;j++){
            const i=at(a[0]+(b[0]-a[0])*j/steps,a[1]+(b[1]-a[1])*j/steps,l)
            const r=Math.ceil(.55/pitch)
            for(let u=-r;u<=r;u++)for(let v=-r;v<=r;v++)if(u*u+v*v<=r*r)near[i+u+v*W]=1
          }
        }
        for(let i=0;i<cost.length;i++)if(!near[i])cost[i]=Math.min(255,cost[i]+5)
      }
    }
    const target = new Set(),
      connected = [],
      todo = [];
    const unique = new Set();
    for (const p of pads) {
      const key = [p.x, p.y, mask(p)].join(',');
      if (unique.has(key)) continue;
      unique.add(key);
      failedPair = [p];
      todo.push({ ...p, entries: access(p, Boolean(termination && termination === p.ref)) });
    }
    const include = (p) => {
      for (const { i, center, elbow, grid, l } of p.entries) {
        const d1 = Math.hypot(center[0] - elbow[0], center[1] - elbow[1]);
        const d2 = Math.hypot(elbow[0] - grid[0], elbow[1] - grid[1]);
        if (d1 < 0.005 || d2 < 0.005) line(center, grid, l, wireWidth(i));
        else {
          line(center, elbow, l, wireWidth(i));
          line(elbow, grid, l, wireWidth(i));
        }
        target.add(i);
      }
      connected.push(p);
    };
    // Expand out of the restricted escape first. Starting on the open side of
    // the board can exhaust the budget trying to approach a single narrow entry.
    if (complexSearch && todo.length === 2 && fine(todo[0]) && !fine(todo[1])) todo.reverse();
    // Connect all GND pads (including through/slot shields) into one connected copper tree.
    include(todo.shift());
    while (todo.length) {
      let distance = Infinity,
        start,
        goal;
      for (const a of todo)
        for (const b of connected) {
          const d = Math.hypot(a.x - b.x, a.y - b.y);
          if (d < distance) {
            distance = d;
            start = a;
            goal = b;
          }
        }
      let path;
      try {
        path = search(start, goal, target);
      } catch (error) {
        if (!complexSearch || !soft || expandedLimit !== null || seen >= seenLimit || !(error instanceof LayoutConflict)) throw error;
        // Give the opposite escape a bounded search before abandoning rip-up.
        // Lower only preference costs. Both searches share the physical mask.
        const fromTree = { ...goal, entries: [...target].map(i => ({ i })) };
        path = search(fromTree, start, new Set(start.entries.map(({ i }) => i)), true).reverse();
      }
      commit(path, target);
      include(start);
      todo.splice(todo.indexOf(start), 1);
    }
  }

  // Penalize occupied channels near the failed connection on subsequent passes.
  function negotiate() {
    const [a, b = a] = failedPair;
    const dx = b.x - a.x,
      dy = b.y - a.y,
      steps = Math.ceil(Math.hypot(dx, dy) / pitch) || 1;
    const radius = Math.ceil(1.6 / pitch);
    for (let t = 0; t <= steps; t++) {
      const i = at(a.x + (dx * t) / steps, a.y + (dy * t) / steps);
      for (let y = -radius; y <= radius; y++)
        for (let x = -radius; x <= radius; x++) {
          const j = i + x + y * W;
          if (j < 0 || j >= N) continue;
          for (const k of [j, j + N]) if (blocked[k] || cost[k]) history[k] = Math.min(80, history[k] + 3);
        }
    }
  }
  // Break multi-pin nets into nearest-neighbour branches. A collision
  // invalidates only the affected branches; the physical net name stays intact.
  if(dense){
  const ports=new Map()
  for(const name of order){
    const list=nets.get(name),rest=list.slice(1),tree=[list[0]]
    const out=[]
    if(list.length<3||isClock(name)){out.push(list)}
    while(list.length>=3&&!isClock(name)&&rest.length){
      let dist=Infinity,best,join
      for(const a of tree)for(const b of rest){
        const d=Math.hypot(a.x-b.x,a.y-b.y)
        if(d<dist){dist=d;best=b;join=a}
      }
      out.push([join,best]);tree.push(best);rest.splice(rest.indexOf(best),1)
    }
    ports.set(name,out)
  }
  const jobs=order.flatMap(n=>ports.get(n).map((pads,i)=>({name:n,pads,i})))
  const len=job=>Math.hypot(job.pads[0].x-job.pads.at(-1).x,job.pads[0].y-job.pads.at(-1).y)
  // Preserve feedback after splitting multi-terminal nets. Previously the
  // length sort silently discarded the failed net's priority on retries.
  const escape=job=>fanout&&len(job)>4&&job.pads.every(fine)?-1:0
  jobs.sort((a,b)=>(isClock(b.name)-isClock(a.name))||
    escape(a)-escape(b)||(!fanout&&(Number(priority.has(b.name))-Number(priority.has(a.name))))||len(a)-len(b))
  order.splice(0,order.length,...jobs)
  }
  let polishing=false
  let soft,current,bestCount=0,lastImprovement=0
  const plan = [];
  const localRepairs=[]
  const recordRepair=(target,lost,retained,reason)=>{
    const released=[...new Set(lost.map(r=>r.net))]
    const info={target,released,retained,reason,pass:pass+1}
    if(localRepairs.length<3)localRepairs.push(info)
    if(released.length&&pass<3)onRepair?.(info)
  }
  let pairTrials = 0;
  // Try the opposite lane first on a terminated multi-drop bus. Starting the
  // resistor at its centre avoids two unnecessary outward escapes. Reconsider
  // only the last two tentative routes, never saved or hand drawn copper.
  function tryBalancedPair(first, second) {
    if (!first || dense || pass > 1 || attempt || model.onlyNet || model.traceWidth ||
        model.preferredLayer || expandedLimit != null || pairTrials >= 2 || seen >= seenLimit / 2 ||
        !paired.has(second.net) || first.vias.length === second.vias.length) return;
    const names = new Set([first.net, second.net]);
    const pair = model.diffPairs.find(p => names.has(p.pos) && names.has(p.neg));
    if (!pair || [...names].some(n => priority.has(n) || nets.get(n).length < 3 ||
        nets.get(n).length > 8 || checkpoint?.branches?.some(b => b.net === n))) return;
    if (paths.slice(0, fixedPathCount).some(p => names.has(p.net)) ||
        vias.slice(0, fixedViaCount).some(p => names.has(p.net))) return;
    const parts = Object.groupBy(all.filter(p => /^R\d+$/i.test(p.ref)), p => p.ref);
    const termination = Object.keys(parts).find(ref => parts[ref].length === 2 &&
      parts[ref].every(p => !p.through && names.has(p.net)) && parts[ref][0].net !== parts[ref][1].net);
    if (!termination) return;
    pairTrials++;
    const head = paths.length - first.paths.length - second.paths.length;
    const holes = vias.length - first.vias.length - second.vias.length;
    const saved = {net, failedPair, seenLimit};
    const length = r => r.paths.reduce((s,p) => s + Math.hypot(p.a[0]-p.b[0],p.a[1]-p.b[1]), 0);
    try {
      paths.length = head;
      vias.length = holes;
      seenLimit = Math.min(seenLimit, seen + 50000);
      routeNet(second.net, termination);
      if (vias.length !== holes) return;
      const split = paths.length;
      routeNet(first.net, termination);
      if (vias.length !== holes) return;
      const view = {...model, paths, vias, diffPairs: [pair]};
      const checked = checkLayout(view);
      // The remainder of the board has not been routed yet.
      if (checked.errors.some(e => e[0] !== 'open' || names.has(e[1]))) return;
      const report = signalReview(view, checked, model.signalRules ?? {});
      const {lenPosMm, lenNegMm, deltaMm} = report.pairs[0];
      const a = length(first), b = length(second);
      if (report.warnings.length || lenPosMm + lenNegMm > a + b ||
          deltaMm > Math.abs(a - b) + 2 * pitch) return;
      first.paths = paths.slice(split);
      second.paths = paths.slice(head, split);
      first.vias = [];
      second.vias = [];
      second.balanced = true;
    } catch (e) {
      if (!(e instanceof LayoutConflict)) throw e;
    } finally {
      net = saved.net;
      failedPair = saved.failedPair;
      seenLimit = saved.seenLimit;
      paths.length = head;
      vias.length = holes;
      paths.push(...first.paths, ...second.paths);
      vias.push(...first.vias, ...second.vias);
    }
  }
  if(branch){
    // This mode is a bounded local query on a private copy. It cannot rip up
    // copper, change placement, route other nets or install a plane/stitches.
    const {start,end,zone}=branch
    net=start.net
    pass=0;seen=0
    width=narrow=branch.width
    obstacles([start,end])
    if(zone?.mode==='avoid')obstacle(zone.x1,zone.y1,zone.x2,zone.y2,'box',0,zone.layer||3)
    const source={...start,entries:access(start)},dest={...end,entries:access(end)}
    const targets=new Set(dest.entries.map(e=>e.i))
    let result
    if(zone&&zone.mode!=='avoid'){
      const [cx,cy]=middle(zone)
      const points=[]
      for(const [dx,dy] of [[0,0],[-.32,0],[.32,0],[0,-.32],[0,.32],[-.32,-.32],[.32,.32],[-.32,.32],[.32,-.32]]){
        for(const l of zone.layer?[zone.layer]:[start.layer||1,3-(start.layer||1)]){
          const i=at(cx+dx*(zone.x2-zone.x1),cy+dy*(zone.y2-zone.y1),l)
          if(!blocked[i]&&inside(point(i),zone)&&!points.includes(i)&&!(l===2&&isClock(net)))points.push(i)
        }
      }
      if(!points.length){
        const collider=all.find(p=>p.net!==net&&(!zone.layer?p.through:mask(p)&zone.layer)&&
          p.x-p.w/2<=zone.x1&&p.x+p.w/2>=zone.x2&&p.y-p.h/2<=zone.y1&&p.y+p.h/2>=zone.y2)
        throw new GuideError(net+' '+(['双层','顶层','底层'][zone.layer])+(collider?'通道被 '+collider.id+' 焊盘覆盖':'通道内未找到可用采样点')+'，请移动或放大选框',middle(zone),'GUIDE_BLOCKED')
      }
      let last
      for(const i of points.slice(0,6)){
        signal?.throwIfAborted()
        const [x,y]=point(i),waypoint={id:'通道',x,y,entries:[{i}]}
        const masked=[]
        try{
          const first=search(source,waypoint,new Set([i]))
          // A second leg that retraces the first makes a disconnected detour
          // look like passage through the zone. Mask its occupied grid nodes.
          for(const k of first.slice(0,-1)){blocked[k]=1;masked.push(k)}
          const second=search(waypoint,dest,targets)
          result=[...first,...second.slice(1)]
          break
        }catch(error){
          if(!(error instanceof LayoutConflict)||error.diagnostics.failureCode==='SEARCH_BUDGET_EXCEEDED')throw error
          last=error
        }finally{for(const k of masked)blocked[k]=0}
      }
      if(!result)throw last
    }else result=search(source,dest,targets)
    const enter=(entry,reverse=false)=>{
      const {center,grid,elbow,l}=entry
      const seq=[center,elbow,grid]
      if(reverse)seq.reverse()
      for(let i=1;i<3;i++){
        const last=paths.length>fixedPathCount&&paths.at(-1)
        // End a grid segment directly on the native pad centre if a rounding
        // offset would create a tiny collinear backtrack at the very end.
        if(reverse&&last&&last.layer===l&&last.b.every((v,k)=>v===seq[i-1][k])&&
           Math.hypot(seq[i][0]-last.b[0],seq[i][1]-last.b[1])<.005&&
           (last.a[0]===last.b[0]&&last.b[0]===seq[i][0]||last.a[1]===last.b[1]&&last.b[1]===seq[i][1])){
          last.b=seq[i]
        }else line(seq[i-1],seq[i],l,width)
      }
    }
    enter(source.entries.find(e=>e.i===result[0]))
    commit(result,new Set())
    enter(dest.entries.find(e=>e.i===result.at(-1)),true)
    return {paths:paths.slice(fixedPathCount),vias:vias.slice(fixedViaCount)}
  }
  if (preRoutedNets.size) {
    const kept = order.filter(n => !preRoutedNets.has(dense ? n.name : n));
    order.splice(0, order.length, ...kept);
  }
  pass=0
  if(shouldPause?.()){
    captureCheckpoint({code:'PAUSED_OR_ABORTED'})
    await externalWait(onPause)
  }
  for (pass = 0; ; pass++) {
    seen = 0;
    try {
      for (const n of order.slice(plan.length)) {
        signal?.throwIfAborted();
        const a = paths.length,
          b = vias.length;
        current=n
        if(dense)nets.set(n.name,n.pads)
        if(plan.length>bestCount){bestCount=plan.length;lastImprovement=pass}
        routeNet(dense?n.name:n);
        const routed = { job:n, net, paths:paths.slice(a), vias:vias.slice(b) };
        tryBalancedPair(plan.at(-1), routed);
        await externalWait(onPreview,{net,paths,vias,pass,index:plan.length+1,total:order.length});
        plan.push(routed);
        await new Promise((r) => setTimeout(r, 0));
        if (!signal?.aborted && shouldPause?.()) {
          captureCheckpoint({ code: 'PAUSED_OR_ABORTED' });
          await externalWait(onPause);
        }
      }
      break;
    } catch (e) {
      if (signal?.aborted) {
        captureCheckpoint({ code: 'PAUSED_OR_ABORTED' }, failedPair ?? []);
        signal.throwIfAborted();
      }
      if (!(e instanceof LayoutConflict)) throw e;
      captureCheckpoint({
        code: e.diagnostics.failureCode || 'ROUTING_FAILED',
        message: e.message,
        endpoints: e.diagnostics.endpoints || failedPair?.map((p) => p.id) || [],
        budget: e.diagnostics.budget || null
      }, failedPair ?? []);
      if(shouldPause?.()){
        await externalWait(onPause)
        signal?.throwIfAborted()
      }
      const timedOut = dense && !model.dualRow && pass >= 8 && Date.now() - routeStartMs > 60000;
      if (timedOut || pass >= (dense ? (model.dualRow ? 180 : fanout?160:60) : 4) || dense && (isClock(net) || pass - lastImprovement >= (model.dualRow ? 40 : fanout?60:20))) {
        e.diagnostics.sampleViolations = [{ net, pins: failedPair?.map((p) => p.id) || [], passes: pass + 1 }];
        throw e;
      }
      if(!dense){
      negotiate();
      // First move only a nearby automatic net behind the blocked net.
      // Never release a clock, pair, confirmed copper, or the frozen prefix.
      const victim=pass<3&&ordinarySignal(net)&&!paired.has(net)&&!isClock(net)&&
        nearbyRoute(plan,e.diagnostics.nearbyObstacles??collectNearbyObstacles(failedPair||[]),paired,isClock)
      if(victim){
        plan.splice(plan.indexOf(victim),1)
        const later=order.slice(plan.length+2)
        order.splice(0,order.length,...plan.map(r=>r.job),net,victim.job,...later)
        recordRepair(net,[victim],plan.length,'邻近通道试让')
      }else{
      const clockCount = order.filter(isClock).length;
      const moveIdx = isClock(net) ? 0 : clockCount;
      order.splice(order.indexOf(net), 1);
      order.splice(moveIdx, 0, net);
      plan.length = pass >= 2 ? 0 : moveIdx;
      }
      }else{
      // Allow a provisional crossing to discover the blocking branches.
      // Clock routes and physical obstacles remain hard constraints.
      if(!fanout&&pass<30)negotiate()
      if(pass>100&&pass%25===0)history.fill(0)
      paths.length=fixedPathCount
      vias.length=fixedViaCount
      const hard=plan.filter(r=>isClock(r.net))
      for(const r of hard){paths.push(...r.paths);vias.push(...r.vias)}
      soft=plan.filter(r=>!isClock(r.net))
      const a=paths.length,b=vias.length
      routeNet(net)
      soft=null
      const route={job:current,net,paths:paths.slice(a),vias:vias.slice(b)}
      const shapes=r=>[...r.paths.map(p=>({x1:p.a[0],y1:p.a[1],x2:p.b[0],y2:p.b[1],layer:p.layer,w:p.width})),...r.vias.map(v=>({x1:v.x,y1:v.y,x2:v.x,y2:v.y,w:v.diam,layer:3}))]
      const ns=shapes(route)
      const lost=plan.filter(r=>r.net!==net&&!isClock(r.net)&&shapes(r).some(p=>ns.some(q=>(p.layer&q.layer)&&distance(p,q)<(p.w+q.w)/2+.156)))
      for(const r of lost)for(const p of shapes(r))for(const q of ns){
        if(!(p.layer&q.layer)||distance(p,q)>=(p.w+q.w)/2+.156)continue
        for(const a of [p,q]){
          const n=Math.ceil(Math.hypot(a.x2-a.x1,a.y2-a.y1)/pitch)||1
          for(let j=0;j<=n;j++){
            const x=a.x1+(a.x2-a.x1)*j/n,y=a.y1+(a.y2-a.y1)*j/n
            const other=a===p?q:p
            if(distance({x1:x,x2:x,y1:y,y2:y},other)>.55)continue
            for(let k=-2;k<=2;k++)for(let h=-2;h<=2;h++)for(const l of [1,2])if(l&p.layer&q.layer){
              const i=at(x,y,l)+k+h*W
              history[i]=Math.min(145,history[i]+(fanout?2:1))
            }
          }
        }
      }
      const rest=order.slice(plan.length+1)
      const retained=plan.filter(r=>!lost.includes(r))
      plan.length=0
      recordRepair(net,lost,retained.length,"试走冲突")
      plan.push(...retained,route)
      order.splice(0,order.length,...plan.map(r=>r.job),...rest,...lost.map(r=>r.job))
      }
      paths.length = fixedPathCount;
      vias.length = fixedViaCount;
      for (const route of plan) {
        paths.push(...route.paths);
        vias.push(...route.vias);
      }
      // A negotiated branch joins the retained plan here and skips the normal
      // successful-search callback. Show the rebuilt copper after rip-up.
      if (dense) await externalWait(onPreview, {net, paths, vias, pass:pass+1, index:plan.length, total:order.length});
    }
  }
  captureCheckpoint();
  let improved=0
  const polishStandard = !dense && !model.onlyNet && !model.traceWidth && !paired.size &&
    !checkpoint && !model.preferredLayer && !expandedLimit && model.footprints && plan.length > 1
  if(dense || polishStandard){
    // Revisit only one branch at a time. Other nets are hard obstacles and the
    // original route is retained unless a legal alternative is strictly better.
    polishing=true
    history.fill(0)
    const length=r=>r.paths.reduce((sum,p)=>sum+Math.hypot(p.a[0]-p.b[0],p.a[1]-p.b[1]),0)
    const score=r=>length(r)+8*r.vias.length+r.paths.length*.45
    const assemble=skip=>{
      paths.length=fixedPathCount
      vias.length=fixedViaCount
      for(const r of plan)if(r!==skip){paths.push(...r.paths);vias.push(...r.vias)}
    }
    for(let round=0;round<(model.dualRow?2:1);round++){
      if(Date.now()-routeStartMs>75000)break
      const originals = new Map()
      for(const r of [...plan].sort((a,b)=>score(b)-score(a))){
        signal?.throwIfAborted()
        if(Date.now()-routeStartMs>75000)break
        if(isClock(r.net)||r.paths.length<3&&!r.vias.length)continue
        if (polishStandard && r.paths.some(p => p.width > .2)) continue
        assemble(r)
        const a=paths.length,b=vias.length
        seen=0
        if(dense)nets.set(r.net,r.job.pads)
        try{routeNet(r.net)}catch(e){if(e instanceof LayoutConflict)continue;throw e}
        const alt={paths:paths.slice(a),vias:vias.slice(b)}
        if(alt.vias.length>r.vias.length||score(alt)>=score(r)-.01||length(alt)>length(r)+(dense?1:0.001))continue
        if (Math.min(...alt.paths.map(p=>p.width)) < Math.min(...r.paths.map(p=>p.width))) continue
        originals.set(r, {paths:r.paths, vias:r.vias})
        Object.assign(r,alt)
        await new Promise(resolve=>setTimeout(resolve,0))
      }
      if(!originals.size){
        assemble()
        break
      }
      // Each trial saw the other branches as hard obstacles. Check the whole
      // assembled board before exposing changes, including the final branch.
      assemble()
      if (checkLayout({...model,paths,vias}).errors.length) {
        for (const [route, original] of originals) Object.assign(route, original)
        assemble()
        break
      }
      improved += originals.size
      onPreview?.({net,paths,vias,pass,index:plan.length,total:plan.length,refine:true})
    }
  }
  model.routing = { pitchMm: pitch, ripUps: pass, improved, localRepairs };
  if (pairTrials) Object.assign(model.routing, {pairTrials, balancedPairs:plan.filter(r => r.balanced).length});
  captureCheckpoint();
  const counts=new Map()
  for(const p of checkpoint?.routedPaths??[])model.paths.push(p);
  for(const v of checkpoint?.routedVias??[])model.vias.push(v);
  for (const route of plan) {
    signal?.throwIfAborted();
    model.paths.push(...route.paths);
    model.vias.push(...route.vias);
    const row=counts.get(route.net)||{net:route.net,lines:0,vias:0}
    row.lines+=route.paths.length
    row.vias+=route.vias.length
    counts.set(route.net,row)
    if(!dense)await onNet(row)
  }
  if(dense)for(const row of counts.values())await onNet(row)
  if (model.layers === 4 && model.plane && !model.onlyNet && model.innerPowerNet && model.innerPowerNet !== 'GND')
    addPowerAnchorVia(model);
  if (model.plane && !model.onlyNet && (model.stitchGnd === true || model.layers === 4 || largePackages(all).length ||
    model.components?.some(c=>(c.pins?.length ?? c.pinCount ?? Object.keys(c.pins??{}).length)>=16)))
    addGndStitchingVias(model);
  return model;
}

function largePackages(pads) {
  return Object.values(Object.groupBy(pads.filter(p=>p.ref),p=>p.ref))
    .filter(group=>new Set(group.map(p=>p.num ?? p.id ?? p)).size >= 16);
}

export function addGndStitchingVias(model) {
  const {width,height,vias} = model;
  if (!model.plane || vias.some(v=>v.stitch && v.net==='GND')) return 0;
  const pads = Object.values(model.pads);
  const packages = largePackages(pads);
  const candidates = [];
  for (const dx of [-1,1]) for (const dy of [-1,1])
    candidates.push([width*dx/4,height*dy/4]);
  for (const group of packages) for (const p of group) {
    if (p.net !== 'GND') continue;
    const [cx,cy] = p.center ?? [0,0];
    const angle = Math.atan2(p.y-cy,p.x-cx);
    candidates.push([p.x+2*Math.cos(angle),p.y+2*Math.sin(angle)]);
  }
  for (const f of [0.35,0.2,0.1]) for (const i of [-1,0,1]) for (const j of [-1,0,1])
    if (i || j) candidates.push([i*f*width,j*f*height]);

  const start = vias.length;
  const limit = Math.min(12,Math.max(4,Math.ceil(width*height/300)));
  for (const [via] of safeStitches(model,'GND',candidates)) {
    vias.push(via);
    if (vias.length-start>=limit) break;
  }
  if (vias.length>start && checkLayout(model).errors.length) {
    const proposed = vias.splice(start);
    if (checkLayout(model).errors.length) return 0;
    for (const v of proposed) {
      vias.push(v);
      if (checkLayout(model).errors.length) vias.pop();
    }
  }
  return vias.length-start;
}

export function addPowerAnchorVia(model) {
  const {innerPowerNet:net,vias,paths} = model;
  const pins = Object.values(model.pads).filter(p=>p.net===net);
  if (pins.some(p=>p.through) || vias.some(v=>v.net===net)) return;
  function* candidates() {
    for (const gap of [0.8,1.2,1.8,2.5]) for (const p of pins) for (const [dx,dy] of dirs) {
      const distance = (dx && dy ? Math.max(p.w,p.h) : dx ? p.w : p.h)/2 + gap;
      yield [p.x+dx*distance,p.y+dy*distance,p];
    }
  }
  // An isolated via would leave a ratline even if the inner pour survived.
  for (const [via,p] of safeStitches(model,net,candidates())) {
    vias.push(via);
    paths.push({net,layer:p.layer??1,width:fine(p)?0.16:0.24,a:xy(p),b:xy(via)});
    if (!checkLayout(model).errors.length) return;
    paths.pop();
    vias.pop();
  }
  model.innerPowerNet = 'GND';
}

function* safeStitches(model,net,candidates) {
  const {width,height,paths,vias,holes=[],footprintHoles=[]} = model;
  const pads = Object.values(model.pads);
  // Keep the whole annulus clear, including on the opposite face. Avoid the
  // unpoured mounting cutouts and fine-pitch pour exclusions on either layer.
  const keepouts = Object.values(Object.groupBy(pads.filter(p=>p.fine && !p.through),p=>p.ref))
    .map(group=>({
      x0:Math.min(...group.map(p=>p.x-p.w/2))-0.45, x1:Math.max(...group.map(p=>p.x+p.w/2))+0.45,
      y0:Math.min(...group.map(p=>p.y-p.h/2))-0.45, y1:Math.max(...group.map(p=>p.y+p.h/2))+0.45,
    }));
  const gap = 0.325 + 0.38 + Number(model.clearanceBoostMm || 0);
  for (const [u,v,pin] of candidates) {
    const x=clean(u), y=clean(v);
    const distance = (a,b)=>Math.hypot(x-a,y-b);
    const box = ({x0,x1,y0,y1})=>Math.hypot(Math.max(x0-x,0,x-x1),Math.max(y0-y,0,y-y1));
    if (Math.min(width/2-Math.abs(x),height/2-Math.abs(y)) < 1.1) continue;
    if (holes.some(([a,b])=>distance(a,b)<4.21 || (Math.abs(x-a)<4.5 && Math.abs(y-b)<4.5))) continue;
    if (footprintHoles.some(h=>h.kind==='disc' ? distance(h.x,h.y)<gap+h.r : box(h)<gap)) continue;
    if (keepouts.some(b=>box(b)<gap) || model.keepouts?.some(b=>box(b)<gap)) continue;
    if (pads.some(p=>Math.hypot(Math.max(0,Math.abs(p.x-x)-p.w/2),Math.max(0,Math.abs(p.y-y)-p.h/2))<gap)) continue;
    if (vias.some(p=>distance(p.x,p.y)<gap+p.diam/2)) continue;
    if (paths.some(({a,b,width})=>{
      const dx=b[0]-a[0], dy=b[1]-a[1];
      const t=Math.max(0,Math.min(1,((x-a[0])*dx+(y-a[1])*dy)/(dx*dx+dy*dy || 1)));
      return distance(a[0]+dx*t,a[1]+dy*t)<gap+width/2;
    })) continue;
    if (Object.entries(model.labels ?? {}).some(([name,[a,b,,size]])=>
      Math.abs(x-a)<name.length*size*0.4+gap && Math.abs(y-b)<size/2+gap)) continue;
    if (model.repairAvoid?.some(z=>distance(z.x,z.y)<(z.r ?? 0.35)+gap)) continue;
    yield [{net,x,y,hole:0.3,diam:0.65,stitch:true},pin];
  }
}
