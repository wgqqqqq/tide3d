// Native compatibility probe, including hosted Windows machines with software
// adapters. Sparse readbacks are functional evidence only.
import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { build, run } from '../../agent/host.mjs';
import { stageAssetPack } from '../native/asset-pack.mjs';
import { checkSave, sha } from './harbor/audit.mjs';
import { trial, levels } from './harbor/mission.mjs';
import { checkFog } from './harbor/fog.mjs';
import { decodePngRgb } from './harbor/pixels.mjs';

const host = { win32: 'windows', darwin: 'macos' }[process.platform];
assert.ok(host, 'Expected Windows or macOS');
const [mode, ...extra] = process.argv.slice(2);
assert.ok(['logic', 'render'].includes(mode) && !extra.length, 'Expected logic or render');
const headless = mode === 'logic';
const entry = 'examples/tide-harbor/main.ts';
const out = resolve('target/beta-4/desktop');
const { bundle, buildId } = await build(entry);
await mkdir(out, { recursive: true });
const assetDir = join(out, 'staged');
const staged = await stageAssetPack(entry, assetDir);
assert.equal(staged.manifest.entries.length, 5);
const shots = [120, 260, 540, 740, 820, 1520, 1600];
const stepsPerFrame = 20;
const mission = trial(false);
const frames = headless ? 0 : mission.ticks / stepsPerFrame;
const { profile, diagnostics, samples } = await run({
  ...mission,
  bundle,
  host,
  headless,
  frames,
  stepsPerFrame,
  levelTicks: levels,
  ...(!headless && { assetDir, sampleFrames: shots.map((t) => t / stepsPerFrame) }),
});
assert.deepEqual(diagnostics, []);
assert.equal(profile.frames, frames);
assert.deepEqual(
  profile.checkpoints.map((c) => c.tick),
  levels,
);
const states = new Map(profile.checkpoints.map((c) => [c.tick, c.state.components.harbor]));
const at = (tick) => states.get(tick);
for (const [tick, h] of states) {
  assert.equal(h.tick, Math.min(1590, tick));
  assert.equal(h.totalAgents, 10000);
  assert.equal(h.violations, 0);
  assert.deepEqual(h.closed, h.visibleGates);
  assert.equal(h.city.totalBuildings, 380);
  assert.deepEqual(h.city.failures, []);
  assert.equal(h.city.cleanupErrors, 0);
  if (!headless) {
    assert.equal(h.landmarks.error, null);
    assert.deepEqual(h.landmarks.stream.failures, []);
  }
}
assert.deepEqual(at(120).closed, [1, 5, 9, 13, 17]);
assert.equal(at(120).liveRoute.etaSec, null);
assert.equal(at(240).manifest.key, 'veh-0259');
assert.deepEqual(at(240).liveRoute.routeNodes, [7, 2]);
assert.deepEqual(at(245).liveRoute.routeNodes, [7, 6, 1, 2]);
assert.ok(at(245).liveRoute.etaSec > at(240).liveRoute.etaSec);
assert.equal(at(540).state.repelled, 0);
assert.equal(at(555).state.repelled, 1);
assert.equal(at(1300).arrival, null);
assert.equal(at(1350).stock, 1);
assert.equal(at(1350).state.ignited, 0);
assert.equal(at(1500).orderStatus.arrivedTick, null);
assert.equal(at(1505).orderStatus.arrivedTick, 1505);
assert.equal(at(1585).result, 'guard');
const final = at(1600);
assert.equal(final.result, 'won');
assert.equal(final.arrival, 1311);
assert.deepEqual(final.orderStatus, { arrivedTick: 1505, destinationStock: 64 });
assert.deepEqual(final.sounds.counts, { barrier: 2, repel: 1, bell: 1, ignition: 1 });
const images = {};
if (headless) assert.equal(profile.backend, null);
else {
  assert.ok(profile.adapter);
  if (process.env.TIDE_CI_WARP_PATH) {
    assert.equal(profile.adapter, 'Microsoft Basic Render Driver');
    assert.match(profile.driver, /^1\.0\.23\./);
  }
  assert.ok(
    host === 'windows' ? ['Dx12', 'Vulkan'].includes(profile.backend) : profile.backend === 'Metal',
  );
  assert.ok(final.landmarks.lantern);
  assert.equal(samples.length, shots.length);
  for (const [index, data] of samples.entries()) {
    const { pixels, bpp, width, height } = decodePngRgb(data);
    assert.deepEqual([width, height], [640, 400]);
    const colors = new Set();
    // Exclude the HUD. A clear color with a working overlay isn't a rendered city.
    for (let y = 140; y < 240; y++)
      for (let x = 140; x < 500; x++) {
        const i = (y * width + x) * bpp;
        colors.add((pixels[i] << 16) | (pixels[i + 1] << 8) | pixels[i + 2]);
      }
    assert.ok(colors.size > 100, 'Missing scene detail at ' + shots[index]);
    images[shots[index]] = sha(data);
    await writeFile(join(out, shots[index] + '.png'), data);
  }
  assert.equal(new Set(Object.values(images)).size, shots.length);
}
const report = {
  host,
  arch: process.arch,
  mode,
  instanceStream: headless ? null : (process.env.TIDE_INSTANCE_STREAM ?? 'auto'),
  buildId,
  adapter: profile.adapter,
  driver: profile.driver,
  backend: profile.backend,
  ticks: mission.ticks,
  frames,
  checks: states.size,
  images,
  ...(!headless && { fog: await checkFog({ host, entry, bundle, assetDir, out }) }),
  save: checkSave(profile.saveText, 10000),
  result: final.result,
  selected: final.manifest.key,
  ...final.orderStatus,
  oil: final.arrival,
};
await writeFile(join(out, mode + '.json'), JSON.stringify(report, null, 2) + '\n');
console.log(report);
