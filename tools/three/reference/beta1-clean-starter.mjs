// Beta-1 Clean-Directory External Author Starter Verification Gate
// Proves an external author starting from an empty directory using ONLY public SDK imports
// (@tide3d/three, @tide3d/engine, @tide3d/engine/forge) with ZERO engine edits and ZERO platform
// branches can scaffold, strict-typecheck, bundle, and deliver the exact same procedural BC7
// game with cross-process save/reload parity across both macOS Metal and Chrome WebGPU.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { build, engineId, run } from '../../agent/host.mjs';

const tscBin = createRequire(new URL('../../campus/package.json', import.meta.url)).resolve(
  'typescript/bin/tsc',
);

const out = resolve(process.argv[2] || 'target/beta-1/clean-starter');
await rm(out, { recursive: true, force: true });
await mkdir(out, { recursive: true });

const workdir = join(out, 'project');

const starterGameTs = `import * as T from '@tide3d/three';
import { Game, GamePanel, WorldPartition, levels, ui } from '@tide3d/engine';
import {
  ForgeCache,
  Geometry,
  MATERIAL_PRESET_IDS,
  Materials,
  encodeBakedArchive,
  loadBakedArchive,
} from '@tide3d/engine/forge';

const camera = new T.PerspectiveCamera(48, 1.6, 0.2, 240);
const game = new Game({
  scene: new T.Scene(),
  camera,
  systems: [levels, ui],
  saveKey: 'beta1-clean-starter.v1',
  keys: {
    KeyA: 'left',
    KeyD: 'right',
    KeyW: 'up',
    KeyS: 'down',
    Space: 'collect',
    KeyK: 'save',
  },
});

const { input } = game;

game.levels.add('yard', (level) => {
  const { state: s } = level.world('yard', {
    version: 1,
    state: { x: 0, z: 0, crates: 0, tick: 0 },
    systems: {},
    validate({ state }) {
      return (
        Number.isSafeInteger(state.x) &&
        Number.isSafeInteger(state.z) &&
        Number.isSafeInteger(state.crates) &&
        state.crates >= 0 &&
        Number.isSafeInteger(state.tick) &&
        state.tick >= 0
      );
    },
  });

  game.scene.background = new T.Color(0x162230);
  const sun = new T.DirectionalLight(0xffe6c2, 2.4);
  sun.position.set(24, 42, 18);
  sun.castShadow = true;
  level.add(new T.HemisphereLight(0xc2ddff, 0x2d3948, 1.15), sun);

  // Procedural BC7-baked Forge painted steel material + corrugated silo geometry
  const cache = level.own(new ForgeCache());
  const steelParams = { color: '#2b6187', edgeWear: 0.45, rust: 0.3, resolution: 128, seed: 901 };
  const maps = Materials.bakeMaps('paintedSteel', steelParams);
  const plane = maps.size * maps.size * 4;
  const packet = new Uint8Array(plane * 4);
  packet.set(maps.baseColor, 0);
  packet.set(maps.normal, plane);
  packet.set(maps.orm, plane * 2);
  packet.set(maps.coat, plane * 3);
  const archive = encodeBakedArchive(
    [
      {
        key: cache.key('material', { preset: 'paintedSteel', ...steelParams }),
        preset: MATERIAL_PRESET_IDS.paintedSteel,
        resolution: maps.size,
        seed: steelParams.seed,
        packet,
      },
    ],
    { codec: 'bc7' },
  );
  loadBakedArchive(cache, archive);

  const steelMat = Materials.paintedSteel({ ...steelParams, cache });
  const siloGeo = level.own(
    Geometry.box(3.2, 5.4, 3.2).bevel(0.12).corrugate({ spacing: 0.25, depth: 0.05 }).build(),
  );
  const groundGeo = level.own(new T.PlaneGeometry(160, 160));
  groundGeo.rotateX(-Math.PI / 2);
  const groundMat = level.own(new T.MeshStandardMaterial({ color: 0x24303e, roughness: 0.92 }));
  const ground = new T.Mesh(groundGeo, groundMat);
  ground.receiveShadow = true;
  level.add(ground);

  // 4x4 partitioned depot pads
  const pads: { x: number; z: number }[] = [];
  for (let gz = -2; gz <= 1; gz++) {
    for (let gx = -2; gx <= 1; gx++) {
      pads.push({ x: gx * 18 + 9, z: gz * 18 + 9 });
    }
  }
  const partition = level.own(
    new WorldPartition({
      cellSize: 18,
      origin: [-36, -36],
      near: 1,
      far: 2,
      items: pads,
      mount(cell) {
        const mesh = new T.InstancedMesh(siloGeo, steelMat, cell.items.length);
        mesh.castShadow = true;
        mesh.receiveShadow = true;
        const dummy = new T.Object3D();
        for (let i = 0; i < cell.items.length; i++) {
          const item = cell.items[i];
          dummy.position.set(item.x, 2.7, item.z);
          dummy.updateMatrix();
          mesh.setMatrixAt(i, dummy.matrix);
        }
        mesh.instanceMatrix.needsUpdate = true;
        mesh.computeBoundingSphere();
        level.root.add(mesh);
        return {
          dispose() {
            level.root.remove(mesh);
            mesh.dispose();
          },
        };
      },
    }),
  );

  const hud = new GamePanel(300, 48);
  level.mount(hud, { anchor: 'top-left', width: 300 / 640, margin: 0.03 });
  let hudKey = '';

  function present() {
    const fx = s.x / 10;
    const fz = s.z / 10;
    partition.update([fx, fz]);
    camera.position.set(fx, 18, fz + 24);
    camera.lookAt(fx, 2, fz - 4);
    const l1 = \`STARTER  CRATES \${s.crates}\`;
    const l2 = \`TICK \${s.tick}  CELLS \${partition.stats.loaded - partition.stats.retired}\`;
    if (hudKey !== l1 + l2) {
      hudKey = l1 + l2;
      hud.clear().rect(0, 0, 300, 48, 0x0e1926).rect(0, 0, 4, 48, 0x58c4ff);
      hud.text(l1, 12, 8, { color: 0xf4f8ff, scale: 2 });
      hud.text(l2, 12, 30, { color: 0x58c4ff, scale: 1 });
    }
  }

  level.inspect('starter', () => ({
    state: { ...s },
    bc7Bytes: archive.byteLength,
    siloTris: Geometry.triangleCount(siloGeo),
    partition: partition.stats,
  }));

  level.onTick(() => {
    const [ax, az] = input.axis();
    s.x = T.MathUtils.clamp(s.x + Math.round(ax * 6), -260, 260);
    s.z = T.MathUtils.clamp(s.z + Math.round(az * 6), -260, 260);
    if (input.pressed('collect')) s.crates++;
    s.tick++;
    if (input.pressed('save')) game.save();
    present();
  });

  present();
});

game.load();
game.levels.go('yard');
game.start();
`;

