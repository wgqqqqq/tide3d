// Exercise the same Rust path search as the interactive WebGPU host.
import { strict as assert } from 'node:assert';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { initSync, Simulation } from '../../target/tide3d-three/backend.js';
import { NavGrid } from './navigation.js';
import { GridNavigator } from './navigator.js';
import { Group } from '../../target/tide3d-three/index.js';

initSync({
  module: readFileSync(new URL('../../target/tide3d-three/backend_bg.wasm', import.meta.url)),
});
globalThis.__tideHost = { createSimulation: () => new Simulation() };

test('grid reroutes through a changed passage and keeps path snapshots detached', () => {
  const grid = new NavGrid(4, 3);
  const start = [0, 1],
    goal = [3, 1];
  const wall = [
    [1, 0],
    [1, 1],
    [1, 2],
  ];
  assert.deepEqual(grid.path(start, start), [start]);
  assert.equal(grid.setBlockedCells(wall), grid);
  assert.equal(grid.path(start, goal), null);
  assert.equal(grid.path(wall[1], goal), null);
  assert.equal(grid.path(start, wall[1]), null);
  grid.setBlocked(1, 1);
  assert.equal(grid.revision, 1);
  assert.equal(grid.isBlocked(1, 1), true);
  grid.setBlocked(1, 1, false);
  const direct = grid.path(start, goal);
  assert.deepEqual(direct, [
    [0, 1],
    [1, 1],
    [2, 1],
    [3, 1],
  ]);
  grid.setBlocked(1, 1).setBlocked(1, 2, false);
  const detour = grid.path(start, goal);
  assert.equal(grid.revision, 4);
  assert.equal(detour.length, 6);
  assert.ok(detour.some(([x, z]) => x === 1 && z === 2));
  assert.equal(direct.length, 4);
  detour[0][0] = 9;
  assert.deepEqual(grid.path(start, goal)[0], start);
  grid.dispose();
});

test('navigation rejects partial edits, invalid coordinates and use after dispose', () => {
  assert.throws(() => new NavGrid(1e8, 1e8), RangeError);
  assert.throws(() => new NavGrid(0, 2), RangeError);
  const grid = new NavGrid(3, 2);
  const other = new NavGrid(3, 2);
  assert.throws(
    () =>
      grid.setBlockedCells([
        [1, 1],
        [3, 0],
      ]),
    RangeError,
  );
  assert.equal(grid.isBlocked(1, 1), false);
  assert.throws(() => grid.setBlocked(0, 1, 1), TypeError);
  assert.throws(() => grid.path([-1, 1], [0, 0]), RangeError);
  assert.throws(() => grid.path([0, 1], [0.3, 1]), RangeError);
  assert.equal(grid.revision, 0);
  grid.setBlocked(1, 1);
  assert.equal(other.isBlocked(1, 1), false);
  grid.dispose();
  grid.dispose();
  assert.throws(() => grid.path([0, 0], [1, 1]), /disposed/);
  assert.throws(() => grid.setBlockedCells([]), /disposed/);
  assert.throws(() => grid.isBlocked(1, 1), /disposed/);
  assert.deepEqual(other.path([2, 1], [2, 1]), [[2, 1]]);
  other.dispose();
});

test('navigator waits for a gate and follows a local grid at a fixed speed', () => {
  const grid = new NavGrid(4, 1).setBlocked(1, 0);
  const actor = new Group();
  actor.position.set(-2, 7, 3);
  const route = new GridNavigator(actor, grid, { origin: [-2, 3], cellSize: 2, speed: 4 });
  assert.equal(route.status, 'idle');
  route.moveTo(4, 3);
  assert.equal(route.update(1), 'blocked');
  assert.deepEqual(actor.position.toArray(), [-2, 7, 3]);
  grid.setBlocked(1, 0, false);
  assert.equal(route.update(0.75), 'moving');
  assert.deepEqual(actor.position.toArray(), [1, 7, 3]);
  assert.equal(route.update(2), 'arrived');
  assert.deepEqual(actor.position.toArray(), [4, 7, 3]);
  route.moveTo(-2, 3).stop();
  assert.equal(route.update(1), 'idle');
  assert.equal(actor.position.x, 4);
  assert.throws(() => route.update(NaN), RangeError);
  assert.throws(() => route.moveTo(-20, 3), RangeError);
  assert.throws(() => route.moveTo(null, 3), RangeError);
  assert.throws(() => new GridNavigator(actor, grid, { speed: 0 }), TypeError);
  grid.dispose();
});

test('closing a passage mid-step sends a walker back to the last centre before detouring', () => {
  const grid = new NavGrid(3, 2);
  const actor = new Group();
  const route = new GridNavigator(actor, grid).moveTo(2, 0);
  route.update(0.25);
  assert.equal(actor.position.x, 0.25);
  grid.setBlocked(1, 0);
  assert.equal(route.update(0.5), 'moving');
  assert.deepEqual(actor.position.toArray(), [0, 0, 0.25]);
  assert.equal(route.update(3.75), 'arrived');
  assert.deepEqual(actor.position.toArray(), [2, 0, 0]);
  grid.dispose();
});
