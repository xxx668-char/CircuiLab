import {scoped} from './erc-drc.js'

const round = (n, p = 1000) => Math.round(Number(n ?? 0) * p) / p || 0
const sameNum = (a, b, tol = 0.01) => Math.abs(Number(a ?? 0) - Number(b ?? 0)) <= tol

function canonicalOutline(board) {
  const chains = board.outline ?? []
  if (!chains.length) {
    return [[round(0, 100), round(0, 100)], [round(board.width, 100), round(0, 100)],
      [round(board.width, 100), round(board.height, 100)], [round(0, 100), round(board.height, 100)]]
      .map(pt => JSON.stringify(pt)).sort()
  }
  const pts = []
  for (const chain of chains) {
    for (const [x, y] of chain) pts.push(JSON.stringify([round(x, 100), round(y, 100)]))
  }
  return [...new Set(pts)].sort()
}

function trackSig(t) {
  const a = [round(t.x1, 100), round(t.y1, 100)]
  const b = [round(t.x2, 100), round(t.y2, 100)]
  const ends = [a, b].sort(([x, y], [u, v]) => x - u || y - v)
  return JSON.stringify([t.net || '', t.layer || '', round(t.width, 1000), ends])
}

function viaSig(v) {
  return JSON.stringify([
    v.net || '',
    v.layer || 'ALL',
    round(v.x, 100),
    round(v.y, 100),
    round(v.w ?? v.diam ?? v.diameter, 1000),
    round(v.drill ?? v.hole, 1000)
  ])
}

function padMap(board) {
  const map = new Map()
  for (const p of board.pads ?? []) {
    const key = `${p.ref || ''}.${String(p.num ?? '')}`
    if (!map.has(key)) map.set(key, [])
    map.get(key).push(p)
  }
  return map
}

function netlistMap(board) {
  const map = new Map()
  for (const p of board.pads ?? []) {
    const key = `${p.ref || ''}.${String(p.num ?? '')}`
    const net = String(p.net || '')
    if (!map.has(key)) map.set(key, new Set())
    map.get(key).add(net)
  }
  return new Map([...map.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([k, v]) => [k, [...v].sort().join('|')]))
}

function isExternalComponent(c, explicitRefs) {
  if (explicitRefs) return explicitRefs.has(c.ref)
  const text = `${c.footprint || ''} ${c.value || ''} ${c.name || ''}`
  return /^[JHP]\d+/i.test(c.ref || '') || /HDR|HEADER|PIN|CONN|TYPE[-_ ]?C|USB|SWD|DIP|SOCKET/i.test(text)
}

function multisetDiff(beforeItems, afterItems) {
  const counts = new Map()
  for (const item of beforeItems) counts.set(item, (counts.get(item) || 0) + 1)
  const added = []
  for (const item of afterItems) {
    const n = counts.get(item) || 0
    if (n > 0) counts.set(item, n - 1)
    else added.push(item)
  }
  const removed = []
  for (const [item, n] of counts.entries()) {
    for (let i = 0; i < n; i++) removed.push(item)
  }
  return { added, removed }
}

function inBbox(obj, bbox) {
  if (!bbox) return true
  if ('x1' in obj) {
    return obj.x1 >= bbox.x1 && obj.x1 <= bbox.x2 && obj.y1 >= bbox.y1 && obj.y1 <= bbox.y2 &&
      obj.x2 >= bbox.x1 && obj.x2 <= bbox.x2 && obj.y2 >= bbox.y1 && obj.y2 <= bbox.y2
  }
  return obj.x >= bbox.x1 && obj.x <= bbox.x2 && obj.y >= bbox.y1 && obj.y <= bbox.y2
}

/**
 * Verify full-board structural invariants across a local edit.
 * Never checks counts alone: compares outline geometry, layer sets, full pad-to-net netlist,
 * external contact coordinates/mapping, out-of-scope components/copper, and rule thresholds.
 */
