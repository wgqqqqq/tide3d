import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import test from 'node:test';
import * as T from '../../target/tide3d-three/index.js';
import { initSync, Simulation } from '../../target/tide3d-three/backend.js';

initSync({
  module: readFileSync(new URL('../../target/tide3d-three/backend_bg.wasm', import.meta.url)),
});
const hook = registerHooks({
  resolve(name, ctx, next) {
    return name === '@tide3d/three'
      ? {
          url: new URL('../../target/tide3d-three/index.js', import.meta.url).href,
          shortCircuit: true,
        }
      : next(name, ctx);
  },
});
const { Game, levels: levelsSystem, physics: physicsSystem, models: modelsSystem, NavGrid, GridNavigator } = await import('./index.js');
hook.deregister();
globalThis.__tideAgent = true;
globalThis.__tideHost = { createSimulation: () => new Simulation() };

function setup() {
  const g = new Game({ systems: [levelsSystem, physicsSystem, modelsSystem], scene: new T.Scene(), camera: new T.PerspectiveCamera() });
  let level;
  g.levels
    .add('lab', (l) => {
      level = l;
    })
    .go('lab');
  const grid = new NavGrid(3, 1);
  const opts = { size: [1, 1, 1], cells: [[1, 0]], grid };
  const hits = (x = 1) => g.physics.overlapSphere([x, 0, 0], 0.1).length;
  return { g, level, grid, opts, hits };
}
function proxy(x = 1) {
  const node = new T.Group();
  node.position.x = x;
  return node;
}

test('opening releases a route and a static shape without controlling the artwork', () => {
  const { g, level, grid, opts, hits } = setup();
  const object = proxy();
  level.add(object);
  const gate = level.barrier(object, opts);
  const runner = new GridNavigator(proxy(0), grid).moveTo(2, 0);
  g.start();
  assert.equal(hits(), 1);
  assert.equal(runner.status, 'blocked');
  gate.setEnabled(false);
  assert.equal(object.visible, true);
  assert.equal(grid.isBlocked(1, 0), false);
  assert.equal(runner.update(0.1), 'moving');
  g.step();
  assert.equal(hits(), 0);
  opts.cells[0][0] = 2;
  opts.size[0] = 5;
  gate.setEnabled(true);
  gate.setEnabled(true);
  g.step();
  assert.equal(hits(), 1);
  assert.equal(hits(2), 0);
  assert.equal(grid.isBlocked(1, 0), true);
  assert.equal(runner.update(0.1), 'blocked');
  for (let i = 0; i < 20; i++) {
    gate.setEnabled(false);
    gate.setEnabled(true);
    g.step();
    assert.equal(hits(), 1);
  }
  gate.dispose();
  gate.dispose();
  assert.equal(gate.enabled, false);
  assert.throws(() => gate.setEnabled(true), /disposed/);
  assert.equal(runner.update(3), 'arrived');
  g.step();
  assert.equal(hits(), 0);
  assert.equal(grid.isBlocked(1, 0), false);
  g.levels.clear();
  grid.dispose();
});

test('unloading an instance releases barriers bound to its root or children only', async () => {
  const { g, level, grid, opts, hits } = setup();
  const scene = await g.loadScene({ version: 1, nodes: [{ id: 'door', at: [1, 0, 0] }] });
  const other = level.barrier(proxy(2), { ...opts, cells: [[2, 0]] });
  g.start();
  for (let i = 0; i < 20; i++) {
    const section = scene.spawn(level);
    const anchor = section.get('door');
    const child = proxy(0);
    anchor.add(child);
    const door = level.barrier(i % 2 ? anchor : child, opts);
    g.step();
    assert.equal(hits(), 1);
    assert.equal(grid.isBlocked(1, 0), true);
    if (i === 1) door.dispose();
    section.dispose();
    assert.equal(door.enabled, false);
    assert.throws(() => door.setEnabled(true), /disposed/);
    g.step();
    assert.equal(hits(), 0);
    assert.equal(grid.isBlocked(1, 0), false);
    assert.equal(hits(2), 1);
    assert.equal(other.enabled, true);
  }
  scene.dispose();
  g.levels.clear();
  assert.equal(other.enabled, false);
  assert.equal(grid.isBlocked(2, 0), false);
  g.step();
  assert.equal(hits(2), 0);
  grid.dispose();
});

test('failed registrations and invalid enables cannot strand a block or an extra collider', () => {
  const { g, level, grid, opts, hits } = setup();
  const object = proxy();
  assert.throws(() => level.barrier(object, { ...opts, cells: undefined }), /together/);
  assert.throws(() => level.barrier(object, { ...opts, cells: [[6, 0]] }), /integer cell/);
  assert.throws(() => level.barrier(object, { ...opts, collisionLayer: -1 }), /collisionLayer/);
  assert.throws(() => level.barrier(object, { ...opts, enabled: null }), /boolean/);
  const carrier = level.barrier(object, { size: opts.size });
  const pending = level.barrier(object, { ...opts, enabled: false });
  assert.throws(() => pending.setEnabled(true), /already has a body/);
  assert.equal(pending.enabled, false);
  assert.equal(grid.revision, 0);
  g.start();
  assert.equal(hits(), 1);
  carrier.dispose();
  grid.dispose();
  assert.throws(() => pending.setEnabled(true), /disposed/);
  assert.equal(pending.enabled, false);
  g.step();
  assert.equal(hits(), 0);
  g.levels.clear();
});
