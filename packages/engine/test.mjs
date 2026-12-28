// Build the Three package first. These tests run the actual Rust simulation
// through Wasm and r188 scene graph, without a browser or a GPU.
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
globalThis.__tideSeed = 42;
globalThis.__tideHost = { createSimulation: () => new Simulation() };

function setup(options = {}) {
  const scene = new THREE.Scene();
  const camera = new THREE.OrthographicCamera(-8, 8, 5, -5, 0.1, 90);
  const player = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshStandardMaterial());
  player.name = 'actor';
  scene.add(player);
  const game = new Game({ scene, camera, gravity: 0, ...options });
  const body = game.physics.attach(player, { type: 'dynamic', collider: 'box' });
  return { game, scene, player, body, camera };
}
const actor = (snapshot) => snapshot.scene.find((item) => item.name === 'actor');

test('tick 0, zero-step input, one jump per edge, catch-up limit and landing', () => {
  const { game, scene, player, body } = setup({ gravity: -18 });
  const floor = new THREE.Mesh(new THREE.BoxGeometry(20, 1, 20));
  floor.position.y = -1;
  scene.add(floor);
  game.physics.attach(floor, { type: 'static' });
  let jumps = 0;
  game.input.on('jump', () => {
    jumps++;
    body.applyImpulse(0, 6, 0);
  });
  game.start().start();
  assert.equal(globalThis.__tideGame, game);
  assert.equal(game.renderer, undefined);
  assert.equal(game.snapshot().seed, 42);
  assert.equal(game.snapshot().bridge.calls, 1);
  assert.deepEqual(body.worldPosition, [0, 0, 0]);
  const jump = { tick: 1, action: 'jump', pressed: true };
  assert.equal(game.advance(1 / 120, [jump, jump]), 0);
  assert.equal(jumps, 0);
  assert.equal(game.advance(1 / 120), 1);
  assert.ok(player.position.y > 0);
  assert.equal(game.advance(1), 6);
  assert.equal(jumps, 1);
  assert.equal(game.tick, 7);
  game.step([{ action: 'jump', pressed: false }]);
  while (game.tick < 60) game.step();
  assert.ok(Math.abs(player.position.y) < 1e-5);
  assert.ok(game.events.some((e) => e.type === 'collision'));
  game.step([{ action: 'jump', pressed: true }]);
  assert.equal(jumps, 2);
  assert.equal(game.snapshot().bridge.calls, 62);
});

test('swept pickup first, solid wall, no repeat and deterministic frame grouping', () => {
  const run = (frames) => {
    const { game, scene, player, body } = setup();
    const gem = new THREE.Group();
    gem.position.x = 2;
    const wall = new THREE.Mesh(new THREE.BoxGeometry());
    wall.position.x = 5;
    scene.add(wall, gem);
    game.physics.attach(gem, { type: 'sensor', size: [1, 1, 1] });
    game.physics.attach(wall, { type: 'static' });
    game.hud.set('score', 0);
    let count = 0;
    game.onPickup((sensor, actor) => {
      assert.equal(sensor.object, gem);
      assert.equal(actor.object, player);
      assert.equal(gem.visible, false);
      game.hud.set('score', ++count);
    });
    game.onTick(() => body.move(game.input.held('right') ? 600 : 0, 0));
    game.start();
    game.advance(0, [
      { tick: 1, action: 'right', pressed: true },
      { tick: 2, action: 'right', pressed: false },
    ]);
    for (let i = 0; i < frames; i++) game.advance(1 / frames);
    const snap = game.snapshot();
    assert.deepEqual(snap.hud, { score: 1 });
    assert.deepEqual(body.worldPosition, [4, 0, 0]);
    assert.equal(snap.events.filter((e) => e.type === 'pickup').length, 1);
    assert.ok(snap.events.some((e) => e.type === 'collision'));
    assert.ok(snap.bridge.bytes > 0);
    assert.deepEqual(snap, game.snapshot());
    return snap;
  };
  assert.deepEqual(run(30), run(120));
});

