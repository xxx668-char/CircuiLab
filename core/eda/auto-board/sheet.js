import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { withBoard, hashFile, validateFile, sheet } from './native.js';

const snap = (n) => Math.round(n / 10) * 10;
function pinPhase(pins, axis) {
  if (!pins.length) return 0;
  let best = 0,
    hits = -1;
  for (const s of [0, 5, -5, 1, -1, 2, -2, 3, -3, 4, -4]) {
    const score = pins.filter((p) => Math.abs((p[axis] + s) - snap(p[axis] + s)) < 0.05).length;
    if (score > hits) {
      hits = score;
      best = s;
    }
  }
  return best;
}
// A horizontal register of two-pin symbols can share a wire only when
// the real right & left pins agree. Other blocks keep named wire ends.
function groupRows(items, limit) {
  const rows = [];
  const branches = [];
  for (const c of items) {
    const { pins } = c;
    if (
      pins.length === 2 &&
      pins.every((p) => p.y === 0 && p.net) &&
      pins.find((p) => p.side === 'left' && p.x === -20) &&
      pins.find((p) => p.side === 'right' && p.x === 20) &&
      c.role.length <= 18 &&
      c.arm <= 60
    ) {
      c.a = pins.find((p) => p.side === 'left').net;
      c.b = pins.find((p) => p.side === 'right').net;
      c.w = 2 * (20 + c.arm);
      c.dx = c.w / 2;
      c.dy = 50;
      c.h = 100;
      let branch = branches.find((r) => r[0].a === c.a && r[0].b === c.b && r[0].arm === c.arm);
      if (!branch) {
        branch = [];
        branches.push(branch);
      }
      branch.push(c);
    } else rows.push({ w: c.w, h: c.h, columns: [[c]] });
  }
  while (branches.length) {
    const start = branches.find((b) => !branches.some((q) => q[0].b === b[0].a)) || branches[0];
    const columns = [];
    let candidate = start,
      w = 0,
      h = 0;
    while (candidate && w + candidate[0].w <= limit) {
      columns.push(candidate);
      branches.splice(branches.indexOf(candidate), 1);
      w += candidate[0].w;
      h = Math.max(h, 100 * candidate.length);
      candidate = branches.find((q) => q[0].a === candidate[0].b);
    }
    rows.push({ w: w + 40, h, columns });
  }
  // Pack short, unrelated rows side by side with a full air gap.
  const lines = [];
  for (const row of rows) {
    let line = lines.at(-1);
    if (!line || line.w + row.w > limit) {
      line = { w: 0, h: 0, entries: [] };
      lines.push(line);
    }
    line.entries.push(row);
    line.w += row.w;
    line.h = Math.max(line.h, row.h);
  }
  return lines;
}
export function sheetLayout(plan, catalog) {
  const groups = new Map();
  const limit = snap(Math.min(1300, Math.max(490, Math.sqrt(plan.parts.length) * 204)));
  for (const c of plan.parts) {
    const item = catalog.find((q) => q.part === c.part),
      b = item.bounds;
    if (!b || ![b.minX, b.maxX, b.minY, b.maxY].every((n) => Number.isFinite(n) && Math.abs(n) < 3000))
      throw Error(c.ref + ' 真实符号边界不可用');
    const arm = snap(Math.max(50, Math.max(...Object.values(c.pins).map((t) => t.length)) * 6 + 16));
    const pins = item.pins.map(p=>({...p,side:String(p.side ?? '').toLowerCase(),net:c.pins[p.pinNumber]}));
    const vertical = pins.some((p) => ['top', 'bottom', 'up', 'down'].includes(p.side));
    const margin = vertical ? arm : 0;
    const half = snap(Math.max(-b.minX + arm + 30, b.maxX + arm + 30, 100, c.role.length * 4.2));
    const dy = snap(b.maxY + margin + 40);
    if (!groups.has(c.group)) groups.set(c.group, []);
    groups
      .get(c.group)
      .push({
        ref: c.ref,
        part: c.part,
        libraryUuid: item.libraryUuid,
        name: item.name,
        group: c.group,
        role: c.role.slice(0, 28),
        arm,
        w: half * 2,
        h: snap(dy - b.minY + margin + 50),
        dx: half,
        dy,
        upper: snap(b.maxY + margin + 20),
        lower: snap(b.minY - margin - 20),
        pins,
      });
  }
  const cells = [],
    sections = [];
  let x = 30,
    y = 80,
    lineHeight = 0,
    width = 0;
  for (const [group, items] of groups) {
    const lines = groupRows(items, limit);
    const w = Math.max(...lines.map((r) => r.w), 200, snap(group.length * 8 + 40)),
      h = lines.reduce((s, l) => s + l.h, 40);
    if (x + w > limit + 60 && lineHeight) {
      x = 30;
      y += lineHeight + 20;
      lineHeight = 0;
    }
    const label = {
      text: String(sections.length + 1).padStart(2, '0') + '   /   ' + group,
      x: x + 10,
      y: -y - 13,
    };
    sections.push({ x, y, w, h, label });
    let offsetY = y + 40;
    for (const line of lines) {
      let offsetX = x;
      for (const row of line.entries) {
        let left = offsetX + (row.columns[0][0].a ? 20 : 0);
        const connected = new Set();
        for (const col of row.columns) {
          for (const [j, c] of col.entries()) {
            c.x = snap(left + c.dx) + pinPhase(c.pins, 'x');
            c.y = -snap(offsetY + c.dy + j * 100) + pinPhase(c.pins, 'y');
            c.top = c.y + c.upper;
            c.bottom = c.y + c.lower;
            if (cells.at(-1)?.group !== group) c.section = label;
            if (j) {
              c.bridges = [];
              for (const edge of [left, left + c.w]) {
                const key = edge + '-' + j;
                if (!connected.has(key)) {
                  connected.add(key);
                  c.bridges.push([edge, c.y, edge, c.y + 100]);
                }
              }
            }
            cells.push(c);
          }
          left += col[0].w;
        }
        offsetX += row.w;
      }
      offsetY += line.h;
    }
    x += w + 20;
    width = Math.max(width, x + 12);
    lineHeight = Math.max(lineHeight, h);
  }
  return { cells, sections, width: Math.max(380, width), height: y + lineHeight + 28 };
}
function nativeSheet(svg, layout, caption, visible = layout.cells.length) {
  // Keep the same world coordinates as new groups appear, so zoom never jumps.
  const text = Buffer.from(svg, 'base64').toString('utf8');
  if (!/^<svg\b/.test(text) || text.length > 6_000_000) throw Error('原理图预览不可用');
  const { width, height } = layout;
  const fixed = text.replace(
    /^<svg[^>]*>/,
    (s) =>
      s.replace(/ (?:width|height|viewBox)="[^"]*"/g, '').slice(0, -1) +
      ' width="' +
      width +
      '" height="' +
      height +
      '" viewBox="0 0 ' +
      width +
      ' ' +
      height +
      '">',
  );
  const anchors = layout.cells.slice(0, visible).map(({ x, y, w, h, group, ref, part, role, pins }) => ({
    x,
    y: -y,
    w,
    h,
    group,
    ref,
    part,
    role,
    nets: [...new Set(pins.map((p) => p.net).filter(Boolean))],
  }));
  return {
    width,
    height,
    anchors,
    svg: fixed.replace('</svg>', anchors.map(({ref,x,y,w,h}) => '<rect data-ref="'+ref+'" x="'+(x-w/2)+'" y="'+(y-h/2)+'" width="'+w+'" height="'+h+'" fill="transparent"/>').join('')+'</svg>'),
    caption,
  };
}

