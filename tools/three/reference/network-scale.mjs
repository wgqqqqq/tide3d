// node tools/three/reference/network-scale.mjs [out] [--sdk target/tide3d-three]
// Headless. Compare 60 Hz full decisions with bounded observation,
// a detour, a complete cut, a reordered restart, and eventual reopening.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { simulate } from './network-workload.mjs';
import { engineId, run } from '../../agent/host.mjs';
import { bundleGame } from '../native/game-bundle.mjs';

const {
  positionals,
  values: { sdk },
} = parseArgs({
  options: { sdk: { type: 'string', default: 'target/tide3d-three' } },
  allowPositionals: true,
});
assert(positionals.length <= 1);
const out = positionals[0] || 'target/r53';
const { initSync, Simulation } = await import(pathToFileURL(join(sdk, 'backend.js')).href);
const wasm = await readFile(join(sdk, 'backend_bg.wasm'));
initSync({ module: wasm });
globalThis.__tideHost = { createSimulation: () => new Simulation() };

const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');
const compact = ({ frames, ...graph }) => ({
  ...graph,
  frames: frames.map(({ save, ...metrics }) => ({
    ...metrics,
    bytes: Buffer.byteLength(save),
    sha256: sha256(save),
  })),
});
const full = simulate(false);
const tiered = simulate(true);
assert.equal(tiered.cuts, 32);
for (const [i, state] of tiered.frames.entries()) {
  const baseline = full.frames[i];
  assert.equal(state.violations, 0);
  assert.equal(baseline.visible, 1000);
  assert.equal(baseline.cruising, 0);
  assert.ok(state.save === baseline.save, 'Tiered state changed at tick ' + state.tick);
}
const [start, detour, cut, resume, open, last] = tiered.frames;
assert.ok(start.cruising > 0 && start.visible > 0 && start.visible < 1000);
assert.ok(detour.rerouted > 0 && detour.stranded === 0);
assert.ok(cut.stranded > 0 && cut.waiting > 0 && cut.visible === 0);
assert.ok(resume.stranded > 0 && resume.visible === 0);
assert.ok(open.stranded === 0 && last.delivered > open.delivered);
assert.ok(start.trackedCm[0] < 0 && last.trackedCm[0] > 0);
const { bundle, buildId } = await bundleGame('tools/three/reference/network-scale-probe.js');
const hosts = {};
await mkdir(out, { recursive: true });
for (const host of ['macos', 'web']) {
  const { result, profile, png, count } = await run({
    bundle,
    host,
    headless: false,
    frames: 1,
    capture: true,
  });
  assert.deepEqual(compact(result), compact(tiered));
  assert.equal(count, 1000);
  assert.equal(profile.lastFrame.draws, 1);
  assert.equal(profile.backend, host === 'web' ? 'WebGPU' : 'Metal');
  await writeFile(join(out, 'network-' + host + '.png'), png);
  hosts[host] = {
    backend: profile.backend,
    adapter: profile.adapter,
    submitted: count,
    draws: profile.lastFrame.draws,
  };
}
const report = {
  mode: 'Node/Wasm full vs tiered, then WebGPU and Metal tiered with reversed restart and a final full view',
  hosts,
  engineId: engineId(),
  buildId,
  wasmSha256: sha256(wasm),
  units: 1000,
  checkpointBytesExact: true,
  ...compact(tiered),
};
await writeFile(join(out, 'network-scale.json'), JSON.stringify(report, null, 2) + '\n');
console.log(JSON.stringify(report));