test('world translation survives parent motion, illegal writes and slot reuse', () => {
  const { game, scene, player, body } = setup();
  const parent = new THREE.Group();
  parent.position.x = 5;
  parent.scale.setScalar(2);
  scene.add(parent);
  parent.add(player);
  player.position.x = 1;
  player.position.x = 2;
  game.start();
  assert.deepEqual(body.worldPosition, [9, 0, 0]);
  parent.position.x = 7;
  game.step();
  const original = game.snapshot();
  assert.equal(actor(original).position[0], 1);
  assert.equal(actor(original).worldPosition[0], 9);
  assert.deepEqual(original.diagnostics, []);
  player.position.x = 100;
  game.step();
  assert.equal(game.diagnostics[0].code, 'PHYSICS_OWNERSHIP');
  assert.equal(player.position.x, 1);
  body.teleport(11, 0, 0);
  game.step();
  assert.equal(player.position.x, 2);
  body.destroy();
  game.physics.attach(player, { type: 'dynamic' }).destroy();
  const next = game.physics.attach(player, { type: 'dynamic' });
  assert.throws(() => body.move(1, 0), /TIDE_STALE_HANDLE/);
  next.move(60, 0);
  game.step();
  assert.equal(next.worldPosition[0], 12);
  assert.equal(actor(game.snapshot()).body.generation, 3);
  assert.equal(actor(original).body.generation, 1);
});

test('material errors are inspectable, preview clamps only on opt-in, HUD is transient', () => {
  const { game, scene, player, camera } = setup();
  player.material.roughness = 1.4;
  game.hud.set('score', 8);
  game.start();
  const initial = game.snapshot();
  assert.equal(initial.diagnostics[0].code, 'MAT_RANGE');
  assert.equal(initial.diagnostics[0].materialId, actor(initial).material);
  assert.equal(initial.materials[0].roughness, 1.4);
  let map;
  const renderer = {
    render(root, cam) {
      assert.equal(scene, root);
      assert.equal(camera, cam);
      assert.equal(player.material.roughness, 1);
      const chip = scene.children.at(-1);
      assert.ok(chip instanceof THREE.Mesh);
      assert.ok(chip.material.map instanceof THREE.DataTexture);
      if (map) assert.equal(chip.material.map, map);
      map = chip.material.map;
      scene.updateMatrixWorld();
      const center = chip.getWorldPosition(new THREE.Vector3()).project(camera);
      assert.ok(center.x > -1 && center.x < -0.6 && center.y > 0.6 && center.y < 1);
    },
  };
  assert.throws(() => game.render(renderer), /MAT_RANGE/);
  game.render(renderer, { diagnostic: true });
  game.render(renderer, { diagnostic: true });
  assert.equal(player.material.roughness, 1.4);
  assert.deepEqual(game.snapshot(), initial);
  assert.throws(
    () =>
      game.render(
        {
          render() {
            throw new Error('failed');
          },
        },
        { diagnostic: true },
      ),
    /failed/,
  );
  assert.equal(player.material.roughness, 1.4);
  assert.equal(scene.children.length, 1);
});

test('interactive renderer receives keyboard edges and owns a single stoppable loop', () => {
  const listeners = new Map();
  globalThis.__tideAgent = false;
  globalThis.addEventListener = (type, fn) => listeners.set(type, fn);
  globalThis.removeEventListener = (type, fn) => {
    if (listeners.get(type) === fn) listeners.delete(type);
  };
  const renderer = {
    frames: 0,
    setAnimationLoop(callback) {
      this.loop = callback;
    },
    render() {
      this.frames++;
    },
  };
  try {
    const { game, body } = setup({ renderer });
    game.onTick(() => body.move(game.input.held('right') ? 60 : 0, 0));
    game.start();
    const loop = renderer.loop;
    game.start();
    assert.equal(renderer.loop, loop);
    renderer.loop(0);
    listeners.get('keydown')({ type: 'keydown', code: 'ArrowRight' });
    renderer.loop(8);
    assert.equal(game.tick, 0);
    renderer.loop(17);
    assert.equal(game.tick, 1);
    assert.equal(body.worldPosition[0], 1);
    listeners.get('blur')();
    renderer.loop(34);
    assert.equal(body.worldPosition[0], 1);
    assert.equal(renderer.frames, 4);
    game.stop();
    assert.equal(renderer.loop, null);
    assert.equal(listeners.size, 0);
  } finally {
    globalThis.__tideAgent = true;
    delete globalThis.addEventListener;
    delete globalThis.removeEventListener;
  }
});
