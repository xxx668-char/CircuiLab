import path from 'node:path';
import { readFile } from 'node:fs/promises';
import { isDeepStrictEqual } from 'node:util';
import { hashFile, validateFile, sheet, manifest, member, withBoard } from './native.js';
import { mm } from './format.js';
import { checkSheet } from './sheet.js';
import { LayoutConflict } from './router.js';
import { verifyGuides } from './routing-guidance.js';

const fail = (m) => {
  throw Error(m);
};
const check = (q, m) => {
  if (!q) fail(m);
};
const near = (a, b) => Math.abs(a - b) < 0.002;
const here = (p, x, y) => near(p[0], mm(x)) && near(p[1], mm(y));
const relatives = ['sch/Schematic1/Schematic1.ecfg', sheet, 'panel/Panel1.epan2'];
async function stamp(dir, ids) {
  const json = await readFile(path.join(dir, manifest), 'utf8'),
    p = JSON.parse(json);
  const a = p.profile,
    pcb = a?.pcbs?.[ids.pcb];
  check(
    a.boards[ids.board] &&
      a.schematics[ids.sch]?.board === ids.board &&
      a.sheets[ids.page]?.schematic_uuid === ids.sch &&
      pcb?.board === ids.board,
    '工程图页关联不一致',
  );
  delete pcb.updateTime;
  delete pcb.version;
  return [p, ...(await Promise.all(relatives.map((f) => hashFile(path.join(dir, f)))))];
}
export function verifyNative({ drc, passed, rats, rows }, design, model) {
  if (
    drc?.state !== 'passed' ||
    drc.totalCount !== 0 ||
    drc.failedItems !== 0 ||
    passed !== true ||
    rats?.total !== 0 ||
    rats.hasMore !== false ||
    rats.items?.length !== 0
  ) {
    const list = (values) => (Array.isArray(values) ? values : []);
    const groups = list(drc?.groups).filter((g) => g.count > 0);
    const sampleViolations = [
      ...list(drc?.violations),
      ...list(drc?.items),
      ...list(drc?.errors),
      ...groups.flatMap((g) => [...list(g.violations), ...list(g.items), ...list(g.errors)]),
      ...list(rats?.items),
    ].slice(0, 5);
    throw new LayoutConflict(
      '嘉立创 DRC ' +
        (drc?.totalCount ?? '未完成') +
        ' 项，飞线 ' +
        (rats?.total ?? '未完成') +
        ' 条 ' +
        groups.map((g) => g.name + ' ' + g.count).join('，'),
      {
        drcCount: drc?.totalCount ?? null,
        ratlineCount: rats?.total ?? null,
        groups: groups.map(({ name, count }) => ({ name, count })),
        sampleViolations,
      },
    );
  }
  check(rows.length === design.parts.length, '原生器件数量有变');
  const pads = Object.groupBy(Object.values(model.pads), (p) => p.ref + '.' + p.num);
  for (const c of design.parts) {
    const r = rows.find((p) => p.ref === c.ref);
    check(r?.part === c.part, c.ref + ' 原生料号核对失败');
    for (const pin of r.pins) {
      const key = c.ref + '.' + pin.number;
      const group = pads[key];
      const idx = group?.findIndex(
        (p) =>
          Object.hasOwn(c.pins, pin.number) &&
          c.pins[pin.number] === p.net &&
          Number.isFinite(pin.x) &&
          Number.isFinite(pin.y) &&
          p.net === (pin.net ?? '') &&
          near(p.anchorX ?? p.x, pin.x * 0.0254) &&
          near(p.anchorY ?? p.y, pin.y * 0.0254),
      );
      check(idx >= 0, key + ' 焊盘、坐标或网络不符');
      group.splice(idx, 1);
      if (!group.length) delete pads[key];
    }
  }
  check(!Object.keys(pads).length, '部分焊盘未读回 ' + Object.keys(pads).slice(0, 5).join(','));
}

