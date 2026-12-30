import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import test from 'node:test';
import * as T from '../../target/tide3d-three/index.js';
import { initSync, Simulation } from '../../target/tide3d-three/backend.js';

initSync({
  module: readFileSync(new URL('../../target/tide3d-three/backend_bg.wasm', import.meta.url)),
});
const hooks = registerHooks({
  resolve(name, context, next) {
    if (name !== '@tide3d/three') return next(name, context);
    return {
      url: new URL('../../target/tide3d-three/index.js', import.meta.url).href,
      shortCircuit: true,
    };
  },
});
const { Game, levels: levelsSystem, physics: physicsSystem } = await import('./index.js');
const { addThirdPerson } = await import('./kits.js');
const { ThirdPersonController } = await import('./third-person.js');
hooks.deregister();
globalThis.__tideAgent = true;
globalThis.__tideHost = { createSimulation: () => new Simulation() };

const close = (n, expected, tolerance = 1e-5) =>
  assert.ok(Math.abs(n - expected) < tolerance, n + ' vs ' + expected);
const direction = (object) => object.getWorldDirection(new T.Vector3());

function setup(options, gravity = 0) {
  const camera = new T.PerspectiveCamera();
  const game = new Game({ systems: [levelsSystem, physicsSystem], scene: new T.Scene(), camera, gravity });
  const hero = new T.Group();
  hero.position.set(0, 1, 0);
  game.scene.add(hero);
  const body = game.physics.character(hero, { speed: 6 });
  const rig = new ThirdPersonController(game, body, options);
  return { game, camera, hero, body, rig };
}

test('free look steers the capsule and recenters before a fixed step', () => {
  const { game, camera, hero, body, rig } = setup();
  close(camera.position.distanceTo(new T.Vector3(0, 3.25, 5.15)), 0);
  close(direction(camera).distanceTo(new T.Vector3(0, -1.93, -8.25).normalize()), 0);
  game.input.on('reset', () => rig.recenter());
  game.onTick(() => rig.update());
  game.start();
  game.input.set('up', true);
  game.input.drag(Math.PI / 10, 1);
  assert.equal(game.advance(0), 0);
  assert.equal(rig.yaw, 0);
  assert.equal(game.advance(2 / 60), 2);
  close(rig.yaw, -Math.PI / 2);
  assert.equal(rig.height, 5);
  close(camera.position.x, -5.15 + body.worldPosition[0]);
  close(camera.position.y, 6);
  close(body.worldPosition[0], 0.2);
  close(direction(hero).x, 1);
  game.input.drag(0, -2);
  game.step();
  close(rig.height, 0.35);
  game.input.drag(0.3, 0.2);
  game.step([{ action: 'reset', pressed: true }]);
  assert.equal(rig.yaw, 0);
  close(rig.height, 2.25);
  close(body.worldPosition[2], -0.1);
  close(direction(hero).z, -1);
  assert.deepEqual(game.diagnostics, []);
});

test('turning toward a target and locking the camera use world positions independently', () => {
  const { game, body, hero, camera, rig } = setup();
  const group = new T.Group(),
    target = new T.Group();
  group.position.set(4, 1, -2);
  target.position.set(1, 2, 2);
  group.add(target);
  game.scene.add(group);
  game.start();
  rig.update({ face: target, axis: [0, -1] });
  close(direction(hero).x, 1);
  close(rig.yaw, 0);
  rig.update({ face: false, axis: [-1, 0] });
  close(direction(hero).x, 1);
  rig.update({ lockOn: target, face: false, axis: [0.5, 0], sprint: true });
  close(rig.yaw, -Math.PI / 2);
  const aim = target.getWorldPosition(new T.Vector3()).sub(camera.position).normalize();
  close(direction(camera).distanceTo(aim), 0);
  assert.equal(rig.sprinting, true);
  game.step();
  close(body.worldPosition[2], 0.0825);
  game.input.drag(0.25, 0.2);
  game.step();
  target.position.set(-4, 0, -4);
  rig.update({ lockOn: target });
  close(rig.yaw, 0);
  close(rig.height, 2.25);
  close(direction(hero).z, -1);
  rig.update({ face: new T.Vector3(0, 1, body.worldPosition[2]) });
  close(direction(hero).z, -1);
  assert.equal(rig.moving, false);
  assert.equal(rig.sprinting, false);
});