// The source API sometimes materialises a display name as a literal. Restore its
// official property expression in the generated sheet only. Never change a pin.
export function repairNames(text) {
  const rows = text.split('\n'),
    names = new Map(),
    device = new Map();
  let id = null;
  const data = (s) => JSON.parse(s.slice(s.indexOf('||') + 2).replace(/\|$/, ''));
  for (const s of rows) {
    if (s.startsWith('{"type":"DOCHEAD"')) {
      const d = data(s);
      id = d.docType === 'DEVICE' ? d.uuid : null;
    }
    if (id && s.startsWith('{"type":"META"')) {
      const expr = data(s).attributes?.Name;
      if (/^=\{[^{}]+\}$/.test(expr)) names.set(id, expr);
    }
    if (s.startsWith('{"type":"ATTR"')) {
      const a = data(s);
      if (a.key === 'Device') device.set(a.parentId, a.value);
    }
  }
  let count = 0;
  const fixed = rows
    .map((s) => {
      if (!s.startsWith('{"type":"ATTR"')) return s;
      const a = data(s),
        v = names.get(device.get(a.parentId));
      if (!v || a.key !== 'Name' || a.value === v) return s;
      count++;
      return s.slice(0, s.indexOf('||') + 2) + JSON.stringify({ ...a, value: v }) + (s.endsWith('|') ? '|' : '');
    })
    .join('\n');
  return { fixed, count };
}

