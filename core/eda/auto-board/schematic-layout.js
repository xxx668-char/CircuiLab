// Shared EE schematic layout planner and publication-grade SVG renderer.
// Organizes circuits left-to-right: Power/Input -> Core IC -> Signal/Output chains,
// emitting real orthogonal wires, junction dots, Power/GND port symbols, and title block.

const isGroundNet = (net) => /^(?:GND|AGND|DGND|PGND|VSS)$/i.test(String(net || '').trim())
const isPowerNet = (net) =>
  /^(?:5V|3V3|3\.3V|VCC|VDD|VDDA|AVDD|VBUS|VIN|VOUT|\+?(?:1V8|2V5|9V|12V|24V)|PWR)$/i.test(String(net || '').trim())

function symbolKind(c) {
  const ref = String(c.ref || '').toUpperCase()
  const txt = [c.footprint, c.device, c.role, c.name].join(' ').toUpperCase()
  if (/^[JPX]\d/.test(ref) || /CONN|HDR|HEADER|USB|XH2|PH2|TERMINAL/.test(txt)) return 'connector'
  if (/^U\d/.test(ref) || /LQFP|SOIC|SOP|QFN|TSSOP|DIP|REG|LDO|OPAMP|555|STM32/.test(txt)) return 'ic'
  if (/^LED\d|^D\d/.test(ref) && /LED|发光|RED|GREEN|BLUE|YELLOW/.test(txt)) return 'led'
  if (/^D\d/.test(ref)) return 'diode'
  if (/^R\d/.test(ref)) return 'resistor'
  if (/^C\d/.test(ref)) return 'capacitor'
  if (/^L\d/.test(ref)) return 'inductor'
  return 'ic'
}

const snap = (n) => Math.round(n / 10) * 10

function assignIcSides(part) {
  const entries = Object.entries(part.pins || {})
  const left = [], right = []
  if (entries.length <= 8) {
    for (const [num, net] of entries) {
      const name = String(part.pinNames?.[num] || '').toUpperCase()
      if (/^(?:OUT|Q|TX|MOSI|SCK|DISCH|THRES|CONT|LED|DRV)/.test(name)) right.push([num, net, name])
      else if (/^(?:VCC|VDD|VIN|VBUS|RESET|RST|EN|IN|TRIG|RX|MISO|GND|VSS)/.test(name)) left.push([num, net, name])
      else if (right.length < left.length) right.push([num, net, name])
      else left.push([num, net, name])
    }
    while (left.length === 0 && right.length > 1) left.push(right.shift())
    while (right.length === 0 && left.length > 1) right.push(left.shift())
  } else {
    const half = Math.ceil(entries.length / 2)
    entries.forEach(([num, net], i) => {
      const name = String(part.pinNames?.[num] || '')
      ;(i < half ? left : right).push([num, net, name])
    })
  }
  const sortSide = (arr) => {
    const rank = ([, net]) => (isPowerNet(net) ? 0 : isGroundNet(net) ? 2 : 1)
    return arr.sort((a, b) => rank(a) - rank(b))
  }
  return { left: sortSide(left), right: sortSide(right) }
}

/**
 * Deterministic schematic topology planner in abstract mm-like sheet units (grid = 10 units).
 * Returns { title, width, height, symbols, wires, junctions, powerPorts, netLabels, frames }.
 */