test('camera clearance at a pillar edge depends on the camera volume', () => {
  // The pillar is 0.3 off axis. A center ray sees the opening, a 0.5 sphere
  // touches the edge another 0.4 units before the near plane of the box.
  for (const cameraRadius of [undefined, 0, 0.5]) {
    const { game, camera, rig } = setup({
      distance: 5,
      height: 1,
      aimHeight: 1,
      clearance: 0.1,
      cameraRadius,
    });
    const pillar = new T.Group();
    pillar.position.set(0.8, 2, 3);
    game.scene.add(pillar);
    const solid = game.physics.attach(pillar, { type: 'static', size: [1, 3, 1] });
    game.onTick(() => rig.update());
    game.start();
    game.step();
    game.step();
    assert.equal(rig.occluded, !!cameraRadius);
    close(camera.position.z, cameraRadius ? 2 : 5, 0.002);
    solid.destroy();
    game.step();
    game.step();
    assert.equal(rig.occluded, false);
    close(camera.position.z, 5);
    game.stop();
  }
  for (const cameraRadius of [-1, NaN, Infinity])
    assert.throws(() => setup({ cameraRadius }), /cameraRadius/);
});

test('a solid shortens the arm along the ray, excluding the capsule and sensors', () => {
  const { game, camera, rig } = setup({ distance: 4, aimHeight: 0, height: 3, clearance: 0.25 });
  const obstacle = (type, z) => {
    const o = new T.Group();
    o.position.set(0, 2, z);
    game.scene.add(o);
    return game.physics.attach(o, { type, size: [4, 8, 1] });
  };
  obstacle('sensor', 1.2);
  const wall = obstacle('static', 2.5);
  const forward = direction(camera);
  game.start();
  rig.update();
  assert.equal(rig.occluded, true);
  close(camera.position.distanceTo(new T.Vector3(0, 1, 0)), 2.5 - 0.25);
  close(direction(camera).distanceTo(forward), 0);
  wall.destroy();
  rig.update();
  assert.equal(rig.occluded, false);
  close(camera.position.distanceTo(new T.Vector3(0, 4, 4)), 0);
});

test('a sprint respects walls and disable cancels movement without consuming camera input', () => {
  const { game, body, rig, camera } = setup({ sprintMultiplier: 2 });
  const wall = new T.Group();
  wall.position.z = -2;
  game.scene.add(wall);
  game.physics.attach(wall, { type: 'static', size: [6, 8, 1] });
  game.onTick(() => rig.update({ sprint: true }));
  game.start();
  game.input.set('up', true);
  game.step();
  close(body.worldPosition[2], -0.2);
  rig.enabled = false;
  const position = camera.position.clone();
  game.input.drag(0.1, 0.5);
  game.step();
  assert.equal(rig.sprinting, false);
  assert.equal(rig.moving, false);
  close(body.worldPosition[2], -0.2);
  close(camera.position.distanceTo(position), 0);
  rig.enabled = true;
  for (let i = 0; i < 20; i++) game.step();
  close(rig.yaw, 0);
  close(body.worldPosition[2], -1.16, 0.02);
  assert.deepEqual(game.diagnostics, []);
});

test('a world-axis brake retains moving support and the ability to jump', () => {
  const { game, body, rig } = setup({ yaw: Math.PI / 2 }, -18);
  const platform = new T.Group();
  platform.position.y = -0.5;
  game.scene.add(platform);
  const deck = game.physics.kinematic(platform, { size: [4, 1, 4] });
  game.start();
  for (let i = 0; i < 12; i++) game.step();
  assert.equal(body.support, deck);
  game.onTick(() => rig.update({ axis: [1, 0], filter: (x, z) => [x, Math.max(0, z)] }));
  for (let i = 1; i <= 30; i++) {
    deck.moveTo(0, -0.5, -i / 30);
    game.step();
  }
  assert.equal(rig.moving, false);
  assert.equal(body.support, deck);
  close(body.worldPosition[2], -1, 0.01);
  assert.equal(body.jump(), true);
  game.step();
  assert.equal(body.support, null);
  assert.ok(body.velocity[1] > 0);
});