const insert = `
 const c=__CLI__.args.cell,A=eda.sch_SourcePrimitiveComponent,T=eda.sch_SourcePrimitiveText;
 if(c.section)ok(await T.add({...schOptions,...c.section}));
 const item=ok(await A.add({...schOptions,libraryUuid:c.libraryUuid,name:c.name,x:c.x,y:c.y,designator:c.ref}));
 const q={...schOptions,primitiveId:item.primitiveId},v=ok(await A.get(q));
 if(v.properties['Supplier Part']!==c.part||v.pins.length!==c.pins.length)throw Error(c.ref+' 料号或引脚数与器件库不一致');
 ok(await A.updateAttribute({...q,key:'Name',valueVisible:false}));
 ok(await A.updateAttribute({...q,key:'Designator',x:c.x-8,y:c.top,valueVisible:true}));
 ok(await T.add({...schOptions,x:c.x-Math.round(c.role.length*.55)*5,y:c.bottom,text:c.role}));
 for(const pin of v.pins){
   const spec=c.pins.find(p=>String(p.pinNumber)===String(pin.pinNumber));
   if(!spec)throw Error('引脚号不匹配');
   if(!spec.net){ok(await eda.sch_SourcePin.setNoConnect({...q,pinId:pin.pinId,noConnect:true}));continue}
   const vert=['top','bottom','up','down'].includes(spec.side);
   const dx=vert?0:spec.side==='left'?-1:spec.side==='right'?1:pin.x>c.x?1:-1;
   const dy=vert?(['top','up'].includes(spec.side)?1:-1):0;
   const tx=vert?pin.x:Math.round((pin.x+dx*c.arm)/10)*10,ty=vert?Math.round((pin.y+dy*c.arm)/10)*10:pin.y;
   ok(await eda.sch_SourcePrimitiveWire.add({...schOptions,line:[pin.x,pin.y,tx,ty],net:spec.net}));
 }
 for(const line of c.bridges||[]){
    const net=c.pins.find(p=>p.side===(line[0]<c.x?'left':'right')).net;
    ok(await eda.sch_SourcePrimitiveWire.add({...schOptions,line,net}));
 }
 await persist();await stable();return await view();
`;

export function compareNetlist(raw, plan) {
  const rows = Object.values(JSON.parse(raw).components ?? {});
  if (rows.length !== plan.parts.length) throw Error('原理图器件数量不一致');
  for (const c of plan.parts) {
    const row = rows.find((q) => q.props.Designator === c.ref);
    const pins = Object.values(row?.pinInfoMap ?? {});
    if (row?.props['Supplier Part'] !== c.part || pins.length !== Object.keys(c.pins).length)
      throw Error(c.ref + ' 料号或引脚数量不匹配');
    for (const [k, n] of Object.entries(c.pins)) {
      const pin = pins.find((p) => String(p.number) === k);
      if (!pin || (pin.net || '') !== n) throw Error(c.ref + '.' + k + ' 原生网络回读不一致');
    }
  }
}

