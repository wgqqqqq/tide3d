// From the repo root: node tools/three/reference/residency-cycle.mjs [output.json]
import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { engineId, run } from '../../agent/host.mjs';
import { bundleGame } from '../native/game-bundle.mjs';

const out = process.argv[2] || 'target/r52/residency.json';
const { buildId, bundle } = await bundleGame('tools/three/reference/residency-probe.js');
const cycles = 20;
const frames = 1 + 2 * cycles;
const report = { engineId: engineId(), buildId, cycles, frames, hosts: {} };

for (const host of ['macos', 'web']) {
  // headless=true selects logic only in the agent API. Use its offscreen
  // rendering path here, with one completed submission per callback.
  const { profile, samples, empty } = await run({
    bundle,
    host,
    frames,
    paced: true,
    capture: false,
    headless: false,
  });
  const { adapter, backend, browser, draws } = profile;
  assert.equal(backend, host === 'web' ? 'WebGPU' : 'Metal');
  assert.equal(draws.length, frames);
  assert.equal(samples.length, frames);
  assert.equal(profile.queueMs.samples.length, frames);
  const baseline = samples[0].after;
  const loaded = samples[1].after;
  const plane = 4 * 32 + 6 * 4;
  const box = 24 * 32 + 36 * 4;
  function expected(present, retired) {
    return {
      batches: present ? 3 : 1,
      activeBatches: present ? 3 : 1,
      geometryBytes: plane + (present ? plane + box : 0),
      instanceBytes: 68 * (present ? 4 : 1),
      releasedBatches: 2 * retired,
      releasedGeometryBytes: retired * (plane + box),
      baseImages: present ? 2 : 1,
      surfaceImages: present ? 2 : 1,
    };
  }
  for (const [i, sample] of samples.entries()) {
    const present = i % 2 === 1;
    const retired = Math.floor(i / 2);
    assert.equal(draws[i], present ? 3 : 1);
    assert.equal(sample.uploads, i === 0 ? 1 : present ? 2 : 0);
    // An explicit release must precede lazy eviction by the next render.
    if (i) assert.deepEqual(sample.before, expected(false, retired));
    assert.deepEqual(sample.after, expected(present, retired));
    assert.equal(sample.textureBytes, i === 0 || present ? 8 : 0);
  }
  assert.deepEqual(empty, {
    batches: 0,
    activeBatches: 0,
    geometryBytes: 0,
    instanceBytes: 0,
    releasedBatches: 2 * cycles + 1,
    releasedGeometryBytes: cycles * (plane + box) + plane,
    baseImages: 0,
    surfaceImages: 0,
  });
  report.hosts[host] = {
    backend,
    adapter,
    browser,
    baseline,
    loaded,
    unloaded: samples.at(-1).after,
    empty,
    completedDraws: draws.reduce((a, b) => a + b, 0),
    unloadsBeforeDraw: cycles,
  };
}
assert.equal(engineId(), report.engineId);
await mkdir(dirname(out), { recursive: true });
await writeFile(out, JSON.stringify(report, null, 2) + '\n');
console.log(JSON.stringify(report));
