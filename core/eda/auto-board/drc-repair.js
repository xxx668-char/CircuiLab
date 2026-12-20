import { mm } from './format.js';

const spacing = /clearance|spacing|distance|间距|净距|via on pad/i;
const list = (v) => Array.isArray(v) ? v : [];
export function parseDrcFeedback(input, model = {}) {
  const d = input?.diagnostics ?? input ?? {};
  const message = String(input?.message ?? input?.error ?? (typeof input === 'string' ? input : ''));
  const pads = Object.values(model.pads ?? {}), paths = model.paths ?? [];
  const refs = new Set(), nets = new Set(), zones = new Map();
  const groups = list(d.groups).filter(g => g && g.count !== 0);
  const reasons = groups.map(g => g.name ?? g.rule ?? g);
  let boost = spacing.test([message, ...reasons].join(' ')) ? 0.015 : 0;
  function identify(p) {
    const ref = p?.ref ?? p?.id?.match?.(/^([A-Z]+\d+)\./)?.[1];
    if (ref) refs.add(ref);
    if (p?.net) nets.add(p.net);
  }
  function byId(id) {
    const pad = model.pads?.[id] ?? pads.find(p => p.id === id);
    if (pad) return identify(pad);
    const match = /^([LVS])(\d+)$/.exec(id);
    if (match) identify(({L:paths,V:model.vias,S:model.footprintHoles})[match[1]]?.[+match[2]]);
    else if (/^[A-Z]+\d+\./.test(id)) refs.add(id.split('.')[0]);
  }
  function zone(x,y,layer,reason,r = 0.35) {
    if (!Number.isFinite(x+y)) return;
    const key = [x,y,layer].join(',');
    zones.set(key,{x,y,r,layer,reason});
    let nearest = 3, pad, trace, closest = 0.8;
    for (const p of pads) {
      const distance = Math.hypot(Math.max(0,Math.abs(x-p.x)-(p.w??0)/2),
        Math.max(0,Math.abs(y-p.y)-(p.h??0)/2));
      if (distance < nearest) { nearest = distance; pad = p; }
    }
    for (const p of paths) {
      if (!(layer & (p.layer ?? 3))) continue;
      const [u,v] = p.a, dx = p.b[0]-u, dy = p.b[1]-v;
      const t = Math.max(0,Math.min(1,((x-u)*dx+(y-v)*dy)/(dx*dx+dy*dy || 1)));
      const distance = Math.hypot(x-u-t*dx,y-v-t*dy);
      if (distance < closest) { closest = distance; trace = p; }
    }
    identify(pad);
    identify(trace);
  }
  const samples = [...list(d.sampleViolations),...groups.flatMap(g =>
    [...list(g.items),...list(g.violations),...list(g.errors)].map(item=>({rule:g.name,...item})))];
  for (const v of samples.slice(0,64)) {
    if (!v) continue;
    const reason = [v.rule,v.ruleName,v.type,v.name,v.obj1Type,v.obj2Type,v.message].filter(Boolean).join(' ') || reasons.join(' ') || 'DRC';
    const deficit = Math.abs(Number(v.minDistance)-Number(v.clearance));
    if (spacing.test(reason) || Number.isFinite(deficit)) boost = Math.max(boost,deficit > 0.6 ? 0.02 : 0.015);
    for (const n of [v.net,v.netName,v.obj1Net,v.obj2Net]) if (typeof n === 'string' && n) nets.add(n);
    list(v.pins).forEach(byId);
    const layer = list(v.layerIds ?? [v.layerId]).map(Number).reduce((mask,l)=>mask | (l===1||l===2 ? l : 3),0) || 3;
    const {x,y} = v.position ?? {};
    zone(x == null ? v.xMm : mm(x), y == null ? v.yMm : mm(y),layer,reason,/slot|槽孔/i.test(reason) ? 0.55 : 0.35);
  }
  // Geometry errors already use mm. Preserve both offending primitive IDs and nets.
  let errors = Array.isArray(d) ? d : d.errors;
  if (!errors && message.includes('[[')) {
    try { errors = JSON.parse(message.slice(message.indexOf('[['))); } catch { /* plain routing error */ }
  }
  for (const row of list(errors).slice(0,32)) {
    if (!Array.isArray(row)) continue;
    const [id,net,a,b,other,otherNet,c,f] = row;
    if (id === 'open') {
      nets.add(net);
      list(a).flat().forEach(byId);
      continue;
    }
    byId(id);
    if (net === 'edge') continue;
    boost = Math.max(boost,0.015);
    if (a === 'via on pad') { byId(net); continue; }
    byId(other);
    if (net) nets.add(net);
    if (otherNet) nets.add(otherNet);
    if ([a,b,c,f].every(Array.isArray)) {
      // Use the smaller object's centre as a local hint, even beside a long trace.
      const length = (u,v)=>Math.hypot(u[0]-v[0],u[1]-v[1]);
      const [u,v] = length(a,b)<length(c,f) ? [a,b] : [c,f];
      zone((u[0]+v[0])/2,(u[1]+v[1])/2,3,id+' / '+other);
    }
  }
  for (const [id] of message.matchAll(/\b[A-Z]+\d+\.[\w+-]+(?:#\d+)?/g)) byId(id);
  const routingNet=message.match(/^(\S+) (?:连接|无法从|搜索空间过大)/)?.[1];
  if (routingNet) nets.add(routingNet);
  const ref = message.match(/(?:保证 |给 )([A-Z]+\d+) /)?.[1];
  if (ref) refs.add(ref);
  return {avoidZones:[...zones.values()],extraGapRefs:[...refs],priorityNets:[...nets],
    clearanceBoostMm:boost,widenBoard:/空间不足|位号空间|板边/.test(message),
    ...(d.failureCode?{failureCode:d.failureCode,endpoints:d.endpoints??[],nearbyObstacles:d.nearbyObstacles??[],observationOnly:d.observationOnly===true,isConfirmedRootCause:false}:{}),
    summary:[message,...reasons,'DRC '+(d.drcCount ?? '?')+' / 飞线 '+(d.ratlineCount ?? '?')].filter(Boolean).join(' · ').slice(0,600)};
}

export function buildRepairAttempt(feedback, attempt) {
  return {repairAvoid:feedback?.avoidZones ?? [],extraGapRefs:feedback?.extraGapRefs ?? [],
    priorityNets:feedback?.priorityNets ?? [],clearanceBoostMm:feedback?.clearanceBoostMm ?? 0,
    widenBoard:attempt >= 3};
}
