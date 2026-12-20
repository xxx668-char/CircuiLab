import { chooseLayout } from './layout-candidates.js'
import { routeBoard, LayoutConflict } from './router.js'
import { tidyRoutes, widenPowerRoutes, layoutReview } from './layout-review.js'
import { checkLayout } from './measure.js'
import { m } from './format.js'
import { planSchematicTopology, renderSchematicSvg } from './schematic-layout.js'

const fmtMm = (v) => Number(v).toFixed(4) + 'mm'
const fmtMil = (v) => Math.round(v / 0.0254)
const cleanText = (v) => String(v ?? '').replaceAll('|', '/').replaceAll('\r', ' ').replaceAll('\n', ' ')
const rec = (fields) =>
  '|' +
  Object.entries(fields)
    .filter(([, v]) => v !== undefined && v !== null)
    .map(([k, v]) => `${k}=${cleanText(v)}`)
    .join('|')

function buildPrjPcb(name) {
  return [
    '[Design]',
    'Version=1.0',
    'HierarchyMode=0',
    'ChannelRoomNamingStyle=0',
    'ReleasesFolder=',
    'DefaultPcbProtel=1',
    `ProjectName=${cleanText(name)}`,
    '',
    '[Document1]',
    'DocumentPath=Schematic1.SchDoc',
    'AnnotationEnabled=1',
    'AnnotateStartValue=1',
    'DocumentUniqueId=SCH00001',
    '',
    '[Document2]',
    'DocumentPath=PCB1.PcbDoc',
    'AnnotationEnabled=1',
    'DocumentUniqueId=PCB00001',
    '',
  ].join('\r\n')
}

function buildSchDocAscii(topo) {
  const rows = [
    rec({
      RECORD: 31,
      HEADER: 'Protel for Windows - Schematic Capture Ascii File Version 5.0',
      FONTIDCOUNT: 1,
      SIZE1: 10,
      FONTNAME1: 'Times New Roman',
      USEMBCS: 'T',
      ISBOC: 'T',
      SHEETSTYLE: 4,
      BORDERON: 'T',
      TITLEBLOCKON: 'T',
      SHOWTEMPLATEGRAPHICS: 'T',
      SYSTEMFONT: 1,
      AREA_COLOR: 16317695,
      SNAPGRIDON: 'T',
      SNAPGRIDSIZE: 10,
      CUSTOMX: Math.round(topo.width),
      CUSTOMY: Math.round(topo.height),
    }),
  ]
  const toY = (y) => Math.round(topo.height - y)
  let index = 0
  for (const s of topo.symbols) {
    const owner = ++index
    rows.push(
      rec({
        RECORD: 1,
        LIBREFERENCE: s.device || s.ref,
        COMPONENTDESCRIPTION: s.role || s.device,
        CURRENTPARTID: 1,
        LIBRARYPATH: '*',
        LOCATION_X: Math.round(s.x),
        LOCATION_Y: toY(s.y),
        ORIENTATION: 0,
        DESIGNATOR: s.ref,
        FOOTPRINT: s.footprint || '',
        UNIQUEID: `CL_${s.ref}`,
      }),
    )
    // Designator & Value parameters (RECORD=41)
    rows.push(
      rec({
        RECORD: 41,
        OWNERINDEX: owner,
        NAME: 'Comment',
        TEXT: s.device || s.ref,
        LOCATION_X: Math.round(s.x),
        LOCATION_Y: toY(s.y + s.h / 2 + 12),
      }),
    )
    rows.push(
      rec({
        RECORD: 41,
        OWNERINDEX: owner,
        NAME: 'Footprint',
        TEXT: s.footprint || '',
        ISHIDDEN: 'T',
        LOCATION_X: Math.round(s.x),
        LOCATION_Y: toY(s.y),
      }),
    )
    for (const p of s.pins) {
      const orientation = p.side === 'right' ? 0 : p.side === 'top' ? 1 : p.side === 'left' ? 2 : 3
      const len = Math.max(10, Math.round(Math.hypot(p.x - p.lx, p.y - p.ly)))
      rows.push(
        rec({
          RECORD: 2,
          OWNERINDEX: owner,
          PINCONGLOMERATE: orientation | 0x38,
          PINLENGTH: len,
          LOCATION_X: Math.round(p.lx),
          LOCATION_Y: toY(p.ly),
          NAME: p.name || p.num,
          DESIGNATOR: p.num,
          ELECTRICAL: 4,
        }),
      )
    }
  }
  for (const w of topo.wires) {
    rows.push(
      rec({
        RECORD: 27,
        LINEWIDTH: 1,
        COLOR: 8388608,
        LOCATIONCOUNT: 2,
        X1: Math.round(w.x1),
        Y1: toY(w.y1),
        X2: Math.round(w.x2),
        Y2: toY(w.y2),
        NET: w.net || '',
      }),
    )
  }
  for (const j of topo.junctions) {
    rows.push(
      rec({
        RECORD: 29,
        LOCATION_X: Math.round(j.x),
        LOCATION_Y: toY(j.y),
        COLOR: 128,
      }),
    )
  }
  for (const p of topo.powerPorts) {
    rows.push(
      rec({
        RECORD: 17,
        STYLE: p.isGnd ? 4 : 2,
        SHOWNETNAME: 'T',
        LOCATION_X: Math.round(p.x),
        LOCATION_Y: toY(p.y),
        ORIENTATION: p.isGnd ? 3 : 1,
        TEXT: p.net,
      }),
    )
  }
  for (const l of topo.netLabels) {
    rows.push(
      rec({
        RECORD: 25,
        LOCATION_X: Math.round(l.x),
        LOCATION_Y: toY(l.y),
        ORIENTATION: 0,
        TEXT: l.net,
      }),
    )
  }
  return rows.join('\r\n') + '\r\n'
}

