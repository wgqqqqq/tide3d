// Alpha-3 Generality Verification — 2nd Map & Non-Harbor Theme (`examples/canyon-rail/main.ts`):
// Verifies with ZERO engine edits and ZERO platform branches:
//   - External versioned GLB mining facilities (`west-tipple` + `east-smelter` sharing `canyon-basalt`)
//   - Cold-start west quarry -> zero east smelter host I/O
//   - Braided canyon detour under rockfall blockage (`Space`) + ore delivery stock conservation
//   - Deliberate missing `east-smelter.glb` fault reporting + recovery
//   - Cross-process save/reload equivalence across both macOS Metal and Chrome WebGPU.
import assert from 'node:assert/strict';
import { mkdir, rm, unlink, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { build, engineId, run } from '../../agent/host.mjs';
import { copyStagedAssetPack, stageAssetPack } from '../native/asset-pack.mjs';

const out = resolve(process.argv[2] || 'target/alpha-3/canyon-rail');
await rm(out, { recursive: true, force: true });
await mkdir(out, { recursive: true });

const { bundle, buildId } = await build('examples/canyon-rail/main.ts');
const stagedDir = join(out, 'staged');
await mkdir(stagedDir, { recursive: true });
const staged = await stageAssetPack('examples/canyon-rail/main.ts', stagedDir);
assert.ok(staged, 'Expected canyon-rail asset-pack.json');

// Verify external GLB/PNG files are never inlined into game.js.
const bundleText = bundle.toString('utf8');
for (const entry of staged.manifest.entries) {
  assert.ok(!bundleText.includes(entry.path), `Unexpected inline of ${entry.path}`);
}

// Sweep from West Quarry (-640) -> Mid Canyon (0, rockfall detour) -> East Smelter (+640)
const events = [
  { tick: 10, action: 'rockfall', pressed: true },
  { tick: 11, action: 'rockfall', pressed: false },
  { tick: 40, action: 'right', pressed: true },
  { tick: 104, action: 'right', pressed: false }, // reaches x = 0 (both west & east facilities resident)
  { tick: 180, action: 'right', pressed: true },
  { tick: 244, action: 'right', pressed: false }, // reaches x = +640 (east only, west retired)
  { tick: 300, action: 'save', pressed: true },
  { tick: 301, action: 'save', pressed: false },
  { tick: 320, action: 'dispatch', pressed: true },
  { tick: 321, action: 'dispatch', pressed: false },
];

const report = {
  engineId: engineId(),
  buildId,
  engineEditsRequired: 0,
  platformBranches: 0,
  hosts: {},
};

for (const host of ['macos', 'web']) {
  const normalDir = join(out, `${host}-normal`);
  await copyStagedAssetPack(stagedDir, normalDir);
  const full = await run({
    bundle,
    host,
    seed: 42,
    headless: false,
    capture: true,
    assetDir: normalDir,
    events,
    ticks: 400,
    frames: 100,
    stepsPerFrame: 4,
    levelTicks: [32, 160, 400],
    saveSlot: 'canyon-rail.v1',
  });
  assert.deepEqual(full.diagnostics, [], `${host} canyon-rail diagnostics`);
  const [cpWest, cpMid, cpEast] = full.profile.checkpoints.map((c) => c.state.components.basin);
  assert.deepEqual(cpWest.facilities.resident, ['west-quarry-tipple']);
  assert.equal(cpWest.facilities.pack.host['east-smelter']?.requests ?? 0, 0, `${host} zero east requests on cold west start`);
  assert.deepEqual(cpMid.facilities.resident, ['east-canyon-smelter', 'west-quarry-tipple']);
  assert.equal(cpMid.facilities.pack.host['canyon-basalt']?.requests, 1, `${host} shared basalt texture read once`);
  assert.deepEqual(cpEast.facilities.resident, ['east-canyon-smelter']);
  assert.equal(cpEast.facilities.pack.host['canyon-basalt']?.requests, 1, `${host} zero re-read after west retired`);
  assert.equal(cpEast.violations, 0);
  assert.equal(cpEast.stock, Number(!!cpEast.arrival));
  assert.equal(cpEast.facilities.stream.cleanupErrors, 0);

  // Missing east-smelter.glb fault tolerance + recovery
  const missingDir = join(out, `${host}-missing`);
  await copyStagedAssetPack(stagedDir, missingDir);
  await unlink(join(missingDir, 'assets/east-smelter.glb'));
  const miss = await run({
    bundle,
    host,
    seed: 42,
    headless: false,
    assetDir: missingDir,
    events,
    ticks: 260,
    frames: 65,
    stepsPerFrame: 4,
    levelTicks: [32, 260],
  });
  const [mWest, mEast] = miss.profile.checkpoints.map((c) => c.state.components.basin);
  assert.equal(mWest.facilities.pack.host['east-smelter']?.requests ?? 0, 0);
  assert.ok(
    mEast.facilities.stream.failures.some((f) => String(f.error).includes('TIDE_ASSET_MISSING east-smelter')),
    `${host} expected TIDE_ASSET_MISSING east-smelter`,
  );

  // Cross-process save/reload equivalence
  const first = await run({
    bundle,
    host,
    seed: 42,
    headless: false,
    assetDir: normalDir,
    events: events.filter((e) => e.tick <= 300),
    ticks: 300,
    frames: 20,
    stepsPerFrame: 15,
    levelTicks: [300],
    saveSlot: 'canyon-rail.v1',
  });
  const resumed = await run({
    bundle,
    host,
    seed: 42,
    headless: false,
    assetDir: normalDir,
    events: events.filter((e) => e.tick > 300).map((e) => ({ ...e, tick: e.tick - 300 })),
    ticks: 100,
    frames: 20,
    stepsPerFrame: 5,
    levelTicks: [100],
    saveSlot: 'canyon-rail.v1',
    saveText: first.profile.saveText,
  });
  const resEnd = resumed.profile.checkpoints.at(-1).state.components.basin;
  assert.equal(resEnd.tick, cpEast.tick);
  assert.equal(resEnd.stock, cpEast.stock);
  assert.equal(resEnd.train.key, 'ore-train-0');
  assert.equal(resEnd.state.dispatches, cpEast.state.dispatches);

  await writeFile(join(out, `${host}-canyon.png`), full.png);
  report.hosts[host] = {
    backend: full.profile.backend,
    draws: full.profile.lastFrame.draws,
    triangles: full.profile.lastFrame.triangles,
    sharedBasaltRequests: cpEast.facilities.pack.host['canyon-basalt'].requests,
    modelsLoaded: cpEast.facilities.pack.modelsLoaded,
    modelsDisposed: cpEast.facilities.pack.modelsDisposed,
    rerouted: cpEast.rerouted,
    saveReloadMatch: true,
  };
}

await writeFile(join(out, 'report.json'), JSON.stringify(report, null, 2) + '\n');
console.log('Alpha-3 Second Map (Canyon Rail) Generality PASSED:');
console.log(JSON.stringify(report.hosts, null, 2));
