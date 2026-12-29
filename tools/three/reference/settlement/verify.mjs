// Compare the captured, restarted games with an uninterrupted Rust/Wasm world.
// The recipe fixtures are independent, so changes in either game's production
// rules require acknowledging the intended economic consequences here.
import { readFileSync as read, writeFileSync as write } from 'node:fs';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import { initSync, Simulation } from '../../../../target/tide3d-three/backend.js';
import { Settlement } from '../../../../packages/engine/settlement.js';

initSync({ module: read('target/tide3d-three/backend_bg.wasm') });
globalThis.__tideHost = { createSimulation: () => new Simulation() };
const summary = [];
for (const [sample, population, wait] of [
  ['nightport-storm', 100, false],
  ['nightport-storm', 100, true],
  ['nightport-storm', 1000, false],
  ['nightport-storm', 10000, false],
  ['outpost', 100, false],
]) {
  const path = join('target/settlement', sample, String(population), wait ? 'wait' : '');
  const reports = ['web', 'macos'].map((platform) =>
    JSON.parse(read(join(path, platform, 'result.json'))),
  );
  assert.equal(reports[0].buildId, reports[1].buildId);
  const [states, other] = reports.map((r) => ({ ...r.first.states, ...r.second.states }));
  assert.deepEqual(states, other);
  assert.equal(Object.keys(states).length, wait ? 10 : 11);
  assert.equal(
    reports[1].first.offscreenFramesDuringRun + reports[1].second.offscreenFramesDuringRun,
    0,
  );
  const rules =
    sample === 'outpost'
      ? {
          seed: 4207,
          stock: 12,
          reserve: 18,
          capacity: 24,
          batch: 9,
          input: 3,
          output: 2,
          period: 75,
          travel: 42,
          detour: 72,
          hireCost: 12,
          freight: 3,
          price: 6,
          credits: 40,
        }
      : { seed: 7104, stock: 14 };
  const continuous = new Settlement({ ...rules, population });
  let arrival,
    stopped,
    restarted,
    prev = 0;
  const milestones = {};
  for (const tag of Object.values(states)) {
    if (tag.capture === 'reset') continue;
    milestones[tag.supply.tick] = tag;
  }
  for (let n = 1; n <= 1380; n++) {
    if (n === 121) continuous.closeFor(1080);
    if (!wait && (n === 460 || n === 698)) continuous.hire();
    const s = continuous.step();
    if (s.stalled) stopped ??= n;
    if (s.delivered) arrival ??= n;
    if (n > stopped && s.produced > prev) restarted ??= n;
    prev = s.produced;
    if (milestones[n]) {
      for (const [field, value] of Object.entries(s)) {
        assert.equal(milestones[n].supply[field], value, sample + ' ' + n + ' ' + field);
      }
      delete milestones[n];
    }
  }
  assert.deepEqual(milestones, {});
  assert.ok(stopped < arrival && arrival <= restarted);
  continuous.dispose();
  const { produced, credits, spent, delivered, won, decisions } = states.clear.supply;
  const available = ['first-timing.json', 'surface-timing.json'].flatMap(
    (f) => JSON.parse(read(join(path, 'macos', f))).rows,
  );
  summary.push({
    sample,
    population,
    wait,
    states: Object.keys(states).length,
    stopped,
    arrival,
    restarted,
    produced,
    credits,
    spent,
    delivered,
    won,
    decisions,
    webLargestRendererMiB: Math.max(
      ...['first', 'second'].map((part) => reports[0][part].maxRendererRssMiB),
    ),
    macPeakMiB: Math.max(...['first', 'second'].map((part) => reports[1][part].peakRssMiB)),
    macMaxStageMs: Math.round(Math.max(...available.flatMap((row) => row.slice(0, 5)))),
  });
}
console.table(summary);
write('target/settlement/summary.json', JSON.stringify(summary, null, 2) + '\n');
