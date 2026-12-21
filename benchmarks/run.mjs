import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {execFileSync} from 'node:child_process';
import {cases} from './boards.mjs';
import {createSkillRegistry} from '../core/ecosystem/skills.js';
import {guidanceFor} from '../core/ecosystem/pcb-knowledge.js';
import {boardMetrics} from './metrics.mjs';
import {designBoardOnJlc, prepareDesign} from '../core/eda/auto-board/index.js';
import {runSchematicErc} from '../core/eda/auto-board/erc.js';
import {edaStatus, lookupCatalog} from '../core/eda/jlc-bridge.js';
import {redact, safeCleanup, atomicWrite} from '../core/runtime/project-store.js';

const root = fileURLToPath(new URL('../tmp/benchmarks/', import.meta.url));
const [label = 'run', selected] = process.argv.slice(2);
assert.match(label, /^[a-z0-9][a-z0-9-]{0,30}$/);
assert.ok(process.argv.length <= 4 && (!selected || cases.some(c => c.id === selected)),
  'Usage: node benchmarks/run.mjs [label] [board-id]');
assert.ok(edaStatus().available, 'JLCEDA Pro CLI is required for a native benchmark');
fs.mkdirSync(root, {recursive: true});
const output = fs.mkdtempSync(path.join(root, label + '-'));
const scratch = fs.mkdtempSync(path.join(output, 'scratch-'));
process.env.TEMP = process.env.TMP = process.env.TMPDIR = scratch;
const runCases = cases.filter(c => !selected || c.id === selected);
const source = execFileSync('git', ['rev-parse', 'HEAD'], {cwd: fileURLToPath(new URL('..', import.meta.url)), encoding: 'utf8'}).trim();
const ids = [...new Set(cases.flatMap(c => c.design.parts.map(p => p.part)))];
const catalogFile = path.join(root, 'catalog.json');
const signal = AbortSignal.timeout(1_200_000);
let catalog;
try {
  if (fs.existsSync(catalogFile) && !process.env.CIRCUILAB_BENCH_FRESH_CATALOG)
    catalog = JSON.parse(fs.readFileSync(catalogFile, 'utf8'));
  if (!catalog || !ids.every(id => catalog.some(item => item.part === id))) {
    catalog = await lookupCatalog(ids, {dataDir: scratch, signal});
    assert.deepEqual(ids.filter(id => !catalog.some(item => item.part === id)), [], 'Missing fixed catalog parts');
    atomicWrite(catalogFile, JSON.stringify(redact(catalog)));
  }
} catch (error) {
  safeCleanup(scratch);
  throw error;
}
const rows = [];
const readReport = (dir, file) => {
  const target = path.join(dir, 'agent', file);
  return fs.existsSync(target) ? JSON.parse(fs.readFileSync(target, 'utf8')) : null;
};

try {
  for (const fixture of runCases) {
    const workspace = path.join(output, fixture.id);
    fs.mkdirSync(workspace);
    const row = {id: fixture.id, ercErrors: null, ercWarnings: null, drcViolations: null,
      nativeRatlines: null, unconnectedNetworks: null, readback: null};
    let stage = 'ERC';
    try {
      const erc = runSchematicErc(fixture.design, catalog);
      row.ercErrors = erc.errors.length;
      row.ercWarnings = erc.warnings.length;
      assert.ok(erc.ok, erc.errors.join(', '));
      stage = 'design';
      const options = {
        workspace, target: 'jlc', componentPlan: fixture.design,
        lookup: async () => catalog, signal,
        emit(type, event) {
          if (type !== 'step') return;
          const step = event.steps?.at(-1);
          const summary = step?.label ?? '';
          if (/布线 |连接 |器件/.test(summary)) return;
          if (summary && summary !== stage) {
            stage = summary;
            console.error(fixture.id, summary);
          }
        },
      };
      const prepared = await prepareDesign(options);
      const registry=createSkillRegistry({builtinDir:fileURLToPath(new URL('../skills/',import.meta.url)),dataDir:scratch,projectsRoot:scratch});
      const {knowledge}=registry.match({prompt:'嘉立创 制造 '+fixture.id+' '+fixture.design.parts.map(p=>p.role).join(' '),
        board:{components:prepared.catalogPreview.map(c=>({...c,value:c.manufacturerPart}))}});
      // Fixed netlists bypass the model. Record only the backend checklist.
      row.guidance={matched:knowledge.matched,deliveries:[],manufacture:guidanceFor(knowledge,'manufacture'),
        inspect:guidanceFor(knowledge,'inspect'),pinCount:prepared.plan.pinReview.total};
      prepared.plan.guidance=row.guidance;
      const result = await designBoardOnJlc({...options, prepared});
      const {report, board} = result;
      assert.equal(result.backend, 'JLCEDA');
      assert.equal(report.layers, fixture.design.layers);
      assert.deepEqual([Math.round(board.width), Math.round(board.height)], [fixture.design.width, fixture.design.height]);
      Object.assign(row, {
        drcViolations: report.drcCount, nativeRatlines: report.ratlineCount,
        unconnectedNetworks: report.geometry.opens, readback: report.readback,
        stitchVias: report.geometry.stitchVias, attempts: report.repairHistory.length,
        ...boardMetrics(fixture, prepared.design, board),
      });
    } catch (error) {
      const report = readReport(workspace, 'drc-report.json');
      const last = report?.attempts?.at(-1);
      row.drcViolations = last?.drcCount ?? null;
      row.nativeRatlines = last?.ratlineCount ?? null;
      row.unconnectedNetworks = report?.geometry?.opens ?? null;
      row.attempts = report?.repairHistory?.length ?? null;
      row.stage = stage;
      row.error = redact(error.message).replaceAll(output, '<benchmark>').slice(0, 360);
    }
    row.passed = row.ercErrors === 0 && row.drcViolations === 0 && row.nativeRatlines === 0 &&
      row.unconnectedNetworks === 0 && row.readback && row.pinMismatches?.length === 0;
    rows.push(row);
    atomicWrite(path.join(output, 'metrics.json'), JSON.stringify({source, rows}, null, 2) + '\n');
    console.log(JSON.stringify(row));
  }
  console.log('Metrics: ' + path.relative(process.cwd(), path.join(output, 'metrics.json')));
  if (!rows.every(row => row.passed)) process.exitCode = 1;
} finally {
  safeCleanup(scratch);
}
