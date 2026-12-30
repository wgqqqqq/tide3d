import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';
import { initSync, Simulation } from '../../target/tide3d-three/backend.js';
import { WorldPartition } from './partition.js';

initSync({
  module: await readFile(new URL('../../target/tide3d-three/backend_bg.wasm', import.meta.url)),
});
globalThis.__tideHost = { createSimulation: () => new Simulation() };

const items = [0, 12, -8, 14, 39].map((x, id) => ({ x, z: 0, id }));

test('automatic buckets emit changed cells only, preserve input order and cross the origin', () => {
  const trace = [];
  const grid = new WorldPartition({
    items,
    origin: [-5, -5],
    cellSize: 10,
    mount({ key, detail, items }) {
      const tag = key + '/' + detail + '/' + items.map((i) => i.id).join(',');
      trace.push('+' + tag);
      return {
        dispose() {
          trace.push('-' + tag);
        },
      };
    },
  });
  assert.equal(grid.cellAt([-5, -5]), '0,0');
  assert.equal(grid.cellAt({ x: -5.1, z: -5.1 }), '-1,-1');
  grid.update([-5, 0]);
  assert.deepEqual(trace, ['+-1,0/far/2', '+0,0/near/0', '+1,0/far/1,3']);
  trace.length = 0;
  for (let i = 0; i < 100; i++) grid.update({ x: -5 + i / 10, z: 0 });
  assert.deepEqual(trace, []);
  assert.equal(grid.stats.updates, 1);
  grid.update([5, 0]);
  assert.deepEqual(trace, [
    '+0,0/far/0',
    '+1,0/near/1,3',
    '-0,0/near/0',
    '-1,0/far/1,3',
    '--1,0/far/2',
  ]);
  trace.length = 0;
  grid.update([5, 0], { near: -1, far: 4 });
  assert.deepEqual(trace, ['+-1,0/far/2', '+1,0/far/1,3', '+4,0/far/4', '-1,0/near/1,3']);
  assert.deepEqual(grid.stats.near, []);
  assert.deepEqual(grid.stats.far, ['-1,0', '0,0', '1,0', '4,0']);
  grid.update([5, 0]);
  assert.deepEqual(grid.stats.near, ['1,0']);
  grid.update([500, 0]);
  assert.equal(grid.stats.loaded, grid.stats.retired);
  grid.dispose();
  grid.dispose();
  assert.throws(() => grid.update([0, 0]), /disposed/);
});

test('failed replacements unwind new handles, keep old ones and allow exact retry', () => {
  const live = new Set();
  let fail = false;
  const grid = new WorldPartition({
    items,
    cellSize: 10,
    mount({ key, detail }) {
      if (fail && key === '1,0') throw Error('bad proxy');
      const tag = key + '/' + detail;
      live.add(tag);
      return {
        dispose() {
          assert(live.delete(tag));
        },
      };
    },
  });
  grid.update([0, 0]);
  const previous = new Set(live);
  const stats = grid.stats;
  fail = true;
  assert.throws(() => grid.update([10, 0]), /bad proxy/);
  assert.deepEqual(grid.stats, stats);
  assert.deepEqual(live, previous);
  fail = false;
  grid.update([10, 0]);
  assert.deepEqual(live, new Set(['0,0/far', '1,0/near']));
  grid.dispose();
  assert.equal(live.size, 0);
});

test('a sparse grid at radius zero holds one cell even after 20 round trips', () => {
  let live = 0;
  const grid = new WorldPartition({
    cellSize: 10,
    near: 0,
    far: 0,
    items,
    mount() {
      live++;
      return {
        dispose() {
          live--;
        },
      };
    },
  });
  grid.update([0, 0]);
  for (let i = 0; i < 20; i++) {
    for (const x of [10, 0]) {
      grid.update([x, 0]);
      assert.equal(live, 1);
    }
  }
  assert.deepEqual(grid.stats, { near: ['0,0'], far: [], updates: 41, loaded: 41, retired: 40 });
  assert.throws(() => grid.update([NaN, 0]), /finite/);
  assert.throws(() => grid.update([0, 0], { near: 5 }), /radii/);
  assert.throws(() => grid.update([21474836470, 0], { far: 1 }), /range/);
  assert.equal(live, 1);
  grid.dispose();
  assert.equal(live, 0);
});

test('reject overlapping owners, re-entry, asynchronous mounts and invalid manifests', () => {
  const options = { cellSize: 10, items, mount: () => ({ dispose() {} }) };
  for (const patch of [{ cellSize: 0 }, { near: -2 }, { far: 256 }, { items: [{ x: 0, z: NaN }] }])
    assert.throws(() => new WorldPartition({ ...options, ...patch }));
  const shared = { dispose() {} };
  for (const [mount, error] of [
    [() => shared, /owner/],
    [() => undefined, /disposable/],
    [async () => shared, /synchronous/],
    [(grid) => grid.dispose(), /busy/],
  ]) {
    const grid = new WorldPartition({ ...options, mount: () => mount(grid) });
    assert.throws(() => grid.update([0, 0]), error);
    assert.equal(grid.stats.loaded, 0);
    grid.dispose();
  }
});
