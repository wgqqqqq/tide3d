// node tools/three/reference/texture-stream.mjs [output.json]
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { engineId, run } from '../../agent/host.mjs';
import { png } from '../../compare/frame-metrics.mjs';
import { bundleGame } from '../native/game-bundle.mjs';

const out = process.argv[2] || 'target/r54/texture-stream.json';
const side = 1024, cycles = 4, frames = 90;
const rgba = Buffer.alloc(side * side * 4);
rgba.fill(Buffer.from([41, 121, 199, 255]), 0, rgba.length / 2);
rgba.fill(Buffer.from([213, 87, 60, 255]), rgba.length / 2);
const fixture = png(rgba, side, side);
await mkdir('target', { recursive: true });
const dir = await mkdtemp('target/texture-stream-');
async function build() {
  try {
    const entry = join(dir, 'input.js');
    await writeFile(join(dir, 'texture.png'), fixture);
    await writeFile(entry, "import bytes from './texture.png';globalThis.textureFixture=bytes;");
    return await bundleGame('tools/three/reference/texture-stream-probe.js', { before: [entry] });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

const { buildId, bundle } = await build();
const report = {
  engineId: engineId(), buildId, side, compressedBytes: fixture.length, frames, cycles,
  viewport: [640, 400], hosts: {},
};
for (const host of ['macos', 'web']) {
  // headless:true is the logic-only host. Use offscreen Metal and headless Chrome.
  const { profile, ...result } = await run({
    host, bundle, side, cycles, frames, headless: false, paced: true, capture: false,
  });
  const { started, abandoned, visits, decoder, stream, empty } = result;
  assert.equal(profile.backend, host === 'macos' ? 'Metal' : 'WebGPU');
  assert.equal(profile.queueMs.samples.length, frames);
  assert.equal(profile.draws.length, frames);
  assert.equal(profile.draws[0], 1);
  assert.equal(result.tick, frames);
  assert.ok(result.backgroundTicks >= cycles);
  assert.equal(started.running, 2);
  assert.equal(started.queued, 1);
  assert.equal(started.completed, 0);
  assert.equal(started.pendingBytes, fixture.length * 3);
  assert.equal(abandoned.cancelled, 3);
  assert.equal(abandoned.reservedBytes, 3 * rgba.length);
  assert.equal(result.error?.key, '4,0');
  assert.equal(result.retries, 1);
  assert.equal(decoder.backend, host === 'macos' ? 'rust' : 'worker');
  assert.equal(decoder.peak, 2);
  assert.ok(decoder.decodeMs > 0);
  assert.equal(decoder.failed, 1);
  assert.equal(decoder.cancelled, 3);
  assert.equal(decoder.completed, 3 * cycles);
  assert.equal(decoder.pendingBytes + decoder.running + decoder.queued, 0);
  assert.equal(decoder.decodedBytes, 3 * cycles * rgba.length);
  assert.equal(result.uploaded, decoder.decodedBytes);
  assert.equal(result.releases, 3 * cycles);
  assert.equal(visits.length, cycles);
  for (const { tick, resident, retired } of visits) {
    assert.equal(profile.draws[tick - 1], 4);
    assert.equal(resident.baseImages, 3);
    assert.equal(resident.batches, 4);
    assert.equal(retired.baseImages, 0);
    assert.equal(retired.batches, 1);
  }
  assert.equal(stream.peakBytes, 3 * rgba.length);
  assert.equal(stream.loaded, 3 * cycles);
  assert.equal(stream.retired, stream.loaded);
  assert.deepEqual(stream.failures, []);
  assert.equal(stream.bytes + stream.running + stream.queued + stream.cleanupErrors, 0);
  assert.equal(empty.batches + empty.baseImages + empty.geometryBytes + empty.instanceBytes, 0);
  const { backend, browser, adapter } = profile;
  report.hosts[host] = { backend, browser, adapter, ...result };
}
assert.equal(engineId(), report.engineId);
await mkdir(dirname(out), { recursive: true });
await writeFile(out, JSON.stringify(report, null, 2) + '\n');
console.log(JSON.stringify(report));
