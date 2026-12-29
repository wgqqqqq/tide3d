// Exercise the published physics API against the actual Rust/Wasm simulation.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import test from 'node:test';
import * as THREE from '../../target/tide3d-three/index.js';
import { initSync, Simulation } from '../../target/tide3d-three/backend.js';

initSync({
  module: readFileSync(new URL('../../target/tide3d-three/backend_bg.wasm', import.meta.url)),
});
const loader = registerHooks({
  resolve(name, context, next) {
    if (name !== '@tide3d/three') return next(name, context);
    return {
      url: new URL('../../target/tide3d-three/index.js', import.meta.url).href,
      shortCircuit: true,
    };
  },
});
const { Game } = await import('./index.js');
loader.deregister();
globalThis.__tideAgent = true;
globalThis.__tideHost = { createSimulation: () => new Simulation() };

function setup() {
  const game = new Game({ scene: new THREE.Scene(), camera: new THREE.PerspectiveCamera() });
  const box = (x, y, z) => {
    const object = new THREE.Mesh(new THREE.BoxGeometry());
    object.position.set(x, y, z);
    game.scene.add(object);
    return object;
  };
  return { game, box };
}

test('rays return live body identity and query the last committed pose without advancing time', () => {
  const { game, box } = setup();
  const hero = game.physics.attach(box(0, 3, 0), { type: 'dynamic' });
  const zone = game.physics.attach(box(0, 2, 0), { type: 'trigger' });
  const floor = game.physics.attach(box(0, -0.5, 0), { type: 'static' });
  const start = new THREE.Vector3(0, 5, 0);
  const cast = (options) => game.physics.raycast(start, [0, -2, 0], options);
  assert.equal(cast(), null);
  game.start();
  assert.equal(cast().body, hero);
  assert.equal(cast({ exclude: hero, includeSensors: true }).body, zone);
  assert.equal(cast({ exclude: hero, maxDistance: 4.99 }), null);
  const hit = cast({ exclude: hero, maxDistance: 5 });
  assert.equal(hit.body, floor);
  assert.equal(hit.distance, 5);
  assert.deepEqual(hit.point.toArray(), [0, 0, 0]);
  assert.deepEqual(hit.normal.toArray(), [0, 1, 0]);
  assert.equal(game.tick, 0);
  hero.teleport(4, 3, 0);
  assert.equal(cast().body, hero);
  game.step();
  assert.equal(cast().body, floor);
  floor.destroy();
  const next = game.physics.attach(floor.object, { type: 'static' });
  assert.equal(cast(), null);
  assert.throws(() => cast({ exclude: floor }), /TIDE_STALE_HANDLE/);
  game.step();
  assert.equal(cast().body, next);
  assert.deepEqual(game.diagnostics, []);
});

test('level ramps share a surface between rays and walking, then retire on exit', () => {
  const { game } = setup();
  let actor, ramp;
  game.levels.add('hill', (level) => {
    const add = (x, y, options) => {
      const object = new THREE.Object3D();
      object.position.set(x, y, 0);
      level.add(object);
      return level.body(object, options);
    };
    actor = add(-3, 0.5, { type: 'dynamic', size: [1, 1, 1] });
    ramp = add(0, 1, { type: 'static', collider: 'ramp', uphill: '+x', size: [4, 2, 4] });
    add(0, -0.5, { type: 'static', size: [20, 1, 4] });
    add(4, 1, { type: 'static', size: [4, 2, 4] });
  });
  game.levels.go('hill');
  game.start();
  const down = new THREE.Vector3(0, -1, 0);
  const hit = game.physics.raycast([0, 4, 0], down);
  assert.equal(hit.body, ramp);
  assert.ok(Math.abs(hit.point.y - 1) < 1e-6);
  assert.ok(hit.normal.distanceTo(new THREE.Vector3(-1, 2, 0).normalize()) < 1e-6);
  for (let step = 1; step <= 120; step++) {
    actor.move(step <= 60 ? 6 : -6, 0);
    game.step();
    const [x, y] = actor.worldPosition;
    const expectedX = Math.min(step, 120 - step) / 10 - 3;
    assert.ok(Math.abs(x - expectedX) < 0.0001, 'horizontal motion at ' + step);
    const support = game.physics.raycast([x + 0.5, 5, 0], down, { exclude: actor });
    assert.ok(Math.abs(y - 0.5 - support.point.y) < 0.0001, 'support at ' + step);
  }
  game.levels.clear();
  assert.equal(game.physics.raycast([0, 4, 0], down), null);
  game.step();
  assert.equal(game.physics.raycast([0, 4, 0], down), null);
});

test('invalid ramp and query inputs fail before changing the simulation', () => {
  const { game, box } = setup();
  const mesh = box(0, 0, 0);
  const ramp = { type: 'static', collider: 'ramp', uphill: '-z', size: [2, 1, 2] };
  for (const bad of [{ type: 'dynamic' }, { uphill: 'y' }, { size: undefined }, { size: [1, 0, 1] }])
    assert.throws(() => game.physics.attach(mesh, { ...ramp, ...bad }), /ramp/i);
  const body = game.physics.attach(mesh, ramp);
  game.start();
  assert.throws(() => game.physics.raycast([0, 0, 0], [0, 0, 0]), /direction/);
  assert.throws(() => game.physics.raycast([NaN, 0, 0], [0, 0, 1]), /finite/);
  assert.throws(() => game.physics.raycast([0, 0, 0], [1, 0, 0], { maxDistance: -1 }), /range/);
  assert.equal(game.physics.raycast([0, 2, 0], [0, -1, 0]).body, body);
});

test('a dynamic body jumps clear of a ramp and lands on its uphill edge', () => {
  const { game, box } = setup();
  const hero = game.physics.attach(box(0, 1.75, 0), { type: 'dynamic' });
  const ramp = game.physics.attach(box(0, 1, 0), {
    type: 'static',
    collider: 'ramp',
    uphill: '-z',
    size: [4, 2, 4],
  });
  game.start();
  hero.applyImpulse(0, 6, 0);
  hero.move(0, -1);
  let peak = 0;
  for (let step = 1; step <= 50; step++) {
    game.step();
    const [x, y, z] = hero.worldPosition;
    const from = [x, y, z - 0.5];
    const hit = game.physics.raycast(from, [0, -1, 0], { exclude: hero });
    assert.equal(hit.body, ramp);
    assert.ok(Math.abs(hit.point.y - (1 - (z - 0.5) * 0.5)) < 1e-5);
    assert.ok(hit.distance >= 0.5 - 1e-5);
    peak = Math.max(peak, hit.distance);
    if (step > 40) {
      assert.ok(Math.abs(hit.distance - 0.5) < 1e-5);
      assert.equal(hero.velocity[1], 0);
    }
  }
  assert.ok(peak > 1.2);
  assert.ok(game.events.some((event) => event.type === 'collision' && event.b === ramp.id));
});
