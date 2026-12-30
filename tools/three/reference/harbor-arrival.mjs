// Re-run only the interval up to first receipt, in a fresh browser per route.
// Keep all draws. A control that fast-forwards to the last frame hides stalls.
import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { load } from '../../agent/archive.mjs';
import { engineId, run } from '../../agent/host.mjs';
import { measure } from '../../agent/replay.mjs';

const out = process.argv[2] || 'target/r50/harbor';
const read = async (file) => JSON.parse(await readFile(join(out, file), 'utf8'));
const { straightTick, detourTick, buildId } = await read('routes.json');
const summary = await read('summary.json');
assert.equal(summary.engineId, engineId());
assert.equal(buildId, summary.buildId);
const { record, bundle } = await load(process.cwd(), summary.logic.runId);
const results = { buildId, engineId: summary.engineId, runs: [] };
for (const [route, arrival] of [
  ['straight', straightTick],
  ['detour', detourTick],
]) {
  const ticks = arrival + 4;
  const events = record.input.events.filter(
    (e) => e.tick <= ticks && (route === 'detour' || e.action !== 'bridge'),
  );
  const { profile, snapshots, diagnostics } = await run({
    host: 'web',
    headless: false,
    capture: false,
    paced: true,
    bundle,
    ticks,
    frames: ticks,
    events,
    seed: summary.seed,
  });
  assert.deepEqual(diagnostics, []);
  const end = snapshots.at(-1).components.harbor;
  assert.deepEqual([end.arrival, end.receipts, end.stock], [arrival, 1, 1]);
  const m = measure(profile, ticks);
  const window = [];
  for (let tick = arrival - 2; tick <= arrival + 2; tick++) {
    const i = tick - 1;
    const cpu = profile.cpuMs.samples[i],
      full = profile.queueMs.samples[i];
    window.push({
      tick,
      draws: profile.draws[i],
      triangles: profile.triangles[i],
      cpuMs: +cpu.toFixed(4),
      fullMs: +full.toFixed(4),
      waitMs: +(full - cpu).toFixed(4),
    });
  }
  const { adapter, browser, backend, fullMs, firstMs, overBudget } = m;
  results.runs.push({
    route,
    ticks,
    arrival,
    adapter,
    browser,
    backend,
    fullMs,
    firstMs,
    overBudget,
    window,
  });
  console.log(route, window[2]);
}
await writeFile(join(out, 'arrival.json'), JSON.stringify(results, null, 2) + '\n');
