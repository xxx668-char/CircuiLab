// Two-layer, millimetre grid. The geometric gate rechecks the continuous
// segments against the exact library pads after the grid search.
import { checkLayout } from './measure.js';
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
const isClock = (n) => /HSE|OSC|XTAL/i.test(n);
const knownPairs = [
  ['USB_DP','USB_DM'], ['USB_D+','USB_D-'], ['D+','D-'], ['DP','DM'],
  ['DP1','DN1'], ['DP2','DN2'], ['CANH','CANL'],
];
const fine = (p) => p.fine || p.minPitchMm <= 0.65 || Math.min(p.w, p.h) <= 0.36;
const mask = (p) => (p.through ? 3 : (p.layer ?? 1));
const xy = (p) => [p.x, p.y];

export async function routeBoard(model, { attempt = 0, signal, onNet = async () => {} } = {}) {
  signal?.throwIfAborted();
  const all = Object.values(model.pads),
    nets = new Map();
  for (const p of all)
    if (p.net && (!model.onlyNet || p.net === model.onlyNet)) {
      if (!nets.has(p.net)) nets.set(p.net, []);
      nets.get(p.net).push(p);
    }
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
    if (n === 'GND') return model.plane ? 1000 : 500;
    if (priority.has(n)) return -750;
    if (paired.has(n)) return -500;
    return (attempt === 1 ? -1 : 1) * Math.min(499,nets.get(n).length);
  };
  const order = [...nets.keys()].sort((a, b) => rank(a) - rank(b) || a.localeCompare(b));
  const pitch = all.some(fine) ? 0.1 : all.some((p) => Math.min(p.w, p.h) < 0.6) ? 0.125 : 0.2;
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
    diam = 0.65,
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
      if (hx > lx && hy > ly) addCost(lx, ly, hx, hy, 24, 1);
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

  // Escape along the pad's long axis, preferring the end away from the package.
  // Stop exactly on a grid node. Even a non-grid pad gets a real center segment.
  function access(p) {
    const entries = [];
    const axis = p.w > p.h ? 0 : 1,
      center = xy(p);
    const outward = Math.sign(center[axis] - (p.center?.[axis] ?? 0)) || 1;
    const reach = Math.min(1.1, Math.max(p.w, p.h) / 2 + 0.2);
    for (const l of [1, 2]) {
      if (!(mask(p) & l) || (l === 2 && isClock(net))) continue;
      const distance = outward * reach;
      for (const offset of fine(p) && !p.through ? [distance, distance * 0.75, -distance, 0] : [0]) {
        const end = [...center];
        end[axis] += offset;
        const i = at(...end, l),
          grid = point(i);
        if (blocked[i]) continue;
        const elbow = [...center];
        elbow[axis] = grid[axis];
        if (!clearStub(center, elbow, grid, l, wireWidth(i))) continue;
        entries.push({ i, center, elbow, grid, l });
        break;
      }
    }
    if (!entries.length) throw new LayoutConflict(net + ' 无法从 ' + p.id + ' 焊盘安全引出');
    return entries;
  }
  function line(a, b, layer, width) {
    if (Math.hypot(a[0] - b[0], a[1] - b[1]) >= 0.005) paths.push({ net, width, layer, a, b });
  }
  function search(start, goal, targets) {
    failedPair = [start, goal];
    const end = at(goal.x, goal.y),
      gx = end % W,
      gy = Math.floor(end / W),
      q = new Queue();
    const viaPrice = ((attempt === 2 || pass > 1 ? 4 : 7) * 10) / pitch;
    best.fill(Infinity);
    function visit(i, g, prev) {
      if (blocked[i] || g >= best[i]) return;
      best[i] = g;
      parent[i] = prev;
      const u = Math.abs(gx - (i % W)),
        v = Math.abs(gy - Math.floor((i % N) / W));
      q.push({ i, g, f: g + Math.max(u, v) * 10 + Math.min(u, v) * 4 });
    }
    for (const { i } of start.entries) visit(i, 0, -1);
    let expanded = 0;
    while (q.data.length) {
      const { i, g } = q.pop();
      if (g !== best[i]) continue;
      if (targets.has(i)) {
        const path = [];
        for (let k = i; k !== -1; k = parent[k]) path.push(k);
        return path.reverse();
      }
      if (++expanded > 450000 || ++seen > 5000000) throw new LayoutConflict(net + ' 搜索空间过大');
      const last = parent[i],
        lastDir = last < 0 || Math.abs(i - last) === N ? 0 : i - last;
      for (const [dx, dy] of dirs) {
        const dir = dx + dy * W,
          j = i + dir;
        if (blocked[j]) continue;
        const bend = lastDir && lastDir !== dir;
        if (bend) {
          const ly = Math.round(lastDir / W),
            lx = lastDir - ly * W;
          if (lx * dx + ly * dy < 0) continue;
        }
        const turn = bend ? Math.round(6 / pitch) : 0;
        visit(j, g + (dx && dy ? 14 : 10) + turn + cost[j] + history[j] + (i >= N ? 1 : 0), i);
      }
      if (!noHole[i % N] && !isClock(net)) visit(i >= N ? i - N : i + N, g + viaPrice, i);
    }
    throw new LayoutConflict(net + ' 连接 ' + start.id + ' 到 ' + goal.id + ' 时没有安全通道');
  }
  function via(i) {
    const [x, y] = point(i);
    vias.push({ net, x, y, hole: drill, diam });
    obstacle(x, y, x, y, 'disc', viaRadius, 3, false);
  }
  function commit(path, targets) {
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
  function routeNet(n) {
    net = n;
    const power = /^(?:GND|VCC|VDD|VBUS|VIN|3V3|5V|\+\d)/.test(n);
    width = isClock(n) || paired.has(n) ? 0.18 : power ? (attempt === 0 ? 0.36 : attempt === 1 ? 0.28 : 0.24) : 0.2;
    narrow = power && !paired.has(n) ? 0.16 : 0.15;
    if (model.traceWidth) narrow = width = model.traceWidth;
    const pads = nets.get(n);
    obstacles(pads);
    const target = new Set(),
      connected = [],
      todo = [];
    const unique = new Set();
    for (const p of pads) {
      const key = [p.x, p.y, mask(p)].join(',');
      if (unique.has(key)) continue;
      unique.add(key);
      failedPair = [p];
      todo.push({ ...p, entries: access(p) });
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
      commit(search(start, goal, target), target);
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
  const plan = [];
  for (pass = 0; ; pass++) {
    seen = 0;
    try {
      for (const n of order.slice(plan.length)) {
        signal?.throwIfAborted();
        const a = paths.length,
          b = vias.length;
        routeNet(n);
        plan.push({ net: n, paths: paths.slice(a), vias: vias.slice(b) });
        await new Promise((r) => setTimeout(r, 0));
      }
      break;
    } catch (e) {
      signal?.throwIfAborted();
      if (!(e instanceof LayoutConflict)) throw e;
      if (pass === 4) {
        e.diagnostics.sampleViolations = [{ net, pins: failedPair.map((p) => p.id), passes: pass + 1 }];
        throw e;
      }
      negotiate();
      const clockCount = order.filter(isClock).length;
      const moveIdx = isClock(net) ? 0 : clockCount;
      order.splice(order.indexOf(net), 1);
      order.splice(moveIdx, 0, net);
      plan.length = pass >= 2 ? 0 : moveIdx;
      paths.length = model.paths.length;
      vias.length = model.vias.length;
      for (const route of plan) {
        paths.push(...route.paths);
        vias.push(...route.vias);
      }
    }
  }
  model.routing = { pitchMm: pitch, ripUps: pass };
  for (const route of plan) {
    signal?.throwIfAborted();
    model.paths.push(...route.paths);
    model.vias.push(...route.vias);
    await onNet({ net: route.net, lines: route.paths.length, vias: route.vias.length });
  }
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
