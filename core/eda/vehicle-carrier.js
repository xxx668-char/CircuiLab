// Passive 3.3 V interface only. No level translation, sensor processing or motor power.
import fs from 'node:fs';
import path from 'node:path';
import { designBoardOnJlc } from './auto-board/index.js';
import { digest, member, sheet } from './auto-board/native.js';
import { parseBoardText } from './board-loader.js';
import { atomicWrite } from '../runtime/project-store.js';

const nets = ['3V3', 'GND', 'S1', 'S2', 'S3', 'S4', 'S5'];
// Nominal connector geometry from the C2932700 footprint. Tolerance covers
// source file unit conversions, not manufacturing tolerances or cable fit.
const close = (x, y) => Number.isFinite(x) && Math.abs(x - y) < 0.01;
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
  const components = board?.components ?? [];
  const refs = components.map(c => c.ref).sort();
  if (refs.join(',') !== 'J1,J2' || pads.length !== 14)
    errors.push('应为 J1、J2 两排各 7 针，共 14 个焊盘');
  if (components.some(c => c.part !== 'C2932700' || c.layer !== 'TOP'))
    errors.push('两排插针应为顶面安装的 C2932700');
  if (!close(board?.width, 22) || !close(board?.height, 13) ||
      !Array.isArray(board?.layers) || [...board.layers].sort().join(',') !== 'BOTTOM,TOP')
    errors.push('原生板框应为 22 × 13 mm 双层板');
  for (const ref of ['J1', 'J2']) {
    const row = [];
    for (const { pin, net } of contacts) {
      const matches = pads.filter(p => p.ref === ref && String(p.num) === pin);
      const pad = matches[0];
      const id = ref + '.' + pin;
      if (matches.length !== 1 || pad.net !== net) errors.push(id + ' 必须唯一连接 ' + net);
      if (!pad || !Number.isFinite(pad.x) || !Number.isFinite(pad.y) ||
        !close(pad.drill, 1.1) || pad.plated !== true || pad.slot || pad.layer !== 'ALL')
        errors.push(id + ' 需要直径 1.1 mm 的圆形金属化通孔');
      row.push(pad);
    }
    rows.push(row);
  }
  if (!errors.length) {
    const [a, b] = rows;
    const dx = a[1].x - a[0].x, dy = a[1].y - a[0].y;
    const ox = b[0].x - a[0].x, oy = b[0].y - a[0].y;
    // PCB coordinates start at the upper left in the readback representation.
    // Reject a mirrored pair even if both mirrored rows retain their net labels.
    if (!close(a[0].x, 3.38) || !close(a[0].y, 2.69) ||
      !close(dx, 2.54) || !close(dy, 0) || !close(oy, 7.62))
      errors.push('插针首脚位置、安装方向或排针顺序不符');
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

export function reviewCarrierChecks(report, erc) {
  const errors = [];
  if (report?.passed !== true || report.readback !== true || report.drcCount !== 0 ||
    report.ratlineCount !== 0 || report.geometry?.opens !== 0)
    errors.push('PCB 未通过原生 DRC、飞线、连通性或回读检查');
  if (erc?.ok !== true || !Array.isArray(erc.errors) || erc.errors.length ||
    report?.ercPassed !== true || report.ercErrorCount !== 0)
    errors.push('原理图 ERC 未完成或未通过');
  return errors;
}

export async function buildCarrier({ workspace, signal, emit, withEdaLock }) {
  signal?.throwIfAborted();
  if (!path.isAbsolute(workspace)) throw Error('请使用独立工作目录的绝对路径');
  // A fresh child beneath a junction still points outside the intended project.
  // Resolve its nearest existing ancestor before making even an empty folder.
  let ancestor = path.resolve(workspace);
  while (!fs.existsSync(ancestor) && path.dirname(ancestor) !== ancestor)
    ancestor = path.dirname(ancestor);
  if (path.relative(ancestor, fs.realpathSync.native(ancestor)))
    throw Error('禁止通过链接目录创建转接板');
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
  errors.push(...reviewCarrierChecks(report, erc));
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