test('validation and retiring a stale controller do not change a replacement handle', () => {
  const { game, body, hero, rig, camera } = setup();
  const initial = camera.position.clone();
  for (const options of [
    { distance: 0 },
    { heightRange: [3, 1] },
    { sprintMultiplier: NaN },
    { sensitivity: [1, Infinity] },
    { clearance: -1 },
  ])
    assert.throws(() => new ThirdPersonController(game, body, options), RangeError);
  assert.throws(() => new ThirdPersonController(setup().game, body), /live character/);
  assert.throws(() => rig.update({ axis: [0, NaN] }), /axis/);
  assert.throws(() => rig.update({ filter: () => [1] }), /filter/);
  assert.throws(() => rig.update({ lockOn: {} }), /Object3D/);
  assert.ok(camera.position.equals(initial));
  game.start();
  rig.update({ axis: [1, 0] });
  body.destroy();
  const next = game.physics.character(hero);
  next.walk([0, 1]);
  assert.throws(() => rig.update(), /STALE_HANDLE/);
  rig.dispose();
  rig.dispose();
  game.step();
  assert.ok(next.worldPosition[2] > 0);
  assert.throws(() => rig.recenter(), /disposed/);
  assert.deepEqual(game.diagnostics, []);
});

test('level failure restores the active view and restart retires old steering', () => {
  const game = new Game({ systems: [levelsSystem, physicsSystem], scene: new T.Scene(), camera: new T.PerspectiveCamera(), gravity: 0 });
  let rig, hero;
  game.levels.add('course', (level) => {
    hero = new T.Group();
    level.add(hero);
    const current = addThirdPerson(level, level.character(hero, { speed: 6 }));
    rig = current;
    level.onTick(() => current.update());
    level.onInput('reset', () => current.recenter());
  });
  game.levels.add('broken', (level) => {
    const other = new T.Group();
    other.position.x = 900;
    level.add(other);
    addThirdPerson(level, level.character(other), { yaw: 1.1 });
    throw Error('Abort level');
  });
  game.levels.go('course');
  game.start();
  game.input.drag(0.2, 0);
  game.step();
  const before = game.camera.position.clone();
  const rotation = game.camera.quaternion.clone();
  assert.throws(() => game.levels.go('broken'), /Abort level/);
  assert.ok(game.camera.position.equals(before));
  assert.ok(game.camera.quaternion.equals(rotation));
  assert.equal(rig.yaw, -1);
  const old = rig;
  game.levels.go('course');
  assert.throws(() => old.update(), /disposed/);
  assert.throws(() => old.recenter(), /disposed/);
  assert.equal(rig.yaw, 0);
  assert.equal(rig.occluded, false);
  game.input.set('up', true);
  game.step([{ action: 'reset', pressed: true }]);
  close(hero.position.z, -0.1);
  game.levels.clear();
  game.step();
  assert.equal(rig.enabled, false);
  assert.deepEqual(game.diagnostics, []);
});

test('parent transforms preserve world steering and optional occlusion skips physics queries', () => {
  const camera = new T.PerspectiveCamera();
  const game = new Game({ systems: [levelsSystem, physicsSystem], scene: new T.Scene(), camera, gravity: 0 });
  const parent = new T.Group(),
    hero = new T.Group();
  parent.rotation.y = Math.PI / 2;
  parent.position.set(5, 1, -3);
  game.scene.add(parent);
  parent.add(hero, camera);
  const body = game.physics.character(hero);
  const rig = new ThirdPersonController(game, body, { occlusion: false });
  game.start();
  const before = game.physics.bridge.calls;
  rig.update({ axis: [0, -1] });
  assert.equal(game.physics.bridge.calls, before);
  close(camera.getWorldPosition(new T.Vector3()).distanceTo(new T.Vector3(5, 3.25, 2.15)), 0);
  close(direction(hero).z, -1);
  game.step();
  close(body.worldPosition[2], -3 - 5 / 60);
  rig.dispose();
  game.step();
  close(body.worldPosition[2], -3 - 5 / 60);
  assert.deepEqual(game.diagnostics, []);
});

