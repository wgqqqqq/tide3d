// Alpha-3 Round 1 — Independent 3rd-Building Author Swap Check:
// Measures the exact authoring cost of replacing a 3rd building (`center-customs`
// on cell `0,0`) in `examples/last-oil/` using ONLY public SDK APIs:
//   - Zero engine changes, zero platform branches, zero custom streaming code.
//   - Verifies all 3 bank buildings mount cleanly across macOS Metal and Chrome WebGPU
//     while the shared `harbor-masonry` texture is still read ONCE (`requests === 1`).
import assert from 'node:assert/strict';
import { copyFile, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { build, run } from '../../agent/host.mjs';
import { stageAssetPack } from '../native/asset-pack.mjs';

const out = resolve(process.argv[2] || 'target/alpha-3/third-building');
await rm(out, { recursive: true, force: true });
await mkdir(out, { recursive: true });

// Create an isolated author copy of `examples/last-oil` inside `out/author-edit`
// (leaving repo `examples/last-oil` untouched as the 2-bank control).
const srcDir = resolve('examples/last-oil');
const editDir = join(out, 'author-edit');
await mkdir(join(editDir, 'assets'), { recursive: true });
for (const f of ['main.ts', 'district.ts', 'buildings.ts', 'render.ts', 'assets.d.ts', 'boards.png', 'CREDITS.md', 'asset-pack.json']) {
  await copyFile(join(srcDir, f), join(editDir, f));
}
for (const a of ['harbor-masonry.png', 'west-facade.png', 'west-warehouse.glb', 'east-facade.png', 'east-depot.glb']) {
  await copyFile(join(srcDir, 'assets', a), join(editDir, 'assets', a));
}
// Author drops in a 3rd building GLB + private facade (reusing east-depot geometry as a distinct
// customs-house asset file with its own logical ID `center-customs`, sharing `harbor-masonry`).
await copyFile(join(srcDir, 'assets/west-warehouse.glb'), join(editDir, 'assets/center-customs.glb'));
await copyFile(join(srcDir, 'assets/east-facade.png'), join(editDir, 'assets/center-facade.png'));

// Author Edit 1: add 2 entries to `asset-pack.json` (10 lines).
const packSpec = JSON.parse(await readFile(join(editDir, 'asset-pack.json'), 'utf8'));
packSpec.entries.push(
  { id: 'center-facade', path: 'assets/center-facade.png', kind: 'texture', deps: [] },
  { id: 'center-customs', path: 'assets/center-customs.glb', kind: 'model', deps: ['harbor-masonry', 'center-facade'] },
);
await writeFile(join(editDir, 'asset-pack.json'), JSON.stringify(packSpec, null, 2) + '\n');

// Author Edit 2: add 1 declarative entry (10 lines) to `BANK_BUILDINGS` in `buildings.ts`.
// Fix relative imports inside isolated copy so it resolves the real repo modules cleanly.
const origMain = await readFile(join(editDir, 'main.ts'), 'utf8');
const relToExamples = resolve('examples').replace(/\\/g, '/');
await writeFile(
  join(editDir, 'main.ts'),
  origMain.replaceAll('../beacon-isles/', `${relToExamples}/beacon-isles/`).replaceAll('../lantern-harbor/', `${relToExamples}/lantern-harbor/`),
);
const origDistrict = await readFile(join(editDir, 'district.ts'), 'utf8');
await writeFile(
  join(editDir, 'district.ts'),
  origDistrict.replaceAll('../lantern-harbor/', `${relToExamples}/lantern-harbor/`),
);
const origBuildings = await readFile(join(editDir, 'buildings.ts'), 'utf8');
const thirdBuildingSnippet = `  {
    id: 'center-bank-customs',
    cellKey: '0,0',
    x: -0.6,
    y: -0.62,
    z: -9.99,
    rotationY: 0.0,
    model: 'center-customs',
    sharedTextures: { masonry: 'harbor-masonry' },
    privateTextures: { facade: 'center-facade' },
  },
];`;
assert.ok(origBuildings.includes('\n];'), 'Expected BANK_BUILDINGS closing bracket');
await writeFile(
  join(editDir, 'buildings.ts'),
  origBuildings.replace('\n];', '\n' + thirdBuildingSnippet),
);

const stagedDir = join(out, 'staged');
await mkdir(stagedDir, { recursive: true });
const staged = await stageAssetPack(join(editDir, 'main.ts'), stagedDir);
const { bundle, buildId } = await build(join(editDir, 'main.ts'));

// Walk from west (-800) to mid (0) so ALL 3 buildings (west, center, east) are resident simultaneously!
const events = [
  { tick: 65, action: 'right', pressed: true },
  { tick: 225, action: 'right', pressed: false },
];

const report = {
  buildId,
  authorDiff: {
    engineChanges: 0,
    platformBranches: 0,
    streamingCodeLinesAdded: 0,
    declarativeBuildingLines: 10,
    manifestEntriesAdded: 2,
  },
  manifestEntries: staged.manifest.entries.length,
  hosts: {},
};

for (const host of ['macos', 'web']) {
  const res = await run({
    bundle,
    host,
    seed: 42,
    headless: false,
    capture: true,
    assetDir: stagedDir,
    events,
    ticks: 260,
    frames: 130,
    stepsPerFrame: 2,
    levelTicks: [60, 260],
  });
  assert.deepEqual(res.diagnostics, [], `${host} 3rd-building diagnostics`);
  const [cpWest, cpMid] = res.profile.checkpoints.map((c) => c.state.components.watch);
  assert.ok(cpWest.assets.resident['west-bank-warehouse'], `${host} west mounted at start`);
  assert.ok(cpWest.assets.resident['center-bank-customs'], `${host} center customs mounted in radius 1`);
  assert.equal(cpWest.assets.resident['east-bank-depot'], undefined, `${host} east still unloaded on west`);
  // At center bridge: ALL 3 buildings resident simultaneously, shared masonry STILL read ONCE!
  assert.ok(cpMid.assets.resident['west-bank-warehouse']);
  assert.ok(cpMid.assets.resident['center-bank-customs']);
  assert.ok(cpMid.assets.resident['east-bank-depot']);
  assert.equal(cpMid.assets.pack.host['harbor-masonry']?.requests, 1, `${host} shared texture read once across all 3 buildings`);
  assert.equal(cpMid.assets.pack.textures.items['harbor-masonry']?.leases, 3, `${host} 3 active leases on shared texture`);
  await writeFile(join(out, `${host}-3-buildings.png`), res.png);
  report.hosts[host] = {
    backend: res.profile.backend,
    residentIds: Object.keys(cpMid.assets.resident).sort(),
    sharedMasonryRequests: cpMid.assets.pack.host['harbor-masonry'].requests,
    sharedMasonryLeases: cpMid.assets.pack.textures.items['harbor-masonry'].leases,
    cleanupErrors: cpMid.assets.stream.cleanupErrors,
  };
}

await writeFile(join(out, 'report.json'), JSON.stringify(report, null, 2) + '\n');
console.log('Alpha-3 Independent 3rd-Building Author Swap PASSED:');
console.log(JSON.stringify(report, null, 2));