export function pourExclusions(model) {
  if (!model.plane) return [];
  const fine = Object.values(model.pads).filter((p) => !p.through && p.fine);
  const groups = Object.groupBy(fine, (p) => p.ref + '.' + p.layer);
  return Object.values(groups).map((pads) => {
    // 0.45 mm also covers half the 6 mil outline stroke after coordinate rounding.
    const left = Math.max(-model.width / 2 + 0.1, Math.min(...pads.map((p) => p.x - p.w / 2)) - 0.45);
    const right = Math.min(model.width / 2 - 0.1, Math.max(...pads.map((p) => p.x + p.w / 2)) + 0.45);
    const top = Math.min(model.height / 2 - 0.1, Math.max(...pads.map((p) => p.y + p.h / 2)) + 0.45);
    const bottom = Math.max(-model.height / 2 + 0.1, Math.min(...pads.map((p) => p.y - p.h / 2)) - 0.45);
    return {
      ref: pads[0].ref,
      layer: pads[0].layer,
      path: [left, bottom, 'L', right, bottom, right, top, left, top, left, bottom],
    };
  });
}

function sameRectangle(path, expected) {
  // Native save may rotate the starting vertex, reverse the winding or
  // omit the repeated closing point. Reject arcs, holes and crossed corners.
  if (!Array.isArray(path)) return false;
  const outline = path.length === 1 && Array.isArray(path[0]) ? path[0] : path;
  if (outline.some((x) => !Number.isFinite(x) && x !== 'L')) return false;
  const xy = outline.filter(Number.isFinite).map(mm);
  if (xy.length === 10 && near(xy[0], xy[8]) && near(xy[1], xy[9])) xy.length = 8;
  if (xy.length !== 8) return false;
  const corners = expected.filter(Number.isFinite).slice(0, 8);
  for (const direction of [1, -1])
    for (let start = 0; start < 4; start++) {
      if (xy.every((v, i) => near(v, corners[((start + direction * (i >> 1) + 4) % 4) * 2 + (i % 2)])))
        return true;
    }
  return false;
}