export async function createSheet(ctx, design, catalog) {
  const { dir, signal, progress, frame, cli } = ctx;
  const layout = sheetLayout(design, catalog),
    file = path.join(dir, sheet);
  await progress(2, '新建空白原理图', '正在打开独立图页，按真实库引脚连接网络。');
  await withBoard(ctx, async (call) => {
    await call(
      `await use(ids.page);
  const T=eda.sch_SourcePrimitiveText;
  ok(await T.add({...schOptions,x:45,y:-40,text:__CLI__.args.title}));
  ok(await T.add({...schOptions,x:45,y:-65,text:'SCHEMATIC    /    01'}));await persist();return true;`,
      { title: design.name },
    );
    for (const [i, cell] of layout.cells.entries()) {
      signal.throwIfAborted();
      const svg = await call(insert, { cell });
      const caption = '原理图　' + (i + 1) + ' / ' + layout.cells.length + '　' + cell.ref + ' · ' + cell.role;
      await frame({
        stage: 2,
        title: '连接 ' + cell.ref,
        detail: cell.part + '　' + cell.name,
        hash: await hashFile(file),
        sheet: nativeSheet(svg, layout, caption, i + 1),
        count: i + 1,
        total: layout.cells.length,
      });
    }
  });
  const { fixed, count } = repairNames(await readFile(file, 'utf8'));
  if (count) {
    await progress(3, '同步物料属性', '按库中参数修正 ' + count + ' 个器件的显示值。');
    await writeFile(file, fixed);
  }
  await validateFile(cli, file);
  return layout;
}

export async function checkSheet(call, plan) {
  const a = await call(`await use(ids.page);await stable();
 const errors=await eda.sch_Drc.check(true,false,true),passed=await eda.sch_Drc.check(true,false,false),overlap=await eda.sch_Document.checkComponentOverlaps(),raw=await eda.sch_Netlist.getNetlist('JLCEDA');
 return {errors,passed,overlap,raw};`);
  compareNetlist(a.raw, plan);
  if (
    !a.passed ||
    !Array.isArray(a.errors) ||
    a.errors.length ||
    a.overlap?.checkedCount !== plan.parts.length ||
    a.overlap?.overlaps?.length !== 0 ||
    a.overlap?.uncheckedComponents?.length
  )
    throw Error(
      '原理图严格检查未通过 ' +
        (a.errors ?? [])
          .slice(0, 4)
          .map(
            (e) =>
              e.rule +
              ' ' +
              (e.primitives ?? [])
                .slice(0, 4)
                .map((p) => p.name)
                .join(' '),
          )
          .join(' / '),
    );
}
export async function importSheet(ctx, plan, layout) {
  const sha = await hashFile(path.join(ctx.dir, sheet));
  const finalSheet = await withBoard(ctx, async (call) => {
    await ctx.progress(3, '核对原理图与引脚', '检查开路、料号、引脚和符号重叠。');
    await checkSheet(call, plan);
    const svg = await call('return await view();');
    const sheet = nativeSheet(
      svg,
      layout,
      plan.name + '　·　' + plan.parts.length + ' 个器件　' + plan.netCount + ' 个网络',
    );
    await ctx.progress(4, '原理图转 PCB', '严格检查通过，将真实封装导入空白 PCB。', { schHash: sha });
    const result = await call(`await use(ids.pcb);const parts=eda.pcb_PrimitiveComponent;
    if((await parts.getAll()).length)throw Error('目标 PCB 非空');
    const synced=await eda.pcb_Document.importChanges(undefined,true),count=(await parts.getAll()).length,saved=await eda.pcb_Document.save();
    return {synced,count,saved}`);
    if (!result.synced || result.count !== plan.parts.length || !result.saved) throw Error('PCB 封装同步未完成');
    return sheet;
  });
  if ((await hashFile(path.join(ctx.dir, sheet))) !== sha) throw Error('转板时原理图发生变化');
  return { finalSheet, schHash: sha };
}