export function planSchematicTopology(design, catalog = []) {
  const catMap = new Map((catalog || []).map((d) => [d.part, d]))
  const rawParts = (design.parts || []).map((c) => {
    const item = catMap.get(c.part) || {}
    return {
      ...c,
      device: c.device || item.name || c.footprint || c.part || c.ref,
      footprint: c.footprint || item.footprint || '',
      role: String(c.role || c.device || ''),
      kind: symbolKind(c),
      pinNames: c.pinNames || Object.fromEntries((item.pins || []).map((p) => [String(p.pinNumber), p.pinName || ''])),
    }
  })

  const connectors = rawParts.filter((p) => p.kind === 'connector')
  const ics = rawParts.filter((p) => p.kind === 'ic')
  const passives = rawParts.filter((p) => !['connector', 'ic'].includes(p.kind))

  // Identify shunt bypass caps (power <-> GND) vs signal/timing/series parts
  const railCaps = []
  const signalPassives = []
  for (const p of passives) {
    const nets = Object.values(p.pins || {}).filter(Boolean)
    const hasPower = nets.some(isPowerNet)
    const hasGnd = nets.some(isGroundNet)
    if (p.kind === 'capacitor' && nets.length === 2 && hasPower && hasGnd) {
      railCaps.push(p)
    } else {
      signalPassives.push(p)
    }
  }

  // Group remaining 2-pin passives into connected series chains (left -> right flow)
  const used = new Set()
  const chains = []
  const getNets = (p) => Object.values(p.pins || {}).filter((n) => n && !isGroundNet(n) && !isPowerNet(n))
  const degree = new Map()
  for (const p of signalPassives) {
    const ns = new Set(getNets(p))
    for (const n of ns) degree.set(n, (degree.get(n) || 0) + 1)
  }
  while (used.size < signalPassives.length) {
    const avail = signalPassives.filter((p) => !used.has(p.ref))
    // Start a chain from a part attached to power/IC-side or lowest shared degree
    const start =
      avail.find((p) => Object.values(p.pins || {}).some(isPowerNet)) ||
      avail.find((p) => getNets(p).some((n) => (degree.get(n) || 0) === 1)) ||
      avail[0]
    const chain = [start]
    used.add(start.ref)
    for (;;) {
      const tail = chain.at(-1)
      const tailNets = getNets(tail)
      const next = signalPassives.find(
        (cand) => !used.has(cand.ref) && getNets(cand).some((n) => tailNets.includes(n)),
      )
      if (!next || chain.length >= 4) break
      chain.push(next)
      used.add(next.ref)
    }
    chains.push(chain)
  }

  const symbols = []
  const wires = []
  const junctions = []
  const powerPorts = []
  const netLabels = []
  const frames = []

  const addWire = (x1, y1, x2, y2, net) => {
    if (Math.hypot(x2 - x1, y2 - y1) < 0.01) return
    wires.push({ x1, y1, x2, y2, net })
  }
  const addPowerPort = (x, y, net, orientation = 'up') => {
    powerPorts.push({ x, y, net, isGnd: isGroundNet(net), orientation })
  }
  const addNetLabel = (x, y, net, align = 'left') => {
    if (!net) return
    netLabels.push({ x, y, net, align })
  }

  // --- ZONE 1: Left Power & Input Rail Block ---
  const railTopY = 170
  const railBotY = 390
  const powerNetName =
    connectors.flatMap((c) => Object.values(c.pins || {})).find(isPowerNet) ||
    railCaps.flatMap((c) => Object.values(c.pins || {})).find(isPowerNet) ||
    'VCC'

  let col1X = 110
  for (const conn of connectors) {
    const entries = Object.entries(conn.pins || {})
    const h = Math.max(80, entries.length * 30 + 30)
    const cy = 280
    const pins = entries.map(([num, net], idx) => {
      const py = cy - ((entries.length - 1) * 30) / 2 + idx * 30
      return { num, name: conn.pinNames?.[num] || num, net, side: 'right', x: col1X + 60, y: py, lx: col1X + 35, ly: py }
    })
    symbols.push({
      ref: conn.ref, device: conn.device, footprint: conn.footprint, role: conn.role, kind: 'connector',
      x: col1X, y: cy, w: 70, h, pins, vertical: false,
    })
    for (const p of pins) {
      if (!p.net) continue
      if (isPowerNet(p.net)) {
        addWire(p.x, p.y, p.x + 50, p.y, p.net)
        addWire(p.x + 50, p.y, p.x + 50, railTopY, p.net)
        addPowerPort(p.x + 50, railTopY - 20, p.net, 'up')
        addWire(p.x + 50, railTopY, p.x + 50, railTopY - 20, p.net)
        junctions.push({ x: p.x + 50, y: railTopY, net: p.net })
      } else if (isGroundNet(p.net)) {
        addWire(p.x, p.y, p.x + 50, p.y, p.net)
        addWire(p.x + 50, p.y, p.x + 50, railBotY, p.net)
        addPowerPort(p.x + 50, railBotY + 20, p.net, 'down')
        addWire(p.x + 50, railBotY, p.x + 50, railBotY + 20, p.net)
        junctions.push({ x: p.x + 50, y: railBotY, net: p.net })
      } else {
        addWire(p.x, p.y, p.x + 60, p.y, p.net)
        addNetLabel(p.x + 64, p.y, p.net, 'left')
      }
    }
    col1X += 160
  }

  let capX = Math.max(250, col1X + 40)
  const capStartX = capX
  if (railCaps.length) {
    const railFirstX = connectors.length ? 220 : capX
    for (const cap of railCaps) {
      const entries = Object.entries(cap.pins || {})
      const topPin = entries.find(([, n]) => isPowerNet(n)) || entries[0]
      const botPin = entries.find(([, n]) => isGroundNet(n)) || entries[1]
      const cy = (railTopY + railBotY) / 2
      const pins = [
        { num: topPin[0], name: '1', net: topPin[1], side: 'top', x: capX, y: cy - 40, lx: capX, ly: cy - 20 },
        { num: botPin[0], name: '2', net: botPin[1], side: 'bottom', x: capX, y: cy + 40, lx: capX, ly: cy + 20 },
      ]
      symbols.push({
        ref: cap.ref, device: cap.device, footprint: cap.footprint, role: cap.role, kind: 'capacitor',
        x: capX, y: cy, w: 48, h: 40, pins, vertical: true,
      })
      addWire(capX, railTopY, capX, cy - 40, topPin[1])
      addWire(capX, cy + 40, capX, railBotY, botPin[1])
      if (capX > railFirstX && capX < capStartX + (railCaps.length - 1) * 110) {
        junctions.push({ x: capX, y: railTopY, net: topPin[1] })
        junctions.push({ x: capX, y: railBotY, net: botPin[1] })
      }
      capX += 110
    }
    const railEndX = capX - 110
    addWire(railFirstX, railTopY, railEndX, railTopY, powerNetName)
    addWire(railFirstX, railBotY, railEndX, railBotY, 'GND')
    if (!connectors.length) {
      addPowerPort(railEndX, railTopY - 20, powerNetName, 'up')
      addWire(railEndX, railTopY, railEndX, railTopY - 20, powerNetName)
      addPowerPort(railEndX, railBotY + 20, 'GND', 'down')
      addWire(railEndX, railBotY, railEndX, railBotY + 20, 'GND')
    }
  }
  const zone1Right = Math.max(360, capX - 40)
  frames.push({ label: '01  电源与输入滤波', x: 40, y: 100, w: zone1Right - 40, h: 360 })

  // --- ZONE 2: Core IC Block ---
  let icX = zone1Right + 190
  let zone2Right = icX + 160
  for (const ic of ics) {
    const { left, right } = assignIcSides(ic)
    const rows = Math.max(left.length, right.length, 2)
    const bodyW = rows > 8 ? 160 : 120
    const bodyH = Math.max(120, rows * 30 + 30)
    const cy = 280
    const pins = []
    left.forEach(([num, net, name], i) => {
      const py = cy - ((left.length - 1) * 30) / 2 + i * 30
      pins.push({ num, name, net, side: 'left', x: icX - bodyW / 2 - 30, y: py, lx: icX - bodyW / 2, ly: py })
    })
    right.forEach(([num, net, name], i) => {
      const py = cy - ((right.length - 1) * 30) / 2 + i * 30
      pins.push({ num, name, net, side: 'right', x: icX + bodyW / 2 + 30, y: py, lx: icX + bodyW / 2, ly: py })
    })
    symbols.push({
      ref: ic.ref, device: ic.device, footprint: ic.footprint, role: ic.role, kind: 'ic',
      x: icX, y: cy, w: bodyW, h: bodyH, pins, vertical: false,
    })
    for (const p of pins) {
      if (!p.net) continue
      const dir = p.side === 'left' ? -1 : 1
      const sameSide = pins.filter((q) => q.side === p.side)
      const isTopEdge = p.y === Math.min(...sameSide.map((q) => q.y))
      const isBotEdge = p.y === Math.max(...sameSide.map((q) => q.y))
      if (isPowerNet(p.net)) {
        const stub = isTopEdge ? 26 : 54
        addWire(p.x, p.y, p.x + dir * stub, p.y, p.net)
        if (isTopEdge) {
          addWire(p.x + dir * stub, p.y, p.x + dir * stub, p.y - 22, p.net)
          addPowerPort(p.x + dir * stub, p.y - 22, p.net, 'up')
        } else {
          addWire(p.x + dir * stub, p.y, p.x + dir * stub, p.y - 16, p.net)
          addPowerPort(p.x + dir * stub, p.y - 16, p.net, 'up')
        }
      } else if (isGroundNet(p.net)) {
        const stub = isBotEdge ? 26 : 54
        addWire(p.x, p.y, p.x + dir * stub, p.y, p.net)
        if (isBotEdge) {
          addWire(p.x + dir * stub, p.y, p.x + dir * stub, p.y + 22, p.net)
          addPowerPort(p.x + dir * stub, p.y + 22, p.net, 'down')
        } else {
          addWire(p.x + dir * stub, p.y, p.x + dir * stub, p.y + 16, p.net)
          addPowerPort(p.x + dir * stub, p.y + 16, p.net, 'down')
        }
      } else {
        addWire(p.x, p.y, p.x + dir * 56, p.y, p.net)
        addNetLabel(p.x + dir * 60, p.y, p.net, dir < 0 ? 'right' : 'left')
      }
    }
    zone2Right = icX + bodyW / 2 + 170
    icX = zone2Right + 190
  }
  if (ics.length) {
    frames.push({ label: '02  核心控制单元', x: zone1Right + 20, y: 100, w: zone2Right - (zone1Right + 20), h: 360 })
  } else {
    zone2Right = zone1Right
  }

  // --- ZONE 3: Signal / Timing / Output Chains (real point-to-point wires) ---
  const zone3X = zone2Right + 20
  let maxChainW = 340
  let chainY = 175
  for (const chain of chains) {
    let cx = zone3X + 140
    let prevOutPin = null
    for (let idx = 0; idx < chain.length; idx++) {
      const part = chain[idx]
      const entries = Object.entries(part.pins || {})
      let leftEntry = entries[0], rightEntry = entries[1] || entries[0]
      if (prevOutPin) {
        const match = entries.find(([, n]) => n === prevOutPin.net)
        if (match) {
          leftEntry = match
          rightEntry = entries.find((e) => e !== match) || match
        }
      } else if (entries.length === 2 && (isGroundNet(leftEntry[1]) || isPowerNet(rightEntry[1]))) {
        ;[leftEntry, rightEntry] = [rightEntry, leftEntry]
      }
      const pins = [
        { num: leftEntry[0], name: part.pinNames?.[leftEntry[0]] || leftEntry[0], net: leftEntry[1], side: 'left', x: cx - 40, y: chainY, lx: cx - 22, ly: chainY },
        { num: rightEntry[0], name: part.pinNames?.[rightEntry[0]] || rightEntry[0], net: rightEntry[1], side: 'right', x: cx + 40, y: chainY, lx: cx + 22, ly: chainY },
      ]
      symbols.push({
        ref: part.ref, device: part.device, footprint: part.footprint, role: part.role, kind: part.kind,
        x: cx, y: chainY, w: 44, h: 24, pins, vertical: false,
      })
      if (idx === 0) {
        const p = pins[0]
        if (isPowerNet(p.net)) {
          addWire(p.x, p.y, p.x - 24, p.y, p.net)
          addWire(p.x - 24, p.y, p.x - 24, p.y - 24, p.net)
          addPowerPort(p.x - 24, p.y - 24, p.net, 'up')
        } else if (isGroundNet(p.net)) {
          addWire(p.x, p.y, p.x - 24, p.y, p.net)
          addWire(p.x - 24, p.y, p.x - 24, p.y + 24, p.net)
          addPowerPort(p.x - 24, p.y + 24, p.net, 'down')
        } else {
          addWire(p.x, p.y, p.x - 60, p.y, p.net)
          addNetLabel(p.x - 64, p.y, p.net, 'right')
        }
      } else {
        // Real horizontal point-to-point wire joining previous output pin to this input pin!
        addWire(prevOutPin.x, prevOutPin.y, pins[0].x, pins[0].y, pins[0].net)
        addNetLabel((prevOutPin.x + pins[0].x) / 2, chainY - 10, pins[0].net, 'center')
      }
      const nextIsConnected = idx + 1 < chain.length && Object.values(chain[idx + 1].pins || {}).includes(pins[1].net)
      if (!nextIsConnected) {
        const p = pins[1]
        if (isPowerNet(p.net)) {
          addWire(p.x, p.y, p.x + 24, p.y, p.net)
          addWire(p.x + 24, p.y, p.x + 24, p.y - 24, p.net)
          addPowerPort(p.x + 24, p.y - 24, p.net, 'up')
        } else if (isGroundNet(p.net)) {
          addWire(p.x, p.y, p.x + 24, p.y, p.net)
          addWire(p.x + 24, p.y, p.x + 24, p.y + 24, p.net)
          addPowerPort(p.x + 24, p.y + 24, p.net, 'down')
        } else {
          addWire(p.x, p.y, p.x + 60, p.y, p.net)
          addNetLabel(p.x + 64, p.y, p.net, 'left')
        }
      }
      prevOutPin = pins[1]
      cx += 160
    }
    maxChainW = Math.max(maxChainW, cx - zone3X + 20)
    chainY += 95
  }
  const sheetH = Math.max(540, snap(Math.max(480, chainY + 60) + 70))
  const sheetW = Math.max(1060, snap(zone3X + maxChainW + 60))
  if (chains.length) {
    frames.push({ label: '03  外围定时与输出电路', x: zone3X, y: 100, w: sheetW - zone3X - 40, h: Math.max(360, chainY - 120) })
  }

  return {
    title: design.name || 'Circuit',
    partCount: rawParts.length,
    netCount: new Set(rawParts.flatMap((p) => Object.values(p.pins || {})).filter(Boolean)).size,
    width: sheetW,
    height: sheetH,
    symbols,
    wires,
    junctions,
    powerPorts,
    netLabels,
    frames,
  }
}