export function verifyPrimitives(text, model, original, ids) {
  const native = new Map();
  const lines = text.trim().split(/\r?\n/),
    i = lines.findLastIndex((l) => l.startsWith('{"type":"DOCHEAD"'));
  const rows = lines.slice(i).map((l) => {
    const k = l.indexOf('||'),
      b = l.slice(k + 2).replace(/\|$/, '');
    return [JSON.parse(l.slice(0, k)), b ? JSON.parse(b) : null];
  });
  check(rows[0][1].uuid === ids.pcb, '板号发生变化');
  const all = (k) => rows.filter(([h]) => h.type === k).map(([, d]) => d);
  const paths = new Set(model.paths),
    vias = new Set(model.vias),
    holes = new Set(model.holes);
  for (const t of all('LINE')) {
    const q = [...paths].find(
      (p) =>
        p.layer === t.layerId &&
        p.net === t.netName &&
        near(p.width, mm(t.width)) &&
        ((here(p.a, t.startX, t.startY) && here(p.b, t.endX, t.endY)) ||
          (here(p.b, t.startX, t.startY) && here(p.a, t.endX, t.endY))),
    );
    check(q, '走线回读不一致');
    if(q.branch!=null)check(t.locked===true,'已确认走线的原生锁定状态丢失')
    if(q.branch!=null)native.set(q,{a:[mm(t.startX),mm(t.startY)],b:[mm(t.endX),mm(t.endY)],layer:t.layerId,width:mm(t.width)})
    paths.delete(q);
  }
  for (const t of all('VIA')) {
    const q = [...vias].find(
      (p) =>
        p.net === t.netName &&
        here([p.x, p.y], t.centerX, t.centerY) &&
        near(p.hole, mm(t.holeDiameter)) &&
        near(p.diam, mm(t.viaDiameter)),
    );
    check(q, '过孔回读不一致');
    if(q.branch!=null)check(t.locked===true,'已确认过孔的原生锁定状态丢失')
    if(q.branch!=null)native.set(q,{x:mm(t.centerX),y:mm(t.centerY),diam:mm(t.viaDiameter)})
    vias.delete(q);
  }
  for (const t of all('PAD')) {
    const q = [...holes].find((p) => here(p, t.centerX, t.centerY));
    check(
      q && t.plated === false && !t.netName && near(3.2, mm(t.hole.width)) && near(3.2, mm(t.hole.height)),
      '安装孔回读不一致',
    );
    holes.delete(q);
  }
  check(!paths.size && !vias.size && !holes.size, '未读回全部走线和孔');
  const outlines = all('POLY').filter((p) => p.layerId === 11);
  check(outlines.length === 1, '板框数量不一致');
  const xy = outlines[0].path.filter(Number.isFinite);
  check(
    xy.length >= 8 && xy.every((v, i) => near(Math.abs(mm(v)), (i % 2 ? model.height : model.width) / 2)),
    '板框尺寸不一致',
  );
  const pours = all('POUR');
  const expectedLayers = model.layers === 4 ? [1, 2, 15, 16] : [1, 2];
  check(
    pours.length === (model.plane ? expectedLayers.length : 0) &&
      (!model.plane ||
        (expectedLayers.every((l) => pours.some((p) =>
          p.layerId === l && p.netName === (l === 16 ? model.innerPowerNet || 'GND' : 'GND'))) &&
          all('POURED').filter((p) => p.pourFill?.length).length >= expectedLayers.length)),
    '铺铜未完整保存',
  );
  const regions = all('REGION');
  for (const zone of pourExclusions(model)) {
    const idx = regions.findIndex((r) => {
      if (
        r.layerId !== zone.layer ||
        r.regionType !== 'PROHIBIT' ||
        r.prohibitType?.length !== 1 ||
        ![7, 'COPPER'].includes(r.prohibitType[0])
      )
        return false;
      return sameRectangle(r.path, zone.path);
    });
    check(idx >= 0, zone.ref + ' 细间距禁铺铜区回读不一致');
    regions.splice(idx, 1);
  }
  check(!regions.length, '出现未指定的禁止区域');
  const footprints = lines.slice(0, i).filter((l) => l.startsWith('{"type":"PAD"'));
  check(
    isDeepStrictEqual(
      footprints,
      original.head.filter((l) => l.startsWith('{"type":"PAD"')),
    ),
    '原厂焊盘记录发生变化',
  );
  if(model.branches?.length)return verifyGuides(model,model.branches,native)
}

// Serialized into the owned board session. Keep this independent of Node globals.
export async function rebuildPlanes(eda, a) {
  const cLen = (await eda.pcb_PrimitiveComponent.getAll()).length;
  const lLen = (await eda.pcb_PrimitiveLine.getAll()).length;
  const vLen = (await eda.pcb_PrimitiveVia.getAll()).length;
  const pLen = (await eda.pcb_PrimitivePour.getAll()).length;
  if (cLen !== a.count || lLen !== a.lines || vLen !== a.vias || pLen)
    throw Error('铺铜前图元与本次设计不匹配 c='+cLen+'/'+a.count+' l='+lLen+'/'+a.lines+' v='+vLen+'/'+a.vias+' p='+pLen);
  if (a.layers === 4) {
    const layersOk = await eda.pcb_Layer.setTheNumberOfCopperLayers(4);
    if (layersOk !== true) throw Error('嘉立创设置四层铜箔失败');
    const layers = await eda.pcb_Layer.getAllLayers();
    if (!layers.some(l => l.id === 15) || !layers.some(l => l.id === 16))
      throw Error('四层叠层缺少 INNER_1 或 INNER_2');
  }
  if (!a.plane) return { count: 0, saved: await eda.pcb_Document.save() };
  const polygon = path => eda.pcb_MathPolygon.createPolygon(path.map(x => x === 'L' ? x : +(x / .0254).toFixed(4)));
  for (const zone of a.exclusions) {
    const poly = await polygon(zone.path);
    if (!await eda.pcb_PrimitiveRegion.create(zone.layer, poly, [7], 'NO_POUR_' + zone.ref, 6, false))
      throw Error('未建立细间距禁铺铜区');
  }
  for (const layer of a.layers === 4 ? [1, 2, 15, 16] : [1, 2]) {
    const net = layer === 16 ? a.innerPowerNet || 'GND' : 'GND';
    const poly = await polygon(a.boundary);
    if (!await eda.pcb_PrimitivePour.create(net, layer, poly, 'solid', false, net + '_L' + layer, 1, 6, false))
      throw Error('未建立铺铜 ' + net + '_L' + layer);
  }
  const pours = await eda.pcb_PrimitivePour.rebuildAllCopperRegions();
  return { count: pours.length, saved: await eda.pcb_Document.save() };
}

