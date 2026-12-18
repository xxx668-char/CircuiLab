import assert from 'node:assert/strict';
import fs from 'node:fs';

const [beforeFile, afterFile] = process.argv.slice(2);
assert.ok(beforeFile && afterFile, 'Usage: node benchmarks/compare.mjs BEFORE.json AFTER.json');
const load = file => {
  const {rows} = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.ok(Array.isArray(rows) && rows.length === 3, 'A comparison requires all three benchmark boards');
  return new Map(rows.map(row => [row.id, row]));
};
const before = load(beforeFile), after = load(afterFile);
assert.deepEqual([...after.keys()].sort(), [...before.keys()].sort());
const improved = [], regressed = [], missing = [];
for (const [id, base] of before) {
  const candidate = after.get(id);
  if (candidate.passed !== true) regressed.push({board: id, metric: 'acceptance', detail: candidate.error});
  function check(metric, initial, final, maximize = false) {
    if (!Number.isFinite(final)) {
      missing.push({board: id, metric});
      return;
    }
    if (!Number.isFinite(initial)) return;
    const change = Math.round((final - initial) * 1000) / 1000;
    if (!change) return;
    const target = (maximize ? change > 0 : change < 0) ? improved : regressed;
    target.push({board: id, metric, before: initial, after: final});
  }
  for (const key of ['ercErrors', 'ercWarnings', 'drcViolations', 'nativeRatlines', 'unconnectedNetworks',
    'trackLengthMm', 'vias'])
    check(key, base[key], candidate[key]);
  for (const key of ['powerWidthsMm', 'decouplingMm', 'connectorPullDownMm'])
    for (const name of Object.keys(base[key] ?? {}))
      check(key + '.' + name, base[key][name], candidate[key]?.[name], key === 'powerWidthsMm');
}
const acceptable = !missing.length && !regressed.length && improved.length > 0;
console.log(JSON.stringify({acceptable, improved, regressed, missing}, null, 2));
if (!acceptable) process.exitCode = 1;
