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

test('obstacles remember terrain, overlap independently and revise only on effective changes', () => {
  const grid = new NavGrid(5, 1);
  grid.setBlocked(1, 0);
  const first = grid.obstacle([
    [1, 0],
    [2, 0],
    [2, 0],
  ]);
  assert.equal(first.enabled, true);
  assert.equal(grid.revision, 2);
  const second = grid.obstacle([
    [2, 0],
    [3, 0],
  ]);
  assert.equal(grid.revision, 3);
  first.setEnabled(true);
  first.setEnabled(false);
  assert.equal(grid.revision, 3);
  assert.equal(grid.isBlocked(1, 0), true); // hand-painted wall
  assert.equal(grid.isBlocked(2, 0), true); // second owner still active
  first.setEnabled(true);
  grid.setBlockedCells(
    [
      [1, 0],
      [2, 0],
    ],
    false,
  );
  grid.setBlocked(3, 0);
  assert.equal(grid.revision, 3);
  assert.equal(grid.isBlocked(1, 0), true);
  second.dispose();
  second.dispose();
  assert.equal(grid.revision, 3);
  first.dispose();
  assert.equal(grid.revision, 4);
  assert.deepEqual(
    [1, 2, 3].map((x) => grid.isBlocked(x, 0)),
    [false, false, true],
  );
  assert.equal(first.enabled, false);
  assert.throws(() => first.setEnabled(true), /disposed/);
  grid.dispose();
});

test('new terrain mixed with covered cells commits once and survives streamed obstacle cycles', () => {
  const grid = new NavGrid(4, 2);
  const cells = [
    [1, 0],
    [1, 1],
  ];
  const gate = grid.obstacle(cells, false);
  assert.equal(gate.enabled, false);
  cells[0][0] = 2;
  cells.pop();
  for (let i = 0; i < 20; i++) {
    gate.setEnabled(true);
    assert.equal(grid.isBlocked(1, 0), true);
    assert.equal(grid.isBlocked(1, 1), true);
    assert.equal(grid.path([0, 1], [3, 1]), null);
    gate.setEnabled(false);
    assert.equal(grid.path([0, 1], [3, 1]).length, 4);
  }
  assert.equal(grid.revision, 40);
  gate.setEnabled(true);
  grid.setBlockedCells([
    [1, 1],
    [2, 1],
    [3, 0],
  ]);
  assert.equal(grid.revision, 42);
  gate.dispose();
  assert.equal(grid.revision, 43);
  assert.equal(grid.isBlocked(1, 0), false);
  for (const [x, z] of [
    [1, 1],
    [2, 1],
    [3, 0],
  ])
    assert.equal(grid.isBlocked(x, z), true);
  grid.dispose();
});

test('invalid obstacle edits leave terrain and other owners intact, grid may retire first', () => {
  const grid = new NavGrid(2, 2);
  const gate = grid.obstacle([[0, 1]]);
  assert.throws(
    () =>
      grid.obstacle([
        [0, 0],
        [2, 0],
      ]),
    RangeError,
  );
  assert.throws(() => grid.obstacle([[-1, 1]], false), RangeError);
  assert.throws(() => grid.obstacle(null), TypeError);
  assert.throws(() => grid.obstacle([], false), RangeError);
  assert.throws(() => grid.obstacle([[0, 0]], 'off'), TypeError);
  assert.throws(() => gate.setEnabled(0), TypeError);
  assert.throws(
    () =>
      grid.setBlockedCells([
        [0, 1],
        [0, 2],
      ]),
    RangeError,
  );
  assert.throws(() => grid.setBlocked(0, 1, 1), TypeError);
  assert.equal(grid.isBlocked(0, 0), false);
  assert.equal(grid.isBlocked(0, 1), true);
  assert.equal(grid.revision, 1);
  gate.setEnabled(false);
  assert.equal(grid.isBlocked(0, 1), false);
  gate.setEnabled(true);
  grid.dispose();
  assert.equal(gate.enabled, false);
  assert.throws(() => gate.setEnabled(false), /disposed/);
  assert.throws(() => grid.obstacle([], false), /disposed/);
  gate.dispose();
  gate.dispose();
});

test('a live navigator detours around a new obstacle and resumes after the last owner leaves', () => {
  const grid = new NavGrid(3, 2);
  const actor = new Group();
  const courier = new GridNavigator(actor, grid).moveTo(2, 0);
  courier.update(0.25);
  const gate = grid.obstacle([[1, 0]]);
  const fence = grid.obstacle([[1, 0]]);
  gate.dispose();
  assert.equal(courier.update(0.5), 'moving');
  assert.deepEqual(actor.position.toArray(), [0, 0, 0.25]);
  const side = grid.obstacle([[1, 1]]);
  assert.equal(courier.update(1), 'blocked');
  fence.dispose();
  assert.equal(courier.update(2.25), 'arrived');
  assert.deepEqual(actor.position.toArray(), [2, 0, 0]);
  side.dispose();
  grid.dispose();
});

test('approaching a blocked target finds the shortest reachable neighbour without opening the goal', () => {
  const grid = new NavGrid(4, 3);
  const goal = [2, 1];
  const target = grid.obstacle([goal, [1, 1]]);
  assert.equal(grid.path([0, 1], goal), null);
  // Equal paths to north and south. Prefer the +Z approach.
  const path = grid.pathToAdjacent([0, 1], goal);
  assert.equal(path.length, 4);
  assert.deepEqual(path.at(-1), [2, 2]);
  assert.deepEqual(grid.pathToAdjacent([3, 1], goal), [[3, 1]]);
  assert.equal(grid.revision, 1);
  assert.equal(grid.isBlocked(2, 1), true);
  grid.setBlockedCells([
    [2, 2],
    [2, 0],
  ]);
  assert.equal(grid.pathToAdjacent([0, 1], goal), null);
  assert.throws(() => grid.pathToAdjacent([0, 1], [4, 0]), RangeError);
  assert.throws(() => grid.pathToAdjacent([-1, 0], [0, 0]), RangeError);
  target.dispose();
  assert.deepEqual(grid.pathToAdjacent([1, 0], [0, 0]), [[1, 0]]);
  grid.dispose();
});
