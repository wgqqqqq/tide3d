// Exercise both residence changes and detail switches in the real game.
// The renderers retain the same camera path, bundle, seed and active traffic.
import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { load } from '../../agent/archive.mjs';
import { engineId, run } from '../../agent/host.mjs';
import { compareCheckpoints } from '../../agent/replay.mjs';

const out = process.argv[2] || 'target/r52/harbor';
const summary = JSON.parse(await readFile(join(out, 'summary.json')));
const { bundle, record } = await load(process.cwd(), summary.logic.runId);
assert.equal(summary.buildId, record.buildId);
assert.equal(summary.engineId, engineId());
const cycles = 20;
const events = [], levelTicks = [];
for (let i = 0; i < cycles; i++) {
  for (const action of ['west', 'east', 'wide', 'wide']) {
    const tick = events.length + 1;
    events.push({ tick, action, pressed: true }, { tick: tick + 1, action, pressed: false });
    levelTicks.push(tick + 1);
  }
}
const ticks = events.length;
const request = { bundle, events, levelTicks, ticks, seed: summary.seed, capture: false };
const result = { buildId: summary.buildId, engineId: summary.engineId, cycles, ticks, hosts: {} };
const reference = await run({ ...request, host: 'macos', frames: 0, headless: true });
assert.deepEqual(reference.diagnostics, []);
const { checkpoints } = reference.profile;
assert.deepEqual(checkpoints.map((p) => p.tick), levelTicks);
const range = (values) => [Math.min(...values), Math.max(...values)];
for (const host of ['web', 'macos']) {
  const { profile, diagnostics } = await run({
    ...request, host, frames: ticks, headless: false, paced: true, prewarm: true,
  });
  assert.deepEqual(diagnostics, []);
  assert.equal(profile.backend, host === 'web' ? 'WebGPU' : 'Metal');
  assert.equal(profile.frames, ticks);
  assert.equal(profile.draws.length, ticks);
  assert(profile.draws.every((v) => v > 0));
  const rounding = compareCheckpoints(profile.checkpoints, checkpoints);
  assert.deepEqual(profile.residency.map((r) => r.tick), levelTicks);
  const visits = profile.residency.map((r, i, rows) => {
    const { districts: d, harbor: h } = checkpoints[i].state.components;
    const wide = i % 4 === 2;
    assert.equal(h.violations, 0);
    assert.equal(h.wide, wide);
    assert.deepEqual(d.near, wide ? [] : [i % 4 === 0 ? '-1,0' : '1,0']);
    assert.deepEqual(d.far, wide ? ['-1,0', '0,0', '1,0'] : ['0,0']);
    assert.equal(d.loaded - d.retired, wide ? 3 : 2);
    assert(r.geometryBytes > 0 && r.instanceBytes > 0);
    assert(r.releasedGeometryBytes > (rows[i - 1]?.releasedGeometryBytes ?? 0));
    return { ...r, draws: profile.draws[r.tick - 1] };
  });
  const phases = {};
  for (const [i, key] of ['west', 'east', 'panorama', 'returnEast'].entries()) {
    const rows = visits.filter((_, j) => j % 4 === i);
    const phase = {};
    for (const field of ['batches', 'geometryBytes', 'instanceBytes', 'baseImages', 'surfaceImages', 'draws']) {
      phase[field] = range(rows.map((row) => row[field]));
    }
    // The number of walkers can change. Repeated equal views must not retain
    // extra static geometry, batches or maps as the scene is rebuilt.
    if (i !== 0) {
      for (const field of ['batches', 'geometryBytes', 'baseImages', 'surfaceImages'])
        assert.equal(phase[field][0], phase[field][1], key + ' ' + field);
    }
    phases[key] = phase;
  }
  assert.deepEqual(phases.returnEast.geometryBytes, phases.east.geometryBytes);
  const { releasedBatches, releasedGeometryBytes } = visits.at(-1);
  result.hosts[host] = {
    backend: profile.backend, rounding, phases, releasedBatches, releasedGeometryBytes,
  };
  await writeFile(join(out, 'switches-' + host + '.json'), JSON.stringify(visits) + '\n');
}
await writeFile(join(out, 'switches.json'), JSON.stringify(result, null, 2) + '\n');
console.log('Checked', cycles, 'round trips on each host');