test('a retired loading view never rewinds another level’s explicit camera placement', () => {
  const { camera, rig } = setup();
  camera.position.set(7, 8, 9);
  rig.dispose();
  assert.deepEqual(camera.position.toArray(), [7, 8, 9]);
});

test('camera uses the completed tick for both its carrier and moving target', () => {
  const { game, hero, body, rig, camera } = setup({ occlusion: false });
  const target = new T.Group();
  target.position.set(0, 2, -7);
  game.scene.add(target);
  const anchor = game.physics.attach(target, { type: 'kinematic', size: [1, 1, 1] });
  const looks = [];
  game.onTick(({ tick }) => {
    assert.equal(game.physics.tick, tick - 1);
    rig.update({ axis: [0, -1], lockOn: target });
    anchor.moveTo(tick, 2, -7);
  });
  game.afterStep(({ tick }) => {
    assert.equal(game.physics.tick, tick);
    assert.equal(game.physics.get(hero), body);
    close(camera.position.z, body.worldPosition[2] + Math.cos(rig.yaw) * 5.15);
    close(direction(camera).distanceTo(target.position.clone().sub(camera.position).normalize()), 0);
    looks.push(camera.position.z);
  });
  game.start();
  game.advance(3 / 60);
  assert.equal(looks.length, 3);
  assert.ok(looks[0] > looks[1] && looks[1] > looks[2]);
});

test('a removed or replaced carrier cannot apply a queued camera write', () => {
  const { game, hero, rig, camera, body } = setup();
  game.start();
  const previous = camera.position.clone();
  game.onTick(() => {
    rig.update({ axis: [0, 1] });
    body.destroy();
    hero.position.z = 8;
    game.physics.character(hero);
  });
  game.step();
  assert.ok(camera.position.equals(previous));
  rig.dispose();
});

test('follow cameras use post-physics corrections before any final observer is called', () => {
  const { game, body, camera, rig } = setup();
  rig.dispose();
  const target = new T.Group();
  target.position.set(0, 2, -6);
  game.scene.add(target);
  const seen = [];
  // Observe first to verify that view ordering does not depend on setup order.
  game.afterStep(({ tick }) => {
    close(camera.position.z, body.worldPosition[2] + Math.cos(controller.yaw) * 5.15);
    close(direction(camera).distanceTo(target.position.clone().sub(camera.position).normalize()), 0);
    seen.push(tick);
  });
  const controller = new ThirdPersonController(game, body, { occlusion: false });
  game.onTick(() => controller.update({ axis: [0, -1], lockOn: target }));
  game.afterPhysics(() => { target.position.x += 1; });
  game.start();
  game.advance(3 / 60);
  assert.deepEqual(seen, [1, 2, 3]);
});

test('a failed afterPhysics callback cannot leave a follow request for the next step', () => {
  const { game, camera, rig } = setup();
  const before = camera.position.clone();
  const cancel = game.onTick(() => rig.update({ axis: [0, -1] }));
  const fail = game.afterPhysics(() => { throw Error('interrupted'); });
  game.start();
  assert.throws(() => game.step(), /interrupted/);
  cancel();
  fail();
  game.step();
  assert.ok(camera.position.equals(before));
});

test('standalone follow controllers may be disposed after their host without rewinding its camera', () => {
  for (const moving of [true, false]) {
    const { game, camera, rig } = setup();
    game.start();
    if (moving) rig.update({ axis: [1, 0] });
    const position = camera.position.clone();
    game.dispose();
    rig.dispose();
    rig.dispose();
    assert.equal(rig.enabled, false);
    assert.ok(camera.position.equals(position));
    assert.throws(() => rig.update(), /disposed/);
  }
});
