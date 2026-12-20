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
    const lp = pins.find((p) => p.side === 'left')
    const rp = pins.find((p) => p.side === 'right')
    const pinHalf = lp && rp ? Math.max(-lp.x, rp.x) : 0
    if (
      pins.length === 2 &&
      lp &&
      rp &&
      lp.x < rp.x &&
      Math.abs(lp.y - rp.y) < 0.01 &&
      lp.net &&
      rp.net &&
      c.arm <= 80 &&
      pinHalf > 0
    ) {
      c.a = lp.net;
      c.b = rp.net;
      c.w = snap(2 * (pinHalf + c.arm));
      c.dx = c.w / 2;
      c.dy = 50;
      c.h = 100;
      c.pinOffsetY = lp.y;
      let branch = branches.find((r) => r[0].a === c.a && r[0].b === c.b && r[0].w === c.w);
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
  // Measure symbol extents and fan-out first. Search for a landscape sheet that fits the actual circuit.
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
        deviceUuid: item.deviceUuid,
        symbolUuid: item.symbolUuid,
        footprintUuid: item.footprintUuid,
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
  const area=[...groups.values()].flat().reduce((sum,c)=>sum+c.w*(c.h+40),0)
  const target=1.48
  let best
  for(const factor of [.8,1,1.15,1.3,1.5,1.7,2]){
    const limit=Math.max(480,snap(Math.sqrt(area*target)*factor))
    const blocks=[]
    let width=380,height=0
    for(const [group,list] of groups){
      const lines=groupRows(list.map(c=>({...c})),limit)
      const w=Math.max(...lines.map(r=>r.w),200,snap(group.length*8+40))
      const h=lines.reduce((sum,l)=>sum+l.h,40)
      let choice
      for(const x of [30,...blocks.map(b=>b.x+b.w+20)]){
        if(x!==30&&x+w>limit+30)continue
        const y=Math.max(80,...blocks.filter(b=>x<b.x+b.w+20&&x+w+20>b.x).map(b=>b.y+b.h+20))
        if(!choice||y<choice.y||y===choice.y&&x<choice.x)choice={x,y}
      }
      blocks.push({...choice,w,h,lines,group})
      width=Math.max(width,choice.x+w+30)
      height=Math.max(height,choice.y+h+25)
    }
    const score=Math.max(width/target,height)+.25*Math.abs(width/target-height)+.1*Math.sqrt(width*height)
    if(!best||score<best.score)best={score,blocks,width,height}
  }
  const cells=[],sections=[]
  for(const {group,lines,x,y,w,h} of best.blocks){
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
              const py = c.y + (c.pinOffsetY || 0);
              for (const edge of [left, left + c.w]) {
                const key = edge + '-' + j;
                if (!connected.has(key)) {
                  connected.add(key);
                  c.bridges.push([edge, py, edge, py + 100]);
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
  }
  return {cells,sections,width:best.width,height:best.height};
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
    svg: fixed.replace('</svg>', anchors.map(({ref,x,y,w,h}) => '<rect data-ref="'+ref+'" x="'+(x-w/2)+'" y="'+(y-h/2)+'" width="'+w+'" height="'+h+'" fill="transparent"/>').join('')+layout.cells.slice(0,visible).flatMap(c=>c.pins.map(p=>{
      const x=c.x+p.x,y=-c.y-p.y
      return '<rect data-pin="'+encodeURIComponent(c.ref+'.'+p.pinNumber)+'" data-net="'+encodeURIComponent(p.net)+'" data-name="'+encodeURIComponent(p.pinName||'')+'" x="'+(x-5)+'" y="'+(y-5)+'" width="10" height="10" opacity="0"/>'
    })).join('')+'</svg>'),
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

// Sent as source into the owned headless renderer. Only a definite lookup miss
// permits a second write. Timeouts and indeterminate outcomes must not be replayed.
export async function placeDevice(eda, schOptions, c, ok, sync) {
  const api=eda.sch_SourcePrimitiveComponent
  const placement={...schOptions,x:c.x,y:c.y,designator:c.ref}
  const added=await api.add({...placement,libraryUuid:c.libraryUuid,name:c.name})
  if(added?.ok||added?.error?.code!=='DEVICE_NOT_FOUND')return ok(added)
  const d=await eda.lib_Device.getByLcscIds(c.part)
  if(!d?.uuid||d.otherProperty?.['Supplier Part']!==c.part||d.libraryUuid!==c.libraryUuid||
    !c.symbolUuid||d.symbolUuid!==c.symbolUuid||!c.footprintUuid||d.footprintUuid!==c.footprintUuid||
    c.deviceUuid&&c.deviceUuid!==d.uuid)
    throw Error(c.ref+'（'+c.part+'）器件库标识、符号或封装不一致，已停止放置')
  const obj=await eda.sch_PrimitiveComponent.create({uuid:d.uuid,libraryUuid:d.libraryUuid},c.x,c.y,undefined,0,false,true,true)
  const primitiveId=obj?.getState_PrimitiveId()
  if(!primitiveId)throw Error(c.ref+'（'+c.part+'）按原料号重新放置失败')
  await eda.sch_Document.save()
  await sync()
  ok(await api.update({...schOptions,primitiveId,designator:c.ref}))
  return {primitiveId,byUuid:true}
}

const insert = `
 const c=__CLI__.args.cell,A=eda.sch_SourcePrimitiveComponent,T=eda.sch_SourcePrimitiveText;
 if(c.section)ok(await T.add({...schOptions,...c.section}));
 const item=await (${placeDevice.toString()})(eda,schOptions,c,ok,async()=>{await persist();await stable()});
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
 await persist();await stable();return {svg:await view(),byUuid:!!item.byUuid};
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
      const {svg,byUuid} = await call(insert, { cell });
      if(byUuid)layout.usedUuid=true;
      const caption = '原理图　' + (i + 1) + ' / ' + layout.cells.length + '　' + cell.ref + ' · ' + cell.role;
      await frame({
        stage: 2,
        title: '连接 ' + cell.ref,
        detail: cell.part + '　' + cell.name + (byUuid?' · 按原料号恢复放置并核对引脚':''),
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
  // A renderer-created component may still carry pending schematic metadata.
  // Flush it in its own session and verify the netlist before taking the
  // immutable transfer baseline. A later byte change still fails signoff.
  if(layout.usedUuid){
    await withBoard(ctx,async call=>{
      await checkSheet(call,plan)
      await call('if(!await eda.sch_Document.save())throw Error("原理图保存失败");await persist();await stable();return true;')
    })
    await validateFile(ctx.cli,path.join(ctx.dir,sheet))
  }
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
