// node tools/three/reference/partition-stream.mjs [output.json]
// Asynchronous local geometry, no external requests or host windows.
import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { engineId, run } from '../../agent/host.mjs';
import { bundleGame } from '../native/game-bundle.mjs';

const out = process.argv[2] || 'target/r53/partition-stream.json';
const { buildId, bundle } = await bundleGame('tools/three/reference/partition-stream-probe.js');
const cycles = 20;
const frames = 1 + 2 * cycles;
const report = { engineId: engineId(), buildId, cycles, frames, hosts: {} };
for (const host of ['macos', 'web']) {
  const { profile, samples, totals, closed, empty } = await run({
    bundle, host, frames, paced: true, headless: false, capture: false,
  });
  assert.equal(profile.backend, host === 'web' ? 'WebGPU' : 'Metal');
  assert.equal(profile.queueMs.samples.length, frames);
  assert.equal(samples.length, frames);
  assert.equal(profile.draws.length, frames);
  for (const [i, { x, view, residency }] of samples.entries()) {
    const tight = i % 2 === 1;
    const n = tight ? 1 : 3;
    assert.equal(x, Math.floor(i / 2) % 2 ? -4 : 4);
    assert.equal(profile.draws[i], n);
    assert.deepEqual(view.near, [x + ',0']);
    assert.deepEqual(view.far, tight ? [] : [x - 1 + ',0', x + 1 + ',0'].sort());
    assert.deepEqual(view.failures, []);
    assert.equal(view.running + view.queued + view.cleanupErrors, 0);
    assert.equal(view.deferred, 5 - n);
    assert.equal(view.peakBytes, 1216);
    assert.equal(view.bytes, tight ? 912 : 1216);
    assert.equal(view.bytes, view.budgetBytes);
    assert.equal(residency.geometryBytes, view.bytes);
    assert.equal(residency.batches, n);
    assert.equal(residency.instanceBytes, n * 68);
  }
  const loaded = 3 * (cycles + 1);
  assert.deepEqual(totals, {
    starts: loaded + 2, aborts: 2, releases: loaded + 2, late: 2, peak: 2, running: 0, nodes: 0,
  });
  assert.equal(closed.loaded, loaded);
  assert.equal(closed.retired, loaded);
  assert.equal(closed.cancelled, 2);
  assert.equal(closed.cleanupErrors + closed.bytes, 0);
  assert.equal(empty.geometryBytes + empty.instanceBytes + empty.batches, 0);
  report.hosts[host] = {
    backend: profile.backend, adapter: profile.adapter, browser: profile.browser,
    totals, full: samples[0], reduced: samples[1], closed, empty,
  };
}
assert.equal(engineId(), report.engineId);
await mkdir(dirname(out), { recursive: true });
await writeFile(out, JSON.stringify(report, null, 2) + '\n');
console.log(JSON.stringify(report));
