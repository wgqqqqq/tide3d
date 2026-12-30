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
const { PhysicsBridge } = await import('./physics.js');
const { Game, levels: levelsSystem, physics: physicsSystem, Goals } = await import('./index.js');
loader.deregister();
globalThis.__tideAgent = true;
globalThis.__tideHost = { createSimulation: () => new Simulation() };

function setup() {
  const game = new Game({ systems: [levelsSystem, physicsSystem], scene: new THREE.Scene(), camera: new THREE.PerspectiveCamera() });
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
  const zone = game.physics.attach(box(0, 2, 0), { type: 'sensor' });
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
  for (const bad of [
    { type: 'dynamic' },
    { uphill: 'y' },
    { size: undefined },
    { size: [1, 0, 1] },
  ])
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

test('a capsule rides a kinematic support, can jump once and leaves the moving platform', () => {
  const { game, box } = setup();
  const deck = game.physics.kinematic(box(0, -0.5, 0), { size: [4, 1, 5] });
  const hero = game.physics.character(box(0, 0.9, 0), { jumpHeight: 1.3 });
  assert.equal(hero.jump(), false);
  game.start();
  for (let i = 0; i < 5; i++) game.step();
  assert.equal(hero.support, deck);
  for (let i = 1; i <= 60; i++) {
    deck.moveTo(i / 30, -0.5, 0);
    game.step();
    assert.equal(hero.grounded, true);
  }
  assert.ok(Math.abs(hero.worldPosition[0] - 2) < 0.01);
  assert.equal(hero.jump(), true);
  assert.equal(hero.jump(), false);
  let peak = 0;
  for (let i = 1; i <= 24; i++) {
    deck.moveTo(2 + i / 30, -0.5, 0);
    game.step();
    peak = Math.max(peak, hero.worldPosition[1]);
    assert.equal(hero.support, null);
    assert.equal(hero.jump(), false);
  }
  assert.ok(Math.abs(peak - 2.2) < 0.01);
  assert.ok(Math.abs(hero.worldPosition[0] - 2) < 0.01);
  game.stop();
});

test('a capsule hits a wall, interacts and saves its resolved pose on the same tick', () => {
  const slots = new Map();
  const storage = { getItem: (key) => slots.get(key), setItem: (key, text) => slots.set(key, text) };
  function open() {
    const game = new Game({
      systems: [levelsSystem, physicsSystem],
      progress: new Goals(),
      scene: new THREE.Scene(),
      camera: new THREE.PerspectiveCamera(),
      gravity: 0,
      storage,
    });
    game.progress.add('delivery', { target: 2 });
    const saved = game.load();
    let hero;
    game.levels.add('hall', (level) => {
      function place(x) {
        const node = new THREE.Group();
        node.position.x = x;
        level.add(node);
        return node;
      }
      hero = level.character(place(0), { speed: 60, radius: 0.3 });
      level.body(place(1), { type: 'static', size: [0.4, 4, 4] });
      level.persist('courier', {
        save: () => hero.worldPosition,
        restore: (position) => hero.teleport(...position),
      });
      level.actor(place(0.5), {
        radius: 0.1,
        onInteract: () => game.progress.advance('delivery'),
      });
      let deliver, save;
      level.onInput('interact', ({ tick }) => (deliver = tick));
      level.onInput('save', ({ tick }) => (save = tick));
      level.onTick(({ tick }) => {
        hero.walk(game.input.axis());
        if (deliver === tick) {
          assert.equal(hero.worldPosition[0], 0);
          assert.equal(game.actors.interact(hero.object), false);
        }
      });
      level.afterPhysics(({ tick }) => {
        if (deliver === tick) assert.equal(game.actors.interact(hero.object), true);
        if (save === tick) game.save({ tick });
      });
    });
    game.levels.go('hall');
    game.start();
    return { game, hero, saved };
  }

  const { game, hero } = open();
  game.step(['right', 'interact', 'save'].map((action) => ({ action, pressed: true })));
  const position = hero.worldPosition;
  assert.ok(position[0] > 0.49 && position[0] <= 0.5);
  assert.deepEqual(hero.object.position.toArray(), position);
  assert.deepEqual(game.events.map((e) => [e.tick, e.type]), [[1, 'collision']]);
  assert.equal(game.progress.get('delivery'), 1);
  game.step([{ action: 'right', pressed: false }]);
  assert.equal(game.progress.get('delivery'), 1);

  const restored = open();
  assert.deepEqual(restored.saved, { tick: 1 });
  assert.deepEqual(restored.hero.worldPosition, position);
  assert.deepEqual(restored.hero.object.position.toArray(), position);
  restored.game.step();
  assert.deepEqual(restored.hero.worldPosition, position);
  assert.equal(restored.game.progress.get('delivery'), 1);
  assert.deepEqual(restored.game.diagnostics, []);
});

test('level-owned capsule ascends a ramp, respects scaled input and releases old handles', () => {
  const { game } = setup();
  let hero, lift;
  game.levels.add('steps', (level) => {
    const place = (x, y, z) => {
      const node = new THREE.Group();
      node.position.set(x, y, z);
      level.add(node);
      return node;
    };
    level.body(place(0, -0.5, 2), { type: 'static', size: [6, 1, 4] });
    level.body(place(0, 1, -2), {
      type: 'static',
      collider: 'ramp',
      size: [6, 2, 4],
      uphill: '-z',
    });
    lift = level.kinematic(place(0, 1.5, -6), { size: [6, 1, 4] });
    hero = level.character(place(0, 0.9, 1), { speed: 6 });
  });
  game.levels.go('steps');
  game.start();
  for (let i = 0; i < 10; i++) {
    hero.walk([0, -3], 0.5);
    game.step();
  }
  assert.ok(Math.abs(hero.worldPosition[2] - 0.5) < 0.01);
  for (let i = 0; i < 62; i++) {
    hero.walk([0, -1]);
    game.step();
  }
  assert.equal(hero.support, lift);
  assert.ok(Math.abs(hero.worldPosition[1] - 2.9) < 0.01);
  const retired = [hero, lift];
  game.levels.go('steps');
  game.step();
  assert.throws(() => retired[0].jump(), /STALE_HANDLE/);
  assert.throws(() => retired[0].walk([0, 0]), /STALE_HANDLE/);
  assert.throws(() => retired[1].moveTo(0, 1, 0), /STALE_HANDLE/);
  assert.notEqual(hero.support, retired[1]);
  game.levels.clear();
  game.step();
  assert.equal(game.physics.size, 0);
  game.stop();
});

test('invalid capsule dimensions and nonfinite commands fail before submission', () => {
  const { game, box } = setup();
  const o = box(0, 0.9, 0);
  for (const options of [
    { radius: 0.6, height: 1 },
    { speed: -1 },
    { jumpHeight: NaN },
    { radius: 0 },
    { height: Infinity },
  ]) {
    assert.throws(() => game.physics.character(o, options), RangeError);
  }
  const hero = game.physics.character(o);
  assert.throws(() => hero.walk([NaN, 0]), RangeError);
  assert.throws(() => hero.walk([1, 0], -1), RangeError);
  assert.throws(() => game.physics.kinematic(box(0, 0, 0), { size: [1, 0, 1] }), RangeError);
});

test('sphere sweep measures center travel and surface contact at a grazing edge', () => {
  const { game, box } = setup();
  const wall = game.physics.attach(box(0, 0, 0), { type: 'static' });
  const origin = new THREE.Vector3(0.8, 0, 4);
  const direction = new THREE.Vector3(0, 0, -3);
  const cast = (options) => game.physics.sweepSphere(origin, 0.5, direction, options);
  assert.equal(cast(), null);
  game.start();
  assert.equal(game.physics.raycast(origin, direction), null);
  const hit = cast();
  assert.equal(hit.body, wall);
  assert.ok(Math.abs(hit.distance - 3.1) < 1e-5);
  assert.ok(hit.point.distanceTo(new THREE.Vector3(0.5, 0, 0.5)) < 1e-5);
  assert.ok(hit.normal.distanceTo(new THREE.Vector3(0.6, 0, 0.8)) < 1e-5);
  assert.equal(cast({ maxDistance: 3 }), null);
  assert.equal(cast({ exclude: wall }), null);
  origin.y = 0.95;
  assert.equal(cast(), null, 'outside the rounded corner');
  origin.set(0.65, 0, 0);
  const overlap = cast({ maxDistance: 0 });
  assert.equal(overlap.distance, 0);
  assert.ok(overlap.point.distanceTo(origin) < 1e-6);
  assert.equal(overlap.normal.length(), 0);
  assert.equal(game.tick, 0);
});

test('sphere sweeps honor committed tick, trigger opt-in and same-slot replacement', () => {
  const { game, box } = setup();
  const wall = game.physics.attach(box(0, 0, 0), { type: 'static' });
  const sensor = game.physics.attach(box(0, 0, 2), { type: 'sensor' });
  const cast = (options) => game.physics.sweepSphere([0, 0, 4], 0.25, [0, 0, -2], options);
  game.start();
  assert.equal(cast({ includeSensors: true }).body, sensor);
  assert.equal(cast({ includeSensors: true, exclude: sensor }).body, wall);
  assert.equal(cast({ maxDistance: 3.25 }).distance, 3.25);
  wall.teleport(3, 0, 0);
  assert.equal(cast().body, wall);
  game.step();
  assert.equal(cast(), null);
  sensor.destroy();
  const next = game.physics.attach(sensor.object, { type: 'static' });
  assert.equal(cast({ includeSensors: true }), null);
  assert.throws(() => cast({ exclude: sensor }), /TIDE_STALE_HANDLE/);
  game.step();
  assert.equal(cast().body, next);
  for (const radius of [0, -1, NaN, Infinity, 1e-80, 2e12, '1', undefined])
    assert.throws(() => game.physics.sweepSphere([0, 0, 0], radius, [1, 0, 0]), /radius/);
  assert.throws(() => cast({ maxDistance: -1 }), /range/);
  assert.throws(() => cast({ includeSensors: 1 }), /boolean/);
  assert.equal(game.tick, 2);
});

test('overlap uses live body identities, exact corners, committed poses and generation order', () => {
  const { game, box } = setup();
  const p = game.physics;
  const wall = p.attach(box(1, 0, 0), { type: 'static', queryLayer: 5 });
  const trigger = p.attach(box(0, 0, 0), { type: 'sensor' });
  const corner = p.attach(box(0.8, 0.8, 0.8), { type: 'static' });
  const center = new THREE.Vector3();
  const scan = (options) => p.overlapSphere(center, 0.5, options);
  assert.deepEqual(scan(), []);
  game.start();
  assert.deepEqual(scan(), [wall]);
  assert.deepEqual(scan({ exclude: wall }), []);
  assert.deepEqual(scan({ includeSensors: true }), [wall, trigger]);
  assert.deepEqual(scan({ includeSensors: true, mask: 1 }), [trigger]);
  assert.deepEqual(scan({ mask: 0 }), []);
  assert.deepEqual(p.overlapSphere([0, 0, 0], 0.52), [wall, corner]);
  wall.teleport(5, 0, 0);
  assert.equal(scan()[0], wall);
  game.step();
  assert.deepEqual(scan(), []);
  trigger.destroy();
  const next = p.attach(trigger.object, { type: 'static' });
  assert.deepEqual(scan({ includeSensors: true }), []);
  assert.throws(() => scan({ exclude: trigger }), /TIDE_STALE_HANDLE/);
  game.step();
  assert.equal(scan()[0], next);
  assert.deepEqual(p.overlapSphere(center, 9), [wall, next, corner]);
  assert.equal(game.tick, 2);
});

test('ray, sweep and overlap share explicit world yaw and signed or unsigned layer masks', () => {
  const { game, box } = setup();
  const p = game.physics;
  const wall = p.attach(box(0, 0, 0), {
    type: 'static',
    size: [4, 1, 0.5],
    queryYaw: Math.PI / 4,
    queryLayer: 31,
  });
  const other = p.attach(box(1, 0, 1), { type: 'static' });
  game.start();
  const from = new THREE.Vector3(2, 0, 2);
  const dir = [-1, 0, -1];
  const normal = from.clone().normalize();
  for (const mask of [1 << 31, 0x80000000]) {
    const hit = p.raycast(from, dir, { mask });
    assert.equal(hit.body, wall);
    assert.ok(hit.normal.distanceTo(normal) < 1e-5);
    const sweep = p.sweepSphere(from, 0.125, dir, { mask });
    assert.equal(sweep.body, wall);
    assert.ok(sweep.point.distanceTo(hit.point) < 1e-5);
    assert.deepEqual(p.overlapSphere(normal, 0.7, { mask }), []);
    assert.deepEqual(p.overlapSphere(normal, 0.8, { mask }), [wall]);
    assert.deepEqual(p.overlapSphere(normal, 0.8, { mask: mask | 1 }), [wall, other]);
  }
  assert.equal(p.raycast(from, dir, { mask: 1 }).body, other);
  assert.equal(p.sweepSphere(from, 0.125, dir, { mask: 2 }), null);
});

test('query validation rejects invalid layers, masks and radius before crossing the bridge', () => {
  const { game, box } = setup();
  const p = game.physics;
  const origin = [0, 0, 0];
  const mesh = box(0, 0, 0);
  for (const queryLayer of [0.5, -1, 32, '0', NaN])
    assert.throws(() => p.attach(mesh, { type: 'static', queryLayer }), /queryLayer/);
  for (const queryYaw of [NaN, Infinity, 0.2])
    assert.throws(() => p.attach(mesh, { type: 'static', queryYaw }), /queryYaw/);
  for (const mask of [Infinity, 0.5, -0x80000001, 0x100000000, '0'])
    assert.throws(() => p.overlapSphere(origin, 1, { mask }), /mask/);
  for (const radius of [0, -1, NaN, Infinity, 1e-80, 2e12, '1', undefined])
    assert.throws(() => p.overlapSphere(origin, radius), /radius/);
  assert.throws(() => p.overlapSphere([0, Infinity, 0], 1), /finite/);
  assert.throws(() => p.overlapSphere(origin, 1, { includeSensors: 1 }), /boolean/);
  assert.equal(p.bridge.calls, 0);
});

test('physical filters accept bit 31 independently of query layers and scale impulses by mass', () => {
  const { game, box } = setup();
  const body = game.physics.attach(box(-2, 0, 0), {
    type: 'dynamic',
    mass: 2,
    collisionLayer: 31,
    collisionMask: 1 << 4,
  });
  const names = [];
  for (const [layer, mask, n] of [
    [4, 1 << 31, 'accepted'],
    [4, 1, 'unilateral'],
    [2, 1 << 31, 'other'],
  ]) {
    game.physics.attach(box(0, 0, 0), {
      type: 'sensor',
      collisionLayer: layer,
      collisionMask: mask,
      onEnter: () => names.push(n),
    });
  }
  game.physics.attach(box(-1, 0, 0), { type: 'static', collisionLayer: 2 });
  game.start();
  body.applyImpulse(240, 0, 0);
  game.step();
  assert.equal(body.velocity[0], 120);
  assert.ok(Math.abs(body.worldPosition[0]) < 1e-5);
  assert.deepEqual(names, ['accepted']);
  assert.equal(game.physics.overlapSphere([0, 0, 0], 2, { includeSensors: true }).length, 5);
});

test('a physically angled blocker also orients read-only queries and deflects moving boxes', () => {
  const { game, box } = setup();
  const wall = game.physics.attach(box(0, 0, 0), {
    type: 'static',
    size: [0.3, 2, 5],
    collisionYaw: Math.PI / 4,
    restitution: 1,
  });
  const body = game.physics.attach(box(-3, 0, 0), { type: 'dynamic' });
  game.start();
  const hit = game.physics.raycast([-2, 0, 0], [1, 0, 0]);
  assert.equal(hit.body, wall);
  assert.ok(hit.normal.z > 0.7);
  body.applyImpulse(240, 0, 0);
  game.step();
  assert.ok(Math.abs(body.velocity[2] - 240) < 0.001);
  assert.ok(Math.abs(body.velocity[0]) < 0.001);
});

test('invalid contact options fail before allocating or submitting a handle', () => {
  const { game, box } = setup();
  const obj = box(0, 0, 0);
  for (const [params, msg] of [
    [{ mass: 0 }, /mass/],
    [{ mass: Infinity }, /mass/],
    [{ friction: -1 }, /friction/],
    [{ restitution: 1.1 }, /restitution/],
    [{ collisionLayer: 32 }, /collisionLayer/],
    [{ collisionMask: 2 ** 32 }, /collisionMask/],
    [{ collisionYaw: 0.5 }, /collisionYaw/],
    [{ type: 'static', collisionYaw: 1 }, /collisionYaw/],
    [{ type: 'static', mass: 3 }, /mass/],
    [{ type: 'character', friction: 0.5 }, /friction/],
  ]) {
    assert.throws(() => game.physics.attach(obj, { type: 'dynamic', ...params }), msg);
  }
  const live = game.physics.attach(obj, { type: 'dynamic', friction: 0.2 });
  game.start();
  assert.equal(game.physics.raycast([-2, 0, 0], [1, 0, 0]).body, live);
});

test('the floor coefficient limits slide without reversing it', () => {
  const { game, box } = setup();
  const body = game.physics.attach(box(0, 0.5, 0), { type: 'dynamic' });
  game.physics.attach(box(0, -0.5, 0), { type: 'static', friction: 0.5, size: [18, 1, 2] });
  game.start();
  body.applyImpulse(3, 0, 0);
  for (let i = 0; i < 21; i++) game.step();
  assert.ok(Math.abs(body.velocity[0]) < 1e-5);
  assert.ok(Math.abs(body.worldPosition[0] - 0.475) < 1e-4);
});

test('the physics scheduler needs no Game, renderer, camera, scene or animation clock', () => {
  const simulation = new Simulation();
  const physics = new PhysicsBridge({
    gravity: 0, hz: 60, tick: () => physics.api.tick + 1,
    diagnose: () => assert.fail('unexpected ownership diagnostic'),
  });
  const node = new THREE.Object3D();
  const body = physics.api.attach(node, { type: 'dynamic', size: [1, 1, 1] });
  for (let i = 0; i < 3; i++) {
    body.move(60, 0);
    physics.submit(simulation, i);
    assert.equal(physics.api.tick, i);
    assert.equal(node.position.x, i);
  }
  body.destroy();
  physics.submit(simulation, 3);
  assert.equal(physics.api.size, 0);
});
