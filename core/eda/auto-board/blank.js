import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
const uuid = () => randomBytes(8).toString('hex');
export function makeBlank(dir, existing = {}) {
  const id = { board: uuid(), sch: uuid(), page: uuid(), pcb: uuid(), panel: uuid(), client: uuid() };
  for(const key of ['board','pcb']){
    if(existing[key]!==undefined){
      if(!/^[a-zA-Z0-9_-]{1,64}$/.test(existing[key]))throw Error('工程标识无效')
      id[key]=existing[key]
    }
  }
  const now = Date.now(),
    date = new Date(now).toISOString(),
    clock = { version: String(now), updateTime: now },
    title = 'Circuit';
  const { board, sch, page, pcb, panel, client } = id;
  const profile = {
    boards: { [board]: { uuid: board, title: 'Board1', zIndex: 1 } },
    schematics: { [sch]: { uuid: sch, name: 'Schematic1', board, source: '', ...clock } },
    sheets: { [page]: { uuid: page, title: 'P1', schematic_uuid: sch, zIndex: 1, source: '', ...clock } },
    pcbs: { [pcb]: { uuid: pcb, title: 'PCB1', board, parent_uuid: '', source: '', ...clock } },
    panels: { [panel]: { uuid: panel, title: 'Panel1', zIndex: null } },
    blockSymbols: {},
    owner: {},
    simSchematics: {},
    simulations: {},
  };
  fs.mkdirSync(dir, { recursive: true });
  const write = (name, data) => {
    const f = path.join(dir, name);
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.writeFileSync(f, data, { flag: 'wx' });
  };
  write(
    title + '.eprj3',
    JSON.stringify(
      {
        name: title,
        created_at: date,
        updated_at: date,
        archive: false,
        ticket: 0,
        g_ticket: 0,
        branches: [],
        boards: [],
        block_symbol_attrs_groups: {},
        default_sheet: page,
        pcb_count: 1,
        format: 'folder',
        profile,
        config: { defaultSheet: page, settings: {} },
      },
      null,
      2,
    ),
  );
  let ticket = 0;
  function doc(file, uuid, docType, meta) {
    const hdr =
      JSON.stringify({ type: 'DOCHEAD', ticket: ++ticket }) +
      '||' +
      JSON.stringify({ docType, client, uuid, ...clock, editVersion: '4.1.126', user: {} });
    write(
      file,
      hdr +
        '|\n' +
        JSON.stringify({ type: 'META', ticket, id: 'META' }) +
        '||' +
        JSON.stringify(meta) +
        (docType === 'SCH_PAGE' || docType === 'PCB'
          ? '|\n' +
            JSON.stringify({ type: 'CANVAS', ticket: ++ticket, id: 'CANVAS' }) +
            '||' +
            JSON.stringify(docType === 'PCB' ? { originX: 0, originY: 0, unit: 'mm', gridType: 'GRID', multiGridType: 'GRID', highlightValue: 1, layerBrightness: 1, gridXSize: 10, gridYSize: 10, snapXSize: 2, snapYSize: 2 } : { originX: 0, originY: 0, yAxisDirection: 'up' })
          : ''),
    );
  }
  doc('sch/Schematic1/Schematic1.ecfg', sch, 'SCH', { title: 'Schematic1', source: '', board, zIndex: null });
  doc('sch/Schematic1/P1.esch2', page, 'SCH_PAGE', { title: 'P1', schematic: sch, source: '', zIndex: 1 });
  doc('pcb/PCB1.epcb2', pcb, 'PCB', { title: 'PCB1', parent: '', source: '', board, zIndex: null });
  doc('panel/Panel1.epan2', panel, 'PANEL', { title: 'Panel1', zIndex: null });
  return id;
}
