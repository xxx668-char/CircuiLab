// Passive 3.3 V interface only. No level translation, sensor processing or motor power.
import fs from 'node:fs';
import path from 'node:path';
import { designBoardOnJlc } from './auto-board/index.js';
import { digest, member, sheet } from './auto-board/native.js';
import { parseBoardText } from './board-loader.js';
import { atomicWrite } from '../runtime/project-store.js';

const nets = ['3V3', 'GND', 'S1', 'S2', 'S3', 'S4', 'S5'];
const pins = () => nets.map((net, i) => ({
  pin: String(i + 1), net, from: 'J1.' + (i + 1), to: 'J2.' + (i + 1),
}));

export function carrierDesign() {
  return {
    name: 'Optical-5-Passive', layers: 2, width: 22, height: 13, fixedSize: true,
    parts: ['J1', 'J2'].map((ref, i) => ({
      ref, part: 'C2932700', role: i ? 'Controller' : 'Sensor array',
      x: 0, y: i ? -3.81 : 3.81, rotation: 0, fixed: true,
      pins: Object.fromEntries(pins().map(p => [p.pin, p.net])),
    })),
  };
}

// Reconstruct contacts from the PCB itself. Matching net labels alone do not
// establish physical continuity, which additionally requires the native checks.
export function inspectCarrier(board) {
  const errors = [];
  const contacts = pins();
  const rows = [];
  const pads = board?.pads ?? [];
  const refs = (board?.components ?? []).map(c => c.ref).sort();
  if (refs.join(',') !== 'J1,J2' || pads.length !== 14)
    errors.push('应为 J1、J2 两排各 7 针，共 14 个焊盘');
  for (const ref of ['J1', 'J2']) {
    const row = [];
    for (const { pin, net } of contacts) {
      const matches = pads.filter(p => p.ref === ref && String(p.num) === pin);
      const pad = matches[0];
      const id = ref + '.' + pin;
      if (matches.length !== 1 || pad.net !== net) errors.push(id + ' 必须唯一连接 ' + net);
      if (!pad || !Number.isFinite(pad.x) || !Number.isFinite(pad.y) ||
        !(pad.drill > 0) || !pad.plated || pad.slot) errors.push(id + ' 需要有效的圆形金属化通孔');
      row.push(pad);
    }
    rows.push(row);
  }
  if (!errors.length) {
    const [a, b] = rows;
    const dx = a[1].x - a[0].x, dy = a[1].y - a[0].y;
    const ox = b[0].x - a[0].x, oy = b[0].y - a[0].y;
    const close = (x, y) => Math.abs(x - y) < 0.01;
    if (!close(Math.hypot(dx, dy), 2.54) || !close(Math.hypot(ox, oy), 7.62) ||
      !close((ox * dx + oy * dy) / 2.54, 0))
      errors.push('排针脚距应为 2.54 mm，排距应为 7.62 mm');
    for (const row of rows) {
      if (row.some((p, i) => !close(p.x, row[0].x + i * dx) || !close(p.y, row[0].y + i * dy)))
        errors.push(row[0].ref + ' 排针错位或方向不一致');
    }
  }
  return { ok: !errors.length, pins: contacts, errors };
}

export async function buildCarrier({ workspace, signal, emit, withEdaLock }) {
  signal?.throwIfAborted();
  if (!path.isAbsolute(workspace)) throw Error('请使用独立工作目录的绝对路径');
  if (fs.existsSync(workspace)) {
    const info = fs.lstatSync(workspace);
    if (info.isSymbolicLink() || !info.isDirectory() || fs.readdirSync(workspace).length)
      throw Error('只允许在新的空目录中生成转接板');
  } else fs.mkdirSync(workspace, { recursive: true });
  // Reserve the namespace exclusively, even with simultaneous requests.
  fs.mkdirSync(path.join(workspace, 'agent'));
  const result = await designBoardOnJlc({
    workspace, componentPlan: carrierDesign(), target: 'jlc', webResearch: false,
    emit, signal, withEdaLock,
  });
  const { artifact, report } = result;
  const agentFile = file => path.join(workspace, 'agent', file);
  const read = file => fs.readFileSync(path.join(workspace, 'board', file));
  const erc = JSON.parse(fs.readFileSync(agentFile('erc-report.json'), 'utf8'));
  const raw = read(member);
  const pcbHash = digest(raw), schHash = digest(read(sheet));
  const board = parseBoardText(raw.toString('utf8'), member);
  const { pins, errors } = inspectCarrier(board);
  if (pcbHash !== artifact.sha256 || pcbHash !== report.pcbHash || schHash !== report.schHash)
    errors.push('PCB 或原理图哈希与验收时不一致');
  if (report.passed !== true || report.readback !== true || report.drcCount !== 0 ||
    report.ratlineCount !== 0 || report.geometry?.opens !== 0)
    errors.push('PCB 未通过原生 DRC、飞线、连通性或回读检查');
  if (!erc.ok || erc.errors.length || report.ercPassed === false || report.ercErrorCount > 0)
    errors.push('原理图 ERC 未通过');
  const carrier = {
    ok: !errors.length, pins, errors, pcbHash, schHash,
    erc: erc.errors.length, ercWarnings: erc.warnings.length,
    nativeErc: report.ercErrorCount ?? null, nativeErcWarnings: report.ercWarningCount ?? null,
    edaVersion: report.edaVersion, drc: report.drcCount, ratlines: report.ratlineCount,
    opens: report.geometry?.opens, readback: report.readback,
    board: { widthMm: board.width, heightMm: board.height, components: board.components.length,
      pads: board.pads.length, tracks: board.tracks.length, vias: board.vias.length, layers: board.layers.length },
    scope: '仅核验 3.3 V 无源直通转接板。传感器、主控、线束方向、电平与实物尚未验证。',
  };
  atomicWrite(agentFile('carrier.json'), JSON.stringify(carrier, null, 2));
  if (!carrier.ok) throw Error('转接板复核失败 · ' + errors.join('，'));
  return { ...result, board, carrier };
}
