// Run one native window at a time so the next check cannot steal input focus.
// Each reference module checks its own behavior and retains the actual frames.
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { resolve, join } from 'node:path';
import assert from 'node:assert/strict';

const mode = process.argv[2] ?? 'all';
assert.ok(
  ['all', 'macos', 'web'].includes(mode),
  'Usage: node tools/three/reference/labs.mjs [all|web|macos] [9|10|11|12]',
);
const batches = {
  12: ['frontier', 'barrier'],
  11: ['rigid', 'rigging', 'glow', 'frontier'],
  9: ['clearance', 'scene', 'input', 'pond'],
  10: ['overlap', 'motion', 'light', 'stream'],
};
const batch = process.argv[3] ?? '9';
assert.ok(Object.hasOwn(batches, batch), 'Expected batch 9, 10, 11 or 12');
const out = resolve('target/lab-check');
mkdirSync(out, { recursive: true });
const run = mkdtempSync(join(out, 'run-'));
console.log(run);
const results = {};
for (const name of batches[batch]) {
  const {
    result: { run: dir, report },
  } = await import('./' + name + '-lab.mjs');
  const checkpoints = (rows) => rows.map((row) => row.capture);
  if (mode === 'all') assert.deepEqual(checkpoints(report.web), checkpoints(report.macos));
  results[name] = {
    dir,
    build: report.build,
    verificationBuild: report.verificationBuild,
    checks: checkpoints(report.web ?? report.macos),
  };
}
const perHost = Object.values(results).reduce((sum, lab) => sum + lab.checks.length, 0);
writeFileSync(join(run, 'labs.json'), JSON.stringify({ mode, batch, perHost, results }, null, 2));
console.log('Verified', perHost, 'checkpoints per selected host. Results in', run);