function buildPcbDocAscii(design, layout, shapes) {
  const w = layout.width,
    h = layout.height
  const toX = (x) => x + w / 2
  const toY = (y) => h / 2 - y
  const layerName = (l) => (l === 2 ? 'BOTTOM' : l === 3 ? 'MULTILAYER' : 'TOP')
  const nets = [...new Set(Object.values(layout.pads).map((p) => p.net).filter(Boolean))]
  const rows = [
    rec({
      RECORD: 'Board',
      HEADER: 'Protel for Windows - PCB Design Ascii File Version 6.0',
      VERSION: '6.0',
      BOARDNAME: design.name || 'Circuit',
      UNIT: 'mm',
      WIDTH: fmtMm(w),
      HEIGHT: fmtMm(h),
      LAYERCOUNT: layout.layers === 4 ? 4 : 2,
      THICKNESS: fmtMm(1.6),
      ORIGINX: fmtMm(0),
      ORIGINY: fmtMm(0),
    }),
  ]
  for (const [idx, net] of nets.entries()) {
    rows.push(rec({ RECORD: 'Net', ID: idx, NAME: net }))
  }
  // Board outline tracks on KEEPOUT layer
  const outlinePts = [
    [0, 0],
    [w, 0],
    [w, h],
    [0, h],
    [0, 0],
  ]
  for (let i = 0; i < 4; i++) {
    rows.push(
      rec({
        RECORD: 'Track',
        LAYER: 'KEEPOUT',
        NET: '',
        X1: fmtMm(outlinePts[i][0]),
        Y1: fmtMm(outlinePts[i][1]),
        X2: fmtMm(outlinePts[i + 1][0]),
        Y2: fmtMm(outlinePts[i + 1][1]),
        WIDTH: fmtMm(0.15),
        KIND: 'OUTLINE',
      }),
    )
  }
  // Components
  const compIds = new Map()
  for (const [idx, p] of design.parts.entries()) {
    const [x, y, angle = 0] = layout.pos[p.ref]
    compIds.set(p.ref, idx)
    rows.push(
      rec({
        RECORD: 'Component',
        ID: idx,
        SOURCEDESIGNATOR: p.ref,
        PATTERN: p.footprint,
        COMMENT: p.device || p.role || p.ref,
        LAYER: 'TOP',
        X: fmtMm(toX(x)),
        Y: fmtMm(toY(y)),
        ROTATION: angle,
      }),
    )
    const [lx, ly, la = 0, ls = 1] = layout.labels[p.ref] ?? [x, y + 1.6, 0, 1]
    rows.push(
      rec({
        RECORD: 'Text',
        LAYER: 'TOPOVERLAY',
        COMPONENT: p.ref,
        TEXT: p.ref,
        X: fmtMm(toX(lx)),
        Y: fmtMm(toY(ly)),
        ROTATION: la,
        HEIGHT: fmtMm(ls),
      }),
    )
  }
  // Pads (exact placed world positions)
  for (const p of Object.values(layout.pads)) {
    const shape = p.hole ? (Math.abs(p.w - p.h) < 0.05 ? 'ROUND' : 'OVAL') : 'RECTANGLE'
    rows.push(
      rec({
        RECORD: 'Pad',
        COMPONENT: p.ref,
        COMPONENTID: compIds.get(p.ref),
        NAME: p.num,
        NET: p.net || '',
        LAYER: p.through ? 'MULTILAYER' : layerName(p.layer ?? 1),
        X: fmtMm(toX(p.x)),
        Y: fmtMm(toY(p.y)),
        XSIZE: fmtMm(p.w),
        YSIZE: fmtMm(p.h),
        SHAPE: shape,
        ROTATION: p.angle || 0,
        HOLESIZE: p.hole ? fmtMm(p.hole) : fmtMm(0),
        PLATED: p.through ? (p.plated === false ? 'FALSE' : 'TRUE') : 'FALSE',
      }),
    )
  }
  for (const [hx, hy] of layout.holes ?? []) {
    rows.push(
      rec({
        RECORD: 'Pad',
        NAME: '',
        NET: '',
        LAYER: 'MULTILAYER',
        X: fmtMm(toX(hx)),
        Y: fmtMm(toY(hy)),
        XSIZE: fmtMm(3.2),
        YSIZE: fmtMm(3.2),
        SHAPE: 'ROUND',
        HOLESIZE: fmtMm(3.2),
        PLATED: 'FALSE',
      }),
    )
  }
  for (const t of layout.paths) {
    rows.push(
      rec({
        RECORD: 'Track',
        LAYER: layerName(t.layer),
        NET: t.net || '',
        X1: fmtMm(toX(t.a[0])),
        Y1: fmtMm(toY(t.a[1])),
        X2: fmtMm(toX(t.b[0])),
        Y2: fmtMm(toY(t.b[1])),
        WIDTH: fmtMm(t.width),
      }),
    )
  }
  for (const v of layout.vias) {
    rows.push(
      rec({
        RECORD: 'Via',
        NET: v.net || '',
        X: fmtMm(toX(v.x)),
        Y: fmtMm(toY(v.y)),
        DIAMETER: fmtMm(v.diam),
        HOLESIZE: fmtMm(v.hole),
        STARTLAYER: 'TOP',
        ENDLAYER: 'BOTTOM',
      }),
    )
  }
  return rows.join('\r\n') + '\r\n'
}