export function checkBoardInvariants(beforeBoard, afterBoard, options = {}) {
  const { scope = {}, externalRefs = null, rulesBefore = null, rulesAfter = null, allowedMoveRefs = [] } = options
  const violations = []
  const add = (code, target, detail) => violations.push({ code, target, detail })

  // 1. Outline & board dimensions
  if (!sameNum(beforeBoard.width, afterBoard.width, 0.01) || !sameNum(beforeBoard.height, afterBoard.height, 0.01)) {
    add('OUTLINE_CHANGED', 'OUTLINE', `板框尺寸变化：${beforeBoard.width}×${beforeBoard.height} → ${afterBoard.width}×${afterBoard.height} mm`)
  } else {
    const ob = canonicalOutline(beforeBoard)
    const oa = canonicalOutline(afterBoard)
    if (ob.length !== oa.length || ob.some((v, i) => v !== oa[i])) {
      add('OUTLINE_CHANGED', 'OUTLINE', '板框多边形顶点集合发生变化')
    }
  }

  // 2. Copper layer set
  const layersBefore = [...(beforeBoard.layers ?? [])].sort()
  const layersAfter = [...(afterBoard.layers ?? [])].sort()
  if (layersBefore.length !== layersAfter.length || layersBefore.some((l, i) => l !== layersAfter[i])) {
    add('LAYER_SET_CHANGED', 'LAYERS', `铜层集合变化：${layersBefore.join(',')} → ${layersAfter.join(',')}`)
  }

  // 3. Complete pad-to-net netlist
  const netBefore = netlistMap(beforeBoard)
  const netAfter = netlistMap(afterBoard)
  if (netBefore.size !== netAfter.size) {
    add('NETLIST_CHANGED', 'NETLIST', `焊盘网络映射数量变化：${netBefore.size} → ${netAfter.size}`)
  }
  const allPins = new Set([...netBefore.keys(), ...netAfter.keys()])
  for (const pin of allPins) {
    if (!netBefore.has(pin)) add('NETLIST_CHANGED', pin, `新增未授权焊盘映射 ${pin} → ${netAfter.get(pin)}`)
    else if (!netAfter.has(pin)) add('NETLIST_CHANGED', pin, `丢失原焊盘映射 ${pin} → ${netBefore.get(pin)}`)
    else if (netBefore.get(pin) !== netAfter.get(pin)) {
      add('NETLIST_CHANGED', pin, `网络连接变化：${netBefore.get(pin) || 'NC'} → ${netAfter.get(pin) || 'NC'}`)
    }
  }

  // 4. External contact mapping & coordinates
  const explicitExt = externalRefs ? new Set(externalRefs) : null
  const extComps = (beforeBoard.components ?? []).filter(c => isExternalComponent(c, explicitExt))
  const extRefSet = new Set(extComps.map(c => c.ref))
  const padsBeforeByKey = padMap(beforeBoard)
  const padsAfterByKey = padMap(afterBoard)
  let externalContactCount = 0
  for (const [key, bPads] of padsBeforeByKey.entries()) {
    const ref = key.split('.')[0]
    if (!extRefSet.has(ref)) continue
    externalContactCount += bPads.length
    const aPads = padsAfterByKey.get(key) ?? []
    if (bPads.length !== aPads.length) {
      add('EXTERNAL_CONTACT_CHANGED', key, `外部触点数量变化：${bPads.length} → ${aPads.length}`)
      continue
    }
    const bNorm = bPads.map(p => ({ net: p.net || '', layer: p.layer || '', x: round(p.x, 100), y: round(p.y, 100) }))
      .sort((u, v) => u.x - v.x || u.y - v.y || u.layer.localeCompare(v.layer))
    const aNorm = aPads.map(p => ({ net: p.net || '', layer: p.layer || '', x: round(p.x, 100), y: round(p.y, 100) }))
      .sort((u, v) => u.x - v.x || u.y - v.y || u.layer.localeCompare(v.layer))
    for (let i = 0; i < bNorm.length; i++) {
      const bp = bNorm[i], ap = aNorm[i]
      if (bp.net !== ap.net || bp.layer !== ap.layer || !sameNum(bp.x, ap.x, 0.01) || !sameNum(bp.y, ap.y, 0.01)) {
        add('EXTERNAL_CONTACT_CHANGED', key, `外部触点位置/层/网络发生变化：(${bp.x},${bp.y},${bp.layer},${bp.net}) → (${ap.x},${ap.y},${ap.layer},${ap.net})`)
      }
    }
  }

  // 5. Out-of-scope components and copper zero-drift
  const hasScope = Boolean(scope?.refs?.length || scope?.nets?.length || scope?.bboxMm || allowedMoveRefs.length)
  const allowMove = new Set(allowedMoveRefs)
  const compBefore = new Map((beforeBoard.components ?? []).map(c => [c.ref, c]))
  const compAfter = new Map((afterBoard.components ?? []).map(c => [c.ref, c]))
  if (compBefore.size !== compAfter.size) {
    add('COMPONENT_SET_CHANGED', 'COMPONENTS', `器件集合数量变化：${compBefore.size} → ${compAfter.size}`)
  }
  for (const ref of new Set([...compBefore.keys(), ...compAfter.keys()])) {
    const bc = compBefore.get(ref)
    const ac = compAfter.get(ref)
    if (!bc || !ac) {
      add('COMPONENT_SET_CHANGED', ref, !bc ? `新增器件 ${ref}` : `移除器件 ${ref}`)
      continue
    }
    const moved = !sameNum(bc.x, ac.x, 0.01) || !sameNum(bc.y, ac.y, 0.01) ||
      !sameNum(((bc.angle ?? 0) - (ac.angle ?? 0) + 540) % 360 - 180, 0, 0.1) || bc.layer !== ac.layer
    if (moved && hasScope && !allowMove.has(ref) && !(scope.refs?.includes(ref))) {
      add('OUT_OF_SCOPE_COMPONENT_MOVED', ref, `范围外器件 ${ref} 发生移动或旋转`)
    }
  }

  if (scope?.refs?.length || scope?.nets?.length || scope?.bboxMm) {
    const acceptBefore = scoped(beforeBoard, scope)
    const acceptAfter = scoped(afterBoard, scope)
    const outTracksBefore = (beforeBoard.tracks ?? []).filter(t => !(acceptBefore(t) && inBbox(t, scope.bboxMm))).map(trackSig)
    const outTracksAfter = (afterBoard.tracks ?? []).filter(t => !(acceptAfter(t) && inBbox(t, scope.bboxMm))).map(trackSig)
    const td = multisetDiff(outTracksBefore, outTracksAfter)
    if (td.added.length || td.removed.length) {
      add('OUT_OF_SCOPE_COPPER_CHANGED', 'TRACKS', `范围外走线发生变动（新增 ${td.added.length} 段 / 删除 ${td.removed.length} 段）`)
    }
    const outViasBefore = (beforeBoard.vias ?? []).filter(v => !(acceptBefore(v) && inBbox(v, scope.bboxMm))).map(viaSig)
    const outViasAfter = (afterBoard.vias ?? []).filter(v => !(acceptAfter(v) && inBbox(v, scope.bboxMm))).map(viaSig)
    const vd = multisetDiff(outViasBefore, outViasAfter)
    if (vd.added.length || vd.removed.length) {
      add('OUT_OF_SCOPE_COPPER_CHANGED', 'VIAS', `范围外过孔发生变动（新增 ${vd.added.length} 颗 / 删除 ${vd.removed.length} 颗）`)
    }
  }

  // 6. Rule non-relaxation
  if (rulesBefore && rulesAfter) {
    for (const key of ['minClearanceMm', 'minTrackWidthMm', 'minViaDrillMm', 'minAnnularRingMm']) {
      const b = rulesBefore[key]
      const a = rulesAfter[key]
      if (Number.isFinite(b) && Number.isFinite(a) && a < b - 1e-6) {
        add('RULE_RELAXATION_FORBIDDEN', key, `禁止放宽设计规则 ${key}：${b} mm → ${a} mm`)
      }
    }
  }

  const netCount = new Set((beforeBoard.nets ?? []).filter(n => n && !String(n).startsWith('["NET",'))).size ||
    new Set([...netBefore.values()].filter(Boolean)).size
  return {
    ok: violations.length === 0,
    violations,
    summary: {
      widthMm: afterBoard.width,
      heightMm: afterBoard.height,
      layers: (afterBoard.layers ?? []).length,
      netCount,
      externalContactCount,
      viaCountBefore: (beforeBoard.vias ?? []).length,
      viaCountAfter: (afterBoard.vias ?? []).length
    }
  }
}

export function sumNetTrackLengthMm(board, nets) {
  const filter = nets?.length ? new Set(nets) : null
  let total = 0
  for (const t of board.tracks ?? []) {
    if (filter && !filter.has(t.net)) continue
    total += Math.hypot((t.x2 ?? 0) - (t.x1 ?? 0), (t.y2 ?? 0) - (t.y1 ?? 0))
  }
  return round(total, 1000)
}
