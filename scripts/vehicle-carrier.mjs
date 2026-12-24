// Standalone hardware regression. A new project is created for every run.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildCarrier } from '../core/eda/vehicle-carrier.js';
import { safeCleanup } from '../core/runtime/project-store.js';

const root = fileURLToPath(new URL('../tmp/', import.meta.url));
fs.mkdirSync(root, { recursive: true });
const workspace = fs.mkdtempSync(path.join(root, 'vehicle-carrier-'));
const scratch = fs.mkdtempSync(path.join(root, 'vehicle-carrier-scratch-'));
process.env.TEMP = process.env.TMP = process.env.TMPDIR = scratch;
try {
  const { artifact, carrier } = await buildCarrier({
    workspace, signal: AbortSignal.timeout(600_000),
    emit(type, event) {
      if (type === 'step') {
        for (const step of event.steps ?? []) {
          if (step.status === 'active') console.error(step.label);
        }
      }
    },
  });
  console.log(JSON.stringify({ workspace, artifact, carrier }, null, 2));
} finally {
  safeCleanup(scratch);
}