export async function synthesizeAltium(design, catalog, signal) {
  const raw = { pads: {} }
  const shapes = new Map()
  for (const c of design.parts) {
    const item = catalog.find((d) => d.part === c.part)
    if (!item?.previewPads?.length) throw Error(c.ref + ' 缺少可核对的本地封装或焊盘规格')
    shapes.set(c.ref, item.previewPads)
    raw.pads[c.ref] = item.previewPads.map((p) => ({
      num: String(p.num),
      centerX: m(p.x),
      centerY: m(-p.y),
      layerId: p.drill ? 12 : 1,
      hole: p.drill ? { width: m(p.drill) } : null,
      plated: p.plated,
      padAngle: -(p.angle || 0),
      defaultPad: { padType: 'RECT', width: m(p.w), height: m(p.h) },
    }))
  }
  const nets = [...new Set(design.parts.flatMap((c) => Object.values(c.pins || {})).filter(Boolean))]
  const four = design.layers === 4
  const power = design.innerPowerNet ?? design.powerNet ?? ['PWR', '3V3', 'VDD', 'VCC', '5V', 'VBUS'].find((net) => nets.includes(net))
  let layout, geometry
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      layout = chooseLayout(
        raw,
        { ...design, autoFitBoard: !design.fixedSize && !design.dip40 && !design.moduleFit, innerPowerNet: power },
        attempt, {}, {signal},
      )
      layout.diffPairs = design.diffPairs
      layout.plane = four && layout.plane
      layout.stitchGnd = design.stitchGnd
      await routeBoard(layout, { attempt, signal })
      tidyRoutes(layout)
      if (attempt === 0) widenPowerRoutes(layout)
      geometry = checkLayout(layout)
      geometry.placement=layout.placementSummary
      if (geometry.errors.length) throw new LayoutConflict('Altium 几何预检未通过 ' + JSON.stringify(geometry.errors.slice(0, 2)))
      geometry.review = layoutReview(layout, design, geometry, catalog)
      break
    } catch (e) {
      if (attempt === 2 || !(e instanceof LayoutConflict)) throw e
    }
  }
  const topo = planSchematicTopology(design, catalog)
  return {
    project: buildPrjPcb(design.name || 'Circuit'),
    schematic: buildSchDocAscii(topo),
    pcb: buildPcbDocAscii(design, layout, shapes),
    svg: renderSchematicSvg(topo, { formatLabel: 'Altium Designer' }),
    geometry,
    layout,
  }
}
