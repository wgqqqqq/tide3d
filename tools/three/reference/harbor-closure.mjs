// Keep the archived game, camera and tracking commands. Only vary road access.
import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { load, hash } from '../../agent/archive.mjs';
import { engineId, run } from '../../agent/host.mjs';
import { compareCheckpoints, measure } from '../../agent/replay.mjs';

const out = process.argv[2] || 'target/r52/harbor';
const summary = JSON.parse(await readFile(join(out, 'summary.json')));
const { bundle, record } = await load(process.cwd(), summary.logic.runId);
assert.equal(summary.buildId, record.buildId);
assert.equal(summary.engineId, engineId());
const { ticks, seed, buildId } = summary;
const levelTicks = [3, 18, 24, 44, 100, 300, 599, 600, 610, 815, 816, 1068, 1069, 1141, 1800];
assert.equal(ticks, levelTicks.at(-1));
const press = (action, tick) => [
  { tick, action, pressed: true },
  { tick: tick + 1, action, pressed: false },
];
const base = record.input.events.filter((e) => !['bridge', 'north'].includes(e.action));
const result = { buildId, engineId: summary.engineId, ticks, seed };
for (const reopen of [false, true]) {
  const events = [
    ...base,
    ...press('bridge', 18),
    ...press('north', 18),
    ...(reopen ? press('bridge', 600) : []),
  ].sort((a, b) => a.tick - b.tick);
  const request = { bundle, seed, events, ticks, levelTicks };
  const control = await run({ ...request, host: 'macos', headless: true, frames: 0, capture: false });
  assert.deepEqual(control.diagnostics, []);
  const { checkpoints } = control.profile;
  assert.deepEqual(checkpoints.map((c) => c.tick), levelTicks);
  const samples = checkpoints.map(({ tick, state }) => {
    const { harbor: h, districts: d } = state.components;
    assert.equal(h.violations, 0);
    assert.equal(h.keys[0], 'truck-0');
    assert.equal(d.blocked, tick >= 18);
    assert.equal(h.closed, tick >= 18 && (!reopen || tick < 600));
    const delivered = reopen && tick >= 1069;
    assert.deepEqual(
      [h.stock, h.receipts, h.arrival],
      delivered ? [1, 1, 1069] : [0, 0, null],
    );
    const xzCm = h.vehicles[0].slice(4);
    if (tick === 44) {
      assert.equal(h.tracked, 'truck-0');
      assert.equal(d.carrierVisible, false);
    }
    if (tick >= 44 && (!reopen || tick < 600)) {
      assert.equal(d.stranded, 3);
      assert.deepEqual(xzCm, [-630, 62]);
    }
    if (reopen && tick === 610) {
      assert.equal(d.stranded, 0);
      assert(xzCm[0] > -630);
    }
    return { tick, xzCm, stranded: d.stranded, visible: d.carrierVisible, receipts: h.receipts };
  });
  const scenario = { inputHash: hash(JSON.stringify(events)), samples, hosts: {} };
  result[reopen ? 'reopen' : 'closed'] = scenario;
  for (const host of ['web', 'macos']) {
    // The negative control only draws the last frame. The recovery trial draws every tick.
    const frames = reopen ? ticks : 1;
    const runResult = await run({
      ...request, host, frames, paced: reopen, headless: false, prewarm: reopen, capture: true,
    });
    const { profile, diagnostics, snapshots, png } = runResult;
    assert.equal(profile.backend, host === 'web' ? 'WebGPU' : 'Metal');
    assert.deepEqual(diagnostics, []);
    assert.deepEqual(runResult.events, control.events);
    assert.deepEqual(snapshots.at(-1).components.harbor, control.snapshots.at(-1).components.harbor);
    const rounding = compareCheckpoints(profile.checkpoints, checkpoints);
    const stats = reopen ? measure(profile, ticks) : {};
    scenario.hosts[host] = {
      backend: profile.backend, frames, rounding, fullMs: stats.fullMs, completedFps: stats.completedFps,
    };
    const name = (reopen ? 'reopen-' : 'closed-') + host;
    await writeFile(join(out, name + '.png'), png);
    await writeFile(join(out, name + '.json'), JSON.stringify(profile) + '\n');
    console.log(name, frames, 'frames checked');
  }
}
await writeFile(join(out, 'blocked.json'), JSON.stringify(result, null, 2) + '\n');
