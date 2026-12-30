// Run after node tools/three/build.mjs. CPU-only, no window, rendering or game data.
// The manifest contains static descriptors. Counts are visits and releases,
// not device allocations, active simulation capacity or GPU performance.
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { WorldPartition } from '../../../packages/engine/partition.js';
import { engineId, run } from '../../agent/host.mjs';
import { hash } from '../../agent/archive.mjs';
import { bundleGame } from '../native/game-bundle.mjs';

// This same function runs with the public TS/JS entry in an isolated QuickJS process.
function experiment() {
  const items = Array.from({ length: 10000 }, (_, i) => ({
    x: ((i % 100) - 50) * 10,
    z: (Math.floor(i / 100) - 50) * 10,
    id: i,
  }));
  const live = new Set();
  let visits = 0,
    releases = 0,
    updates = 0;
  const grid = new WorldPartition({
    items,
    cellSize: 10,
    near: 1,
    far: 2,
    mount(cell) {
      if (cell.items.length !== 1 || cell.items[0].id !== (cell.z + 50) * 100 + cell.x + 50)
        throw Error('Partition bucket mismatch at ' + cell.key);
      const key = cell.key + '/' + cell.detail;
      if (live.has(key)) throw Error('Duplicate mount ' + key);
      live.add(key);
      visits++;
      return {
        dispose() {
          if (!live.delete(key)) throw Error('Stale release ' + key);
          releases++;
        },
      };
    },
  });

  function interval(x) {
    for (let step = 0; step < 60; step++) {
      grid.update([x + step / 60, 0]);
      updates++;
    }
    const state = grid.stats;
    if (
      live.size !== 25 ||
      state.near.length !== 9 ||
      state.far.length !== 16 ||
      state.loaded !== visits ||
      state.retired !== releases ||
      state.updates !== updates / 60
    )
      throw Error('Unexpected residency after update ' + updates);
    for (let i = -2; i <= 2; i++) {
      for (let j = -2; j <= 2; j++) {
        const tier = Math.max(Math.abs(i), Math.abs(j)) <= 1 ? 'near' : 'far';
        const key = x / 10 + i + ',' + j + '/' + tier;
        if (!live.has(key)) throw Error('Missing representation ' + key);
      }
    }
  }

  try {
    interval(0);
    for (let trip = 0; trip < 20; trip++) {
      for (const x of [10, 20, 10, 0]) interval(x);
    }
  } finally {
    grid.dispose();
  }
  return {
    items: items.length,
    updates,
    plans: grid.stats.updates,
    visits,
    releases,
    final: live.size,
  };
}

async function nativeBundle() {
  const dir = await mkdtemp(join(tmpdir(), 'tide-partition-scale-'));
  try {
    const entry = join(dir, 'experiment.js');
    await writeFile(
      entry,
      `import { WorldPartition } from '@tide3d/engine';
       ${experiment.toString()}
       globalThis.__tideReplayProbe = { profile: {}, value: experiment() };`,
    );
    return await bundleGame(entry);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

const out = process.argv[2] || 'target/r52';
const id = engineId();
// The optional second argument selects a prebuilt pair of JS and Wasm artifacts.
const sdk = resolve(process.argv[3] || 'target/tide3d-three');
const { initSync, Simulation } = await import(pathToFileURL(join(sdk, 'backend.js')).href);
const bytes = await readFile(join(sdk, 'backend_bg.wasm'));
initSync({ module: bytes });
globalThis.__tideHost = { createSimulation: () => new Simulation() };
const wasm = experiment();
const { bundle, buildId } = await nativeBundle();
const { value: macos } = await run({
  host: 'macos',
  bundle,
  headless: true,
  frames: 0,
  capture: false,
});
assert.equal(id, engineId());
assert.deepEqual(macos, wasm);
// 25 initial cells. Each one-cell shift loads 5 new cells and replaces
// 3 entering and 3 leaving the near window. Nothing else is rebuilt.
assert.deepEqual(wasm, {
  items: 10000,
  updates: 4860,
  plans: 81,
  visits: 905,
  releases: 905,
  final: 0,
});
const result = {
  mode: 'Static manifest, Node/Wasm and headless QuickJS',
  buildId,
  engineId: id,
  wasmSha256: hash(bytes),
  roundTrips: 20,
  nearCells: 9,
  farCells: 16,
  wasm,
  macos,
};
await mkdir(out, { recursive: true });
await writeFile(join(out, 'partition-scale.json'), JSON.stringify(result, null, 2) + '\n');
console.log(JSON.stringify(result));