export async function signoff(ctx, model, design, original, schHash) {
  const { dir, cli, signal, ids, progress } = ctx;
  const pcb = path.join(dir, member);
  await validateFile(cli, pcb);
  const start = await stamp(dir, ids);
  check(start[2] === schHash, '原理图在同步之后有变化');
  if (model.plane || model.layers === 4) {
    await progress(9, '嘉立创设置叠层与铺铜', '在新副本内核验铜层并重建指定铜区。');
    const x = model.width / 2 - 0.65,
      y = model.height / 2 - 0.65;
    const boundary = model.holes.length
      ? [
          x - 7.3,
          y,
          'L',
          -x + 7.3,
          y,
          -x + 7.3,
          y - 7.3,
          -x,
          y - 7.3,
          -x,
          -y + 7.3,
          -x + 7.3,
          -y + 7.3,
          -x + 7.3,
          -y,
          x - 7.3,
          -y,
          x - 7.3,
          -y + 7.3,
          x,
          -y + 7.3,
          x,
          y - 7.3,
          x - 7.3,
          y - 7.3,
          x - 7.3,
          y,
        ]
      : [-x, -y, 'L', x, -y, x, y, -x, y, -x, -y];
    await withBoard(ctx, async (call) => {
      const result = await call(
        'await use(ids.pcb);return await (' + rebuildPlanes.toString() + ')(eda,__CLI__.args)',
        {
          boundary,
          layers: model.layers,
          plane: model.plane,
          innerPowerNet: model.innerPowerNet,
          exclusions: pourExclusions(model),
          count: design.parts.length,
          lines: model.paths.length,
          vias: model.vias.length,
        },
      );
      check(result.saved && (!model.plane || result.count >= (model.layers === 4 ? 4 : 2)), '叠层或铺铜保存失败');
    });
  }
  signal.throwIfAborted();
  const sha = await hashFile(pcb);
  const text = await readFile(pcb, 'utf8');
  const guides=verifyPrimitives(text, model, original, ids);
  await validateFile(cli, pcb);
  await progress(10, '在嘉立创重开并检查', '逐脚对照原理图，核对飞线、孔位和 DRC。');
  await withBoard(ctx, async (call) => {
    const r = await call(`await use(ids.pcb);await eda.pcb_Document.startCalculatingRatline();
   const drc=await eda.pcb_Drc.checkDetailed({includeGroups:true}),passed=await eda.pcb_Drc.check(true,false,false),rats=await eda.pcb_Document.getRatlines({limit:500});
   const lib=eda.pcb_PrimitiveComponent,rows=[];
   for(const c of await lib.getAll()){const d=JSON.parse(JSON.stringify(c)),pp=await lib.getAllPinsByPrimitiveId(d.primitiveId);rows.push({ref:d.designator,part:d.supplierId,pins:pp.map(p=>({number:p.padNumber,net:p.net,x:p.x,y:p.y}))})}
   return {drc,passed,rats,rows}`);
    verifyNative(r, design, model);
    await checkSheet(call, design);
  });
  check(
    isDeepStrictEqual(start, await stamp(dir, ids)) && sha === (await hashFile(pcb)),
    '验收期间工程发生变化',
  );
  return { sha, text, guides };
}