const esc = (s) =>
  String(s ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')

function drawSymbolSvg(s) {
  const out = []
  const stroke = '#991b1b'
  const pinStroke = '#0f766e'
  if (s.kind === 'ic' || s.kind === 'connector') {
    out.push(`<rect x="${s.x - s.w / 2}" y="${s.y - s.h / 2}" width="${s.w}" height="${s.h}" fill="#fffdf5" stroke="${stroke}" stroke-width="2" rx="2"/>`)
    out.push(`<text x="${s.x}" y="${s.y - s.h / 2 - 8}" font-size="12" font-weight="700" fill="#1d4ed8" text-anchor="middle" font-family="monospace">${esc(s.ref)}</text>`)
    out.push(`<text x="${s.x}" y="${s.y + s.h / 2 + 14}" font-size="10" fill="#334155" text-anchor="middle" font-family="monospace">${esc(s.device.slice(0, 18))}</text>`)
  }
  // Pin stubs & labels (drawn after body rect so pin names remain visible inside ICs!)
  for (const p of s.pins) {
    out.push(`<line x1="${p.lx}" y1="${p.ly}" x2="${p.x}" y2="${p.y}" stroke="${pinStroke}" stroke-width="1.6"/>`)
    if (s.kind === 'ic' || s.kind === 'connector') {
      const tx = p.side === 'left' ? p.lx + 5 : p.lx - 5
      const anchor = p.side === 'left' ? 'start' : 'end'
      out.push(`<text x="${tx}" y="${p.ly + 3.5}" font-size="9" fill="#1e293b" text-anchor="${anchor}" font-family="monospace">${esc(p.name || p.num)}</text>`)
      const nx = p.side === 'left' ? p.lx - 6 : p.lx + 6
      const nAnchor = p.side === 'left' ? 'end' : 'start'
      out.push(`<text x="${nx}" y="${p.ly - 4}" font-size="8" fill="#64748b" text-anchor="${nAnchor}" font-family="monospace">${esc(p.num)}</text>`)
    }
  }
  if (s.kind === 'ic' || s.kind === 'connector') {
    // body already rendered above
  } else if (s.kind === 'resistor') {
    out.push(`<rect x="${s.x - 22}" y="${s.y - 8}" width="44" height="16" fill="#fffdf5" stroke="${stroke}" stroke-width="1.8"/>`)
    out.push(`<text x="${s.x}" y="${s.y - 14}" font-size="11" font-weight="700" fill="#1d4ed8" text-anchor="middle" font-family="monospace">${esc(s.ref)}</text>`)
    out.push(`<text x="${s.x}" y="${s.y + 22}" font-size="9.5" fill="#475569" text-anchor="middle" font-family="monospace">${esc(s.device.slice(0, 16))}</text>`)
  } else if (s.kind === 'capacitor') {
    if (s.vertical) {
      out.push(`<line x1="${s.x}" y1="${s.y - 20}" x2="${s.x}" y2="${s.y - 4}" stroke="${stroke}" stroke-width="1.8"/>`)
      out.push(`<line x1="${s.x}" y1="${s.y + 4}" x2="${s.x}" y2="${s.y + 20}" stroke="${stroke}" stroke-width="1.8"/>`)
      out.push(`<line x1="${s.x - 13}" y1="${s.y - 4}" x2="${s.x + 13}" y2="${s.y - 4}" stroke="${stroke}" stroke-width="2.6"/>`)
      out.push(`<line x1="${s.x - 13}" y1="${s.y + 4}" x2="${s.x + 13}" y2="${s.y + 4}" stroke="${stroke}" stroke-width="2.6"/>`)
      out.push(`<text x="${s.x + 17}" y="${s.y - 4}" font-size="11" font-weight="700" fill="#1d4ed8" font-family="monospace">${esc(s.ref)}</text>`)
      out.push(`<text x="${s.x + 17}" y="${s.y + 10}" font-size="9" fill="#475569" font-family="monospace">${esc(s.device.slice(0, 14))}</text>`)
    } else {
      out.push(`<line x1="${s.x - 22}" y1="${s.y}" x2="${s.x - 4}" y2="${s.y}" stroke="${stroke}" stroke-width="1.8"/>`)
      out.push(`<line x1="${s.x + 4}" y1="${s.y}" x2="${s.x + 22}" y2="${s.y}" stroke="${stroke}" stroke-width="1.8"/>`)
      out.push(`<line x1="${s.x - 4}" y1="${s.y - 12}" x2="${s.x - 4}" y2="${s.y + 12}" stroke="${stroke}" stroke-width="2.6"/>`)
      out.push(`<line x1="${s.x + 4}" y1="${s.y - 12}" x2="${s.x + 4}" y2="${s.y + 12}" stroke="${stroke}" stroke-width="2.6"/>`)
      out.push(`<text x="${s.x}" y="${s.y - 17}" font-size="11" font-weight="700" fill="#1d4ed8" text-anchor="middle" font-family="monospace">${esc(s.ref)}</text>`)
      out.push(`<text x="${s.x}" y="${s.y + 24}" font-size="9.5" fill="#475569" text-anchor="middle" font-family="monospace">${esc(s.device.slice(0, 14))}</text>`)
    }
  } else if (s.kind === 'led' || s.kind === 'diode') {
    out.push(`<polygon points="${s.x - 10},${s.y - 10} ${s.x - 10},${s.y + 10} ${s.x + 9},${s.y}" fill="#fee2e2" stroke="${stroke}" stroke-width="1.8"/>`)
    out.push(`<line x1="${s.x + 9}" y1="${s.y - 10}" x2="${s.x + 9}" y2="${s.y + 10}" stroke="${stroke}" stroke-width="2.4"/>`)
    out.push(`<line x1="${s.x - 22}" y1="${s.y}" x2="${s.x - 10}" y2="${s.y}" stroke="${stroke}" stroke-width="1.8"/>`)
    out.push(`<line x1="${s.x + 9}" y1="${s.y}" x2="${s.x + 22}" y2="${s.y}" stroke="${stroke}" stroke-width="1.8"/>`)
    if (s.kind === 'led') {
      out.push(`<path d="M${s.x - 2},${s.y - 12}l6,-8m-3,0h3v3" fill="none" stroke="#dc2626" stroke-width="1.4"/>`)
      out.push(`<path d="M${s.x + 5},${s.y - 10}l6,-8m-3,0h3v3" fill="none" stroke="#dc2626" stroke-width="1.4"/>`)
    }
    out.push(`<text x="${s.x}" y="${s.y - 25}" font-size="11" font-weight="700" fill="#1d4ed8" text-anchor="middle" font-family="monospace">${esc(s.ref)}</text>`)
    out.push(`<text x="${s.x}" y="${s.y + 24}" font-size="9.5" fill="#475569" text-anchor="middle" font-family="monospace">${esc(s.device.slice(0, 14))}</text>`)
  } else {
    out.push(`<path d="M${s.x - 22},${s.y}h4c0,-8 9,-8 9,0c0,-8 9,-8 9,0c0,-8 9,-8 9,0c0,-8 9,-8 9,0h4" fill="none" stroke="${stroke}" stroke-width="1.8"/>`)
    out.push(`<text x="${s.x}" y="${s.y - 14}" font-size="11" font-weight="700" fill="#1d4ed8" text-anchor="middle" font-family="monospace">${esc(s.ref)}</text>`)
  }
  return out.join('')
}

export function renderSchematicSvg(topo, { formatLabel = 'CircuiLab' } = {}) {
  const { width: W, height: H } = topo
  const grid = `<defs><pattern id="schGrid" width="20" height="20" patternUnits="userSpaceOnUse"><path d="M20 0H0V20" fill="none" stroke="#e2e8f0" stroke-width="0.6"/></pattern></defs>`
  const border = `<rect x="20" y="20" width="${W - 40}" height="${H - 40}" fill="none" stroke="#1e293b" stroke-width="2"/>` +
    `<rect x="26" y="26" width="${W - 52}" height="${H - 52}" fill="none" stroke="#475569" stroke-width="0.9"/>`
  const titleBlock = `<g transform="translate(${W - 310} ${H - 86})">` +
    `<rect width="284" height="60" fill="#f8fafc" stroke="#1e293b" stroke-width="1.4"/>` +
    `<line x1="0" y1="30" x2="284" y2="30" stroke="#64748b" stroke-width="0.9"/>` +
    `<line x1="184" y1="30" x2="184" y2="60" stroke="#64748b" stroke-width="0.9"/>` +
    `<text x="10" y="20" font-size="13" font-weight="700" fill="#0f172a" font-family="monospace">${esc(topo.title.slice(0, 26))}</text>` +
    `<text x="10" y="49" font-size="10.5" fill="#334155" font-family="sans-serif">${esc(formatLabel)} · ${topo.partCount} 器件 · ${topo.netCount} 网络</text>` +
    `<text x="234" y="49" font-size="10.5" fill="#334155" text-anchor="middle" font-family="monospace">Sheet 1 / 1</text>` +
    `</g>`
  const header = `<text x="44" y="64" font-size="18" font-weight="700" fill="#0f172a" font-family="monospace">${esc(topo.title)}</text>` +
    `<text x="44" y="84" font-size="11" fill="#475569" font-family="sans-serif">${esc(formatLabel)} 原理图 · 自动拓扑布局与正交连线</text>`
  const frames = topo.frames
    .map(
      (f) =>
        `<rect x="${f.x}" y="${f.y}" width="${f.w}" height="${f.h}" fill="#ffffffb0" stroke="#cbd5e1" stroke-dasharray="6 4" stroke-width="1.2" rx="4"/>` +
        `<text x="${f.x + 12}" y="${f.y + 20}" font-size="11.5" font-weight="600" fill="#475569" font-family="sans-serif">${esc(f.label)}</text>`,
    )
    .join('')
  const wires = topo.wires
    .map((w) => `<line x1="${w.x1}" y1="${w.y1}" x2="${w.x2}" y2="${w.y2}" stroke="#15803d" stroke-width="2" stroke-linecap="round"/>`)
    .join('')
  const junctions = topo.junctions
    .map((j) => `<circle cx="${j.x}" cy="${j.y}" r="3.4" fill="#15803d"/>`)
    .join('')
  const ports = topo.powerPorts
    .map((p) =>
      p.isGnd
        ? `<g stroke="#0f172a" stroke-width="1.8"><line x1="${p.x - 10}" y1="${p.y}" x2="${p.x + 10}" y2="${p.y}"/><line x1="${p.x - 6}" y1="${p.y + 5}" x2="${p.x + 6}" y2="${p.y + 5}"/><line x1="${p.x - 2.5}" y1="${p.y + 10}" x2="${p.x + 2.5}" y2="${p.y + 10}"/></g>` +
          `<text x="${p.x}" y="${p.y + 22}" font-size="9.5" font-weight="600" fill="#0f172a" text-anchor="middle" font-family="monospace">${esc(p.net)}</text>`
        : `<g stroke="#b91c1c" stroke-width="2"><line x1="${p.x - 9}" y1="${p.y}" x2="${p.x + 9}" y2="${p.y}"/></g>` +
          `<text x="${p.x}" y="${p.y - 6}" font-size="10" font-weight="700" fill="#b91c1c" text-anchor="middle" font-family="monospace">${esc(p.net)}</text>`,
    )
    .join('')
  const labels = topo.netLabels
    .map((l) => {
      const anchor = l.align === 'right' ? 'end' : l.align === 'center' ? 'middle' : 'start'
      return `<text x="${l.x}" y="${l.y + 3.5}" font-size="10" font-weight="600" fill="#0369a1" text-anchor="${anchor}" font-family="monospace">${esc(l.net)}</text>`
    })
    .join('')
  const symbols = topo.symbols
    .map((s) => `<g data-ref="${esc(s.ref)}">${drawSymbolSvg(s)}</g>`)
    .join('')
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}">${grid}<rect width="${W}" height="${H}" fill="#fff"/><rect x="26" y="26" width="${W - 52}" height="${H - 52}" fill="url(#schGrid)"/>${border}${frames}${header}${wires}${junctions}${symbols}${ports}${labels}${titleBlock}</svg>`
}