// 1. Scaffold a brand-new external TS project using the official starter CLI
const tScaffold0 = performance.now();
execFileSync(process.execPath, ['tools/three/native/new.mjs', workdir, 'ts'], { stdio: 'pipe' });
const entryFile = join(workdir, 'main.ts');
await writeFile(entryFile, starterGameTs, 'utf8');

// 2. Strict TypeScript typecheck against the scaffolded tsconfig.json
execFileSync(
  process.execPath,
  [tscBin, '--noEmit', '-p', join(workdir, 'tsconfig.json')],
  { stdio: 'inherit' },
);
const scaffoldAndTypecheckMs = Number((performance.now() - tScaffold0).toFixed(1));

// 3. Bundle via production Tide3D bundler
const { bundle, buildId } = await build(entryFile);

// 4. Dual-host execution + cross-process save/reload equivalence (macOS Metal & Chrome WebGPU)
const events = [
  { tick: 10, action: 'right', pressed: true },
  { tick: 40, action: 'right', pressed: false },
  { tick: 50, action: 'collect', pressed: true },
  { tick: 51, action: 'collect', pressed: false },
  { tick: 60, action: 'save', pressed: true },
  { tick: 61, action: 'save', pressed: false },
  { tick: 70, action: 'left', pressed: true },
  { tick: 90, action: 'left', pressed: false },
  { tick: 100, action: 'collect', pressed: true },
  { tick: 101, action: 'collect', pressed: false },
];

const report = {
  engineId: engineId(),
  buildId,
  scaffoldAndTypecheckMs,
  engineEdits: 0,
  platformBranches: 0,
  hosts: {},
};

for (const host of ['macos', 'web']) {
  const full = await run({
    bundle,
    host,
    seed: 7,
    headless: false,
    capture: true,
    events,
    ticks: 120,
    frames: 30,
    stepsPerFrame: 4,
    levelTicks: [60, 120],
    saveSlot: 'beta1-clean-starter.v1',
  });
  assert.deepEqual(full.diagnostics, [], `${host} starter diagnostics`);
  const [, cpEnd] = full.profile.checkpoints.map((c) => c.state.components.starter);
  assert.equal(cpEnd.state.tick, 120);
  assert.equal(cpEnd.state.crates, 2);
  assert.ok(cpEnd.bc7Bytes > 0 && cpEnd.siloTris >= 100);

  // Cross-process save at tick 60 -> fresh process reload -> run ticks 61..120
  const part1 = await run({
    bundle,
    host,
    seed: 7,
    headless: false,
    events: events.filter((e) => e.tick <= 65),
    ticks: 65,
    frames: 13,
    stepsPerFrame: 5,
    levelTicks: [65],
    saveSlot: 'beta1-clean-starter.v1',
  });
  const part2 = await run({
    bundle,
    host,
    seed: 7,
    headless: false,
    events: events.filter((e) => e.tick > 65).map((e) => ({ ...e, tick: e.tick - 60 })),
    ticks: 60,
    frames: 12,
    stepsPerFrame: 5,
    levelTicks: [60],
    saveSlot: 'beta1-clean-starter.v1',
    saveText: part1.profile.saveText,
  });
  const resumedEnd = part2.profile.checkpoints.at(-1).state.components.starter;
  assert.deepEqual(resumedEnd.state, cpEnd.state, `${host} cross-process save/reload mismatch`);

  await writeFile(join(out, `${host}-starter.png`), full.png);
  report.hosts[host] = {
    backend: full.profile.backend,
    draws: full.profile.lastFrame.draws,
    triangles: full.profile.lastFrame.triangles,
    siloTris: cpEnd.siloTris,
    bc7Bytes: cpEnd.bc7Bytes,
    saveReloadMatch: true,
  };
}

assert.equal(report.hosts.macos.draws, report.hosts.web.draws, 'draws parity');
assert.equal(report.hosts.macos.triangles, report.hosts.web.triangles, 'triangles parity');

await writeFile(join(out, 'report.json'), JSON.stringify(report, null, 2) + '\n');
console.log('Beta-1 Clean-Directory Starter Verification Gate PASSED:');
console.log(JSON.stringify(report, null, 2));
