import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { build, engineId, run } from '../../agent/host.mjs';

const out = process.argv[2] || 'target/beta-2/traffic';
await mkdir(out, { recursive: true });
const { bundle, buildId } = await build('tools/three/reference/beta2-traffic.ts');
const report = { engineId: engineId(), buildId, hosts: {} };
const ticks = 10800;
for (const host of ['macos', 'web']) {
  const { diagnostics, profile } = await run({
    bundle,
    host,
    seed: 42,
    events: [],
    headless: true,
    ticks,
    frames: 0,
    levelTicks: [ticks],
  });
  assert.deepEqual(diagnostics, []);
  const rows = profile.checkpoints[0].state.components;
  assert.equal(Object.keys(rows).length, 8);
  for (const row of Object.values(rows)) {
    assert.equal(row.tick, ticks);
    row.meanWaiting = row.waitingAgentTicks / (row.count * ticks);
    assert.equal(row.lanes, 80);
    assert.equal(row.violations, 0);
    assert.ok(row.trips > 0 && row.receipts > 0 && row.receipts <= row.count);
    if (row.count === 480) {
      assert.equal(row.receipts, row.count);
      assert.equal(row.stalled, 0);
      assert.equal(row.longestStop, 0);
      assert.ok(row.oil > 0);
    }
  }
  assert.ok(rows.detour480.oil > rows.direct480.oil);
  report.hosts[host] = rows;
  console.table(rows);
}
assert.deepEqual(report.hosts.macos, report.hosts.web);
await writeFile(join(out, 'report.json'), JSON.stringify(report, null, 2) + '\n');
