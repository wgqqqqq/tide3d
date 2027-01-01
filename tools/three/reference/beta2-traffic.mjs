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
    const { cycles, affected, affectedAt9000, unchangedSince9000 } = row.gridlock;
    const ringLanes = new Set();
    let ringMembers = 0;
    for (const loop of cycles) {
      assert.ok(loop.length >= 2);
      for (const [i, lane] of loop.entries()) {
        assert.equal(lane.to, loop[(i + 1) % loop.length].from);
        assert.ok(lane.tailProgress >= 0 && lane.tailProgress < 2 * row.gap);
        assert.ok(lane.count > 1 && lane.head !== lane.tail);
        const key = lane.from + '>' + lane.to;
        assert.ok(!ringLanes.has(key));
        ringLanes.add(key);
        ringMembers += lane.count;
      }
    }
    assert.ok(ringMembers <= affected && affected <= row.count);
    assert.equal(unchangedSince9000, affectedAt9000);
    assert.ok(unchangedSince9000 <= row.stalled);
    assert.equal(row.firstCycleSample !== null, cycles.length > 0);
    if (row.longestStop >= 1800) assert.equal(affected, row.count);
    if (row.count <= 640) {
      assert.equal(row.receipts, row.count);
      assert.equal(row.stalled, 0);
      assert.equal(row.longestStop, 0);
      assert.equal(affected, 0);
      assert.ok(row.oil > 0);
    }
  }
  assert.ok(rows.detour480.oil > rows.direct480.oil);
  report.hosts[host] = rows;
  console.table(
    Object.entries(rows).map(([name, { gridlock, ...row }]) => ({
      name,
      ...row,
      cycles: gridlock.cycles.length,
      affected: gridlock.affected,
    })),
  );
}
assert.deepEqual(report.hosts.macos, report.hosts.web);
await writeFile(join(out, 'report.json'), JSON.stringify(report, null, 2) + '\n');
