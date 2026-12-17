// Conservative rectangular pad envelopes. Native DRC also checks the actual filled planes.
export function checkLayout(model) {
  const { pads, paths, vias, holes = [], width, height } = model;
  const dist = ([x, y], [u, v]) => Math.hypot(x - u, y - v);
  const D = ([x, y], [u, v], [a, b]) => {
    const dx = a - u,
      dy = b - v,
      t = Math.max(0, Math.min(1, ((x - u) * dx + (y - v) * dy) / (dx * dx + dy * dy || 1)));
    return dist([x, y], [u + t * dx, v + t * dy]);
  };
  const side = ([x, y], [u, v], [a, b]) => (u - x) * (b - y) - (v - y) * (a - x);
  function seg([a, b], [c, d]) {
    if (side(a, b, c) * side(a, b, d) < 0 && side(c, d, a) * side(c, d, b) < 0) return 0;
    return Math.min(D(a, c, d), D(b, c, d), D(c, a, b), D(d, a, b));
  }
  const obs = [];
  function add(id, type, net, layers, r, a, b = a, pad) {
    let [x, y] = a,
      [u, v] = b,
      ls = [[a, b]],
      has = (p) => false;
    if (type === 'pad' || (type === 'slot' && (x !== u || y !== v))) {
      has = ([i, j]) => x <= i && i <= u && y <= j && j <= v;
      ls = [
        [a, [x, v]],
        [[x, v], b],
        [b, [u, y]],
        [[u, y], a],
      ];
    }
    const n = obs.length;
    const fine =
      type === 'pad' && pad
        ? pad.fine || pad.minPitchMm <= 0.65 || Math.min(pad.w, pad.h) <= 0.36
        : type === 'line' && r <= 0.08;
    obs.push({ n, id, type, layers, net, r, ls, has, a, b, fine, ref: pad?.ref, edge: pad?.isEdgeConnector });
  }
  for (const p of Object.values(pads)) {
    const { id, x, y, w, h, net, through, layer } = p;
    add(id, 'pad', net, through ? 3 : (layer ?? 1), 0, [x - w / 2, y - h / 2], [x + w / 2, y + h / 2], p);
  }
  let stitchVias = 0;
  for (const [i, { net, x, y, diam, stitch }] of vias.entries()) {
    add('V' + i, 'via', net, 3, diam / 2, [x, y]);
    // Only explicit plane stitches depend on the later copper fill. All vias
    // participate in clearance checks; routed GND still needs a complete tree.
    if (model.plane && stitch === true && (net === 'GND' || (model.layers === 4 && net === model.innerPowerNet))) {
      obs.at(-1).planeStitch = true;
      stitchVias++;
    }
  }
  for (const [i, { net, a, b, width, layer }] of paths.entries())
    add('L' + i, 'line', net, layer, width / 2, a, b);
  for (const [i, h] of holes.entries()) add('H' + i, 'hole', '', 3, 3.5, h);
  for (const [i, h] of (model.footprintHoles ?? []).entries()) {
    if (h.kind === 'disc') add('S' + i, 'slot', '', 3, h.r, [h.x, h.y], [h.x, h.y], { ref: h.ref });
    else add('S' + i, 'slot', '', 3, 0, [h.x0, h.y0], [h.x1, h.y1], { ref: h.ref });
  }
  const parent = obs.map((o) => o.n);
  const find = (i) => (parent[i] === i ? i : (parent[i] = find(parent[i])));
  const mins = {};
  let min = 100,
    errors = [];
  for (const a of obs) {
    if (a.type !== 'slot') {
      for (const [x, y] of [a.a, a.b])
        if (Math.min(width / 2 - Math.abs(x), height / 2 - Math.abs(y)) < a.r + 0.42 - 1e-8)
          errors.push([a.id, 'edge']);
    }
    for (const b of obs.slice(0, a.n)) {
      if (!(a.layers & b.layers)) continue;
      // Same-net touching factory pads still participate in connectivity.
      if (a.type === 'pad' && b.type === 'pad' && a.ref && a.ref === b.ref && (!a.net || a.net !== b.net))
        continue;
      if (a.type === 'slot' && b.type === 'slot') continue;
      if (
        ((a.type === 'slot' && b.type === 'pad') || (b.type === 'slot' && a.type === 'pad')) &&
        a.ref &&
        a.ref === b.ref
      )
        continue;
      const d =
        (a.has(b.a) || b.has(a.a) ? 0 : Math.min(...a.ls.flatMap((p) => b.ls.map((q) => seg(p, q))))) -
        a.r -
        b.r;
      if (a.net !== b.net || (a.type === 'via' && b.type === 'pad')) {
        const k = b.type + '-' + a.type;
        if (!mins[k] || mins[k][0] > d) mins[k] = [+d.toFixed(4), a.id, b.id];
      }
      if (a.type === 'slot' || b.type === 'slot') {
        if (d < 0.305 - 1e-8) {
          errors.push([a.id, a.net, a.a, a.b, b.id, b.net, b.a, b.b, +d.toFixed(3)]);
        }
        continue;
      }
      if (a.net && a.net === b.net) {
        if (d < 1e-6) parent[find(a.n)] = find(b.n);
        if (a.type === 'via' && (b.type === 'pad' || b.type === 'via') && d < 0.18)
          errors.push([a.id, b.id, 'via on pad', d]);
      } else {
        min = Math.min(min, d);
        if (d < (a.fine || b.fine ? 0.155 : 0.175) - 1e-8) {
          const msg = [a.id, a.net, a.a, a.b, b.id, b.net, b.a, b.b, +d.toFixed(3)];
          errors.push(msg);
        }
      }
    }
  }
  const groups = Object.values(
    Object.groupBy(
      obs.filter((o) => o.net && !o.planeStitch),
      (o) => o.net,
    ),
  );
  for (const group of groups) {
    const chunks = Object.values(Object.groupBy(group, (o) => find(o.n)));
    if (chunks.length !== 1)
      errors.push(['open', group[0].net, chunks.map((chunk) => chunk.map((o) => o.id))]);
  }
  const length = net => paths.reduce((sum,p)=>sum+(p.net===net ? dist(p.a,p.b) : 0),0);
  const summary = {
    stitchVias,
    diffPairs: (model.diffPairs ?? []).map(({pos,neg})=>{
      const lenPosMm = length(pos), lenNegMm = length(neg);
      return {pos,neg,lenPosMm,lenNegMm,deltaMm:Math.abs(lenPosMm-lenNegMm)};
    }),
    total: paths.length,
    perLayer: [1, 2].map((layer) =>
      paths.filter((p) => p.layer === layer).reduce((s, p) => s + dist(p.a, p.b), 0),
    ),
    vias: vias.length,
    opens: errors.filter(([type]) => type === 'open').length,
    clearanceMm: min,
    mins,
    errors,
  };
  return summary;
}
