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
const { Game, levels: levelsSystem, physics: physicsSystem, ui: uiSystem, hud: hudSystem, Goals, GamePanel, addPickup } = await import('./index.js');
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
  const game = new Game({ systems: [levelsSystem, physicsSystem, uiSystem, hudSystem], scene, camera, gravity: 0, ...options });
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

test('afterPhysics follows each tick and its events, even on catch-up frames', () => {
  const { game, scene, body } = setup();
  const calls = [];
  const trigger = new THREE.Mesh(new THREE.BoxGeometry());
  const gem = trigger.clone();
  scene.add(trigger, gem);
  game.physics.attach(trigger, { type: 'sensor', onEnter: () => calls.push('enter') });
  addPickup(game, gem, { onCollect: () => calls.push('picked') });
  game.onTick(({ tick }) => calls.push('tick' + tick));
  game.afterPhysics(({ tick, delta }) => {
    assert.equal(delta, 1 / 60);
    assert.equal(game.tick, tick);
    assert.ok(calls.includes('enter') && calls.includes('picked'));
    assert.equal(gem.visible, false);
    calls.push('after' + tick);
    if (tick === 1) body.teleport(8, 0, 0);
    assert.equal(body.worldPosition[0], tick === 1 ? 0 : 8);
  });
  game.start();
  assert.equal(game.advance(1 / 120), 0);
  assert.deepEqual(calls, []);
  assert.equal(game.advance(5 / 120), 3);
  assert.deepEqual(calls.slice(1, 3).sort(), ['enter', 'picked']);
  assert.deepEqual(calls.slice(3), ['after1', 'tick2', 'after2', 'tick3', 'after3']);
});

test('afterPhysics subscriptions can be cancelled or replaced during dispatch', () => {
  const { game } = setup();
  const calls = [];
  const record = ({ tick }) => calls.push(tick);
  assert.throws(() => game.afterPhysics(null), TypeError);
  const first = game.afterPhysics(() => {
    first();
    cancel();
    game.afterPhysics(record);
    cancel();
  });
  const cancel = game.afterPhysics(record);
  game.start();
  game.step();
  assert.deepEqual(calls, []);
  game.step();
  assert.deepEqual(calls, [2]);
});

test('advance(0) in fixed-step callbacks queues input for later ticks without advancing time', () => {
  const { game } = setup();
  const held = [];
  game.onTick(({ tick }) => {
    if (tick === 1) assert.equal(game.advance(0, [{ action: 'jump', pressed: true }]), 0);
    held.push(game.input.held('jump'));
  });
  game.afterPhysics(({ tick }) => {
    if (tick === 1)
      assert.equal(game.advance(0, [{ tick: 3, action: 'jump', pressed: false }]), 0);
  });
  game.start();
  assert.equal(game.advance(5 / 120), 2);
  assert.deepEqual(held, [false, true]);
  assert.equal(game.advance(1 / 120), 1);
  assert.deepEqual(held, [false, true, false]);
});

test('afterPhysics rejects nested steps before queuing input or changing the clock', () => {
  const { game } = setup();
  const events = [{ action: 'jump', pressed: true }];
  const stop = game.afterPhysics(() => {
    stop();
    assert.throws(() => game.step(events), /outside callbacks/);
    assert.throws(() => game.advance(1 / 120, events), /outside callbacks/);
    assert.throws(() => game.advance(1 / 60, events), /outside callbacks/);
    throw Error('observer failed');
  });
  game.start();
  assert.throws(() => game.step(), /observer failed/);
  assert.equal(game.advance(1 / 120), 0);
  assert.equal(game.advance(1 / 120), 1);
  assert.equal(game.tick, 2);
  assert.equal(game.input.held('jump'), false);
});

test('swept pickup first, solid wall, no repeat and deterministic frame grouping', () => {
  const run = (frames) => {
    const { game, scene, player, body } = setup();
    const gem = new THREE.Group();
    gem.position.x = 2;
    const wall = new THREE.Mesh(new THREE.BoxGeometry());
    wall.position.x = 5;
    scene.add(wall, gem);
    addPickup(game, gem, { size: [1, 1, 1], onCollect });
    game.physics.attach(wall, { type: 'static' });
    game.hud.set('score', 0);
    let count = 0;
    function onCollect(sensor, actor) {
      assert.equal(sensor.object, gem);
      assert.equal(actor.object, player);
      assert.equal(gem.visible, false);
      game.hud.set('score', ++count);
    }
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
    assert.equal(snap.events.filter((e) => e.type === 'sensorEnter').length, 1);
    assert.ok(snap.events.some((e) => e.type === 'collision'));
    assert.ok(snap.bridge.bytes > 0);
    const { sceneSync, ...state } = snap;
    const { sceneSync: repeated, ...after } = game.snapshot();
    assert.equal(sceneSync.upserts, snap.scene.length);
    assert.equal(repeated.upserts, 0);
    assert.deepEqual(state, after);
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
  // Unpublished attachments consume no Rust generation.
  assert.equal(actor(game.snapshot()).body.generation, 2);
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
  const { sceneSync: before, ...expected } = initial;
  const { sceneSync: after, ...state } = game.snapshot();
  assert.equal(before.upserts, 2);
  assert.equal(after.upserts, 0);
  assert.deepEqual(state, expected);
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
    for (const [code, action] of [
      ['KeyE', 'interact'],
      ['KeyR', 'restart'],
    ]) {
      listeners.get('keydown')({ type: 'keydown', code });
      assert.equal(game.input.held(action), false);
      game.step();
      assert.equal(game.input.held(action), true);
      listeners.get('keyup')({ type: 'keyup', code });
      game.step();
      assert.equal(game.input.held(action), false);
    }
    game.stop();
    assert.equal(renderer.loop, null);
    assert.equal(listeners.size, 0);
  } finally {
    globalThis.__tideAgent = true;
    delete globalThis.addEventListener;
    delete globalThis.removeEventListener;
  }
});

test('explicit queries send local edits once, Rust propagates hierarchy and visibility', (t) => {
  const sync = t.mock.method(Simulation.prototype, 'syncScene');
  const fetch = t.mock.method(Simulation.prototype, 'sceneSnapshot');
  const scene = new THREE.Scene();
  const a = new THREE.Group(),
    b = new THREE.Group(),
    child = new THREE.Object3D();
  a.name = 'a';
  b.name = 'b';
  child.name = 'item';
  scene.add(a, b);
  a.add(child);
  child.position.set(1, 2, 3);
  b.position.x = 5;
  const game = new Game({ systems: [levelsSystem, physicsSystem, uiSystem, hudSystem], scene, camera: new THREE.PerspectiveCamera() }).start();
  const node = (snap, name) => snap.scene.find((o) => o.name === name);
  const first = game.snapshot();
  const ids = first.scene.map((o) => o.id);
  const item = node(first, 'item').id;
  assert.deepEqual(first.sceneSync.changes, { added: ids, updated: [], removed: [] });
  assert.equal(first.sceneSync.upserts, 4);
  assert.equal(first.sceneSync.visited, 4);
  assert.equal(first.sceneSync.sentBytes, (2 + 20 * 4) * 4);
  assert.equal(first.sceneSync.receivedBytes, (3 + 19 * 4) * 4);
  assert.equal(first.sceneSync.calls, 2);
  assert.equal(first.sceneSync.bytes, first.sceneSync.sentBytes + first.sceneSync.receivedBytes);
  const still = game.snapshot();
  assert.equal(still.sceneSync.sentBytes, 8);
  assert.equal(still.sceneSync.upserts, 0);
  assert.deepEqual(still.bridge, first.bridge);
  a.position.x = 5;
  a.position.x = 7;
  a.scale.setScalar(2);
  a.visible = false;
  const moved = game.snapshot();
  assert.deepEqual(moved.sceneSync.changes.updated, [node(first, 'a').id]);
  assert.deepEqual(node(moved, 'item').worldPosition, [9, 4, 6]);
  assert.deepEqual(node(moved, 'item').position, [1, 2, 3]);
  assert.equal(node(moved, 'item').visible, true);
  assert.equal(node(moved, 'item').effectiveVisible, false);
  b.add(child);
  a.removeFromParent();
  const reparented = game.snapshot();
  assert.deepEqual(reparented.sceneSync.changes, {
    added: [],
    updated: [item],
    removed: [node(first, 'a').id],
  });
  assert.equal(reparented.sceneSync.removals, 1);
  assert.equal(node(reparented, 'item').parent, node(first, 'b').id);
  assert.equal(node(reparented, 'item').effectiveVisible, true);
  assert.deepEqual(node(reparented, 'item').worldPosition, [6, 2, 3]);
  b.removeFromParent();
  const removed = game.snapshot();
  assert.deepEqual(removed.sceneSync.changes.removed, [node(first, 'b').id, item]);
  assert.throws(() => game.worldPosition(child), /TIDE_SCENE_ID/);
  scene.add(b);
  const back = game.snapshot();
  assert.deepEqual(back.sceneSync.changes.added, [node(first, 'b').id, item]);
  assert.equal(node(back, 'item').id, item);
  child.matrixAutoUpdate = false;
  child.matrix.makeTranslation(4, 5, 6);
  child.matrixWorldAutoUpdate = false;
  child.matrixWorld.makeTranslation(-99, -99, -99);
  const target = new THREE.Vector3();
  assert.equal(game.worldPosition(child, target), target);
  assert.deepEqual(target.toArray(), [9, 5, 6]);
  const calls = sync.mock.callCount();
  assert.deepEqual(
    game.worldPositions([child, b, child]).map((v) => v.toArray()),
    [
      [9, 5, 6],
      [5, 0, 0],
      [9, 5, 6],
    ],
  );
  assert.equal(sync.mock.callCount(), calls + 1);
  assert.equal(fetch.mock.callCount(), calls + 1);
  assert.deepEqual(game.snapshot().bridge, first.bridge);
});

test('scene mirror follows body handoff, failed sync retry and explicit queries only', () => {
  const scene = new THREE.Scene(),
    camera = new THREE.PerspectiveCamera();
  const game = new Game({ systems: [levelsSystem, physicsSystem, uiSystem, hudSystem], scene, camera, gravity: 0 });
  const parent = new THREE.Group(),
    box = new THREE.Mesh(new THREE.BoxGeometry());
  scene.add(parent);
  parent.add(box);
  box.name = 'actor';
  parent.position.x = 5;
  box.position.x = 1;
  assert.equal(game.worldPosition(box).x, 6);
  game.start();
  const previous = game.snapshot();
  assert.equal(actor(previous).body, undefined);
  const body = game.physics.attach(box, { type: 'dynamic' });
  box.position.x = 2;
  box.position.x = 3;
  game.step();
  assert.equal(body.worldPosition[0], 8);
  parent.position.x = 6;
  game.step();
  game.render({ render() {} });
  game.step();
  const next = game.snapshot();
  assert.equal(next.sceneSync.upserts, 2);
  assert.equal(next.bridge.calls, 4);
  assert.deepEqual(actor(next).position, [2, 0, 0]);
  assert.deepEqual(actor(next).worldPosition, [8, 0, 0]);
  assert.equal(actor(next).id, actor(previous).id);
  assert.equal(actor(next).body.type, 'dynamic');
  parent.visible = false;
  const invalid = new THREE.Group();
  invalid.position.x = Infinity;
  scene.add(invalid);
  assert.throws(() => game.snapshot(), /TIDE_SCENE_MATRIX/);
  invalid.removeFromParent();
  const retry = game.snapshot();
  assert.equal(retry.sceneSync.upserts, 1);
  assert.equal(retry.sceneSync.removals, 0);
  assert.equal(actor(retry).effectiveVisible, false);
  assert.equal(retry.bridge.calls, 4);
});

test('save and restore explicit progress before attaching bodies, custom input queues an edge', () => {
  const files = new Map();
  const options = {
    camera: new THREE.PerspectiveCamera(),
    saveKey: 'save-a',
    storage: { getItem: (key) => files.get(key), setItem: (key, text) => files.set(key, text) },
  };
  const open = () => {
    const game = new Game({ systems: [levelsSystem, physicsSystem, uiSystem, hudSystem], progress: new Goals(), scene: new THREE.Scene(), ...options });
    game.progress.add('deliver', { target: 2 });
    return game;
  };
  const game = open();
  assert.equal(game.load(), undefined);
  game.progress.advance('deliver');
  const snapshot = game.save({ checkpoint: 'dock' });
  assert.equal(JSON.parse(files.get('save-a')).progress.deliver, 1);
  const restored = open();
  assert.deepEqual(restored.load(), { checkpoint: 'dock' });
  assert.equal(restored.progress.get('deliver'), 1);
  assert.deepEqual(restored.load(snapshot), { checkpoint: 'dock' });
  let interactions = 0;
  restored.input.on('interact', () => {
    interactions++;
    restored.progress.advance('deliver');
  });
  restored.input.set('interact', true);
  restored.start();
  restored.advance(0);
  assert.equal(restored.progress.complete('deliver'), false);
  restored.input.set('interact', true);
  restored.step();
  restored.step();
  assert.equal(interactions, 1);
  assert.equal(restored.progress.complete('deliver'), true);
  assert.deepEqual(restored.snapshot().progress, { deliver: 2 });
});

function interactiveHost(t, native, extra = {}) {
  const windowEvents = new Map();
  const store = new Map();
  const host = { native, createSimulation: () => new Simulation() };
  const overrides = {
    __tideAgent: false,
    __tideHost: host,
    innerWidth: 360,
    innerHeight: 800,
    __tideStorage: {
      getItem: (key) => store.get(key),
      setItem: (key, text) => store.set(key, text),
    },
    addEventListener: (type, fn) => windowEvents.set(type, fn),
    removeEventListener: (type) => windowEvents.delete(type),
    ...extra,
  };
  for (const [key, value] of Object.entries(overrides)) {
    const previous = Object.getOwnPropertyDescriptor(globalThis, key);
    t.after(() => {
      if (previous) Object.defineProperty(globalThis, key, previous);
      else delete globalThis[key];
    });
    globalThis[key] = value;
  }
  return { host, windowEvents, store };
}

test('native pad supports independent fingers, keyboard overlap, cancellation and host storage', (t) => {
  const { host, windowEvents, store } = interactiveHost(t, true);
  const renderer = { setAnimationLoop() {} };
  const { game } = setup({ touch: true, renderer, saveKey: 'slot' });
  game.save({ level: 1 });
  assert.equal(JSON.parse(store.get('slot')).data.level, 1);
  let interactions = 0;
  game.input.on('interact', () => interactions++);
  game.start();
  assert.equal(host.game, true);
  host.touch(1, 'start', 0.2, 0.7);
  host.touch(1, 'move', 0.22, 0.73);
  game.step();
  assert.equal(game.input.held('right'), false);
  assert.equal(game.input.held('down'), false);
  host.touch(1, 'move', 0.8, 0.55);
  host.touch(2, 'start', 0.84, 0.35);
  game.step();
  assert.equal(interactions, 1);
  assert.equal(game.input.held('right'), true);
  assert.equal(game.input.held('up'), true);
  windowEvents.get('keydown')({ code: 'ArrowRight', type: 'keydown' });
  host.touch(1, 'cancel', 0, 0);
  game.step();
  assert.equal(game.input.held('right'), true);
  assert.equal(game.input.held('up'), false);
  assert.equal(game.input.held('interact'), true);
  windowEvents.get('keyup')({ code: 'ArrowRight', type: 'keyup' });
  host.touch(2, 'end', 0, 0);
  game.step();
  assert.equal(game.input.held('interact'), false);
  assert.equal(game.input.held('right'), false);
  host.touch(1, 'start', 0.3, 0.5);
  host.touch(1, 'move', 0.1, 0.75);
  game.step();
  assert.equal(game.input.held('left'), true);
  assert.equal(game.input.held('down'), true);
  windowEvents.get('blur')();
  host.touch(1, 'move', 0.7, 0.7);
  game.step();
  for (const name of ['left', 'down', 'right']) assert.equal(game.input.held(name), false);
  game.stop();
  assert.equal(host.game, false);
  assert.equal(host.touch, undefined);
});

test('Web canvas gestures opt in, use canvas bounds and remove listeners on stop', (t) => {
  const { host } = interactiveHost(t, false);
  const listeners = new Map();
  const domElement = {
    style: { touchAction: 'pan-x' },
    addEventListener: (type, fn) => listeners.set(type, fn),
    removeEventListener: (type) => listeners.delete(type),
    getBoundingClientRect: () => ({ left: 500, top: 30, width: 300, height: 100 }),
  };
  const renderer = { domElement, setAnimationLoop() {} };
  const ordinary = setup({ renderer }).game.start();
  assert.equal(host.touch, undefined);
  assert.equal(listeners.size, 0);
  assert.equal(domElement.style.touchAction, 'pan-x');
  ordinary.stop();
  const game = setup({ renderer, touch: true }).game.start();
  assert.equal(domElement.style.touchAction, 'none');
  const send = (type, id, x, y) =>
    listeners.get(type)({ type, pointerId: id, button: 0, clientX: x, clientY: y });
  send('pointerdown', 1, 570, 80);
  send('pointermove', 1, 590, 80);
  send('pointerdown', 2, 740, 80);
  game.step();
  assert.equal(game.input.held('right'), true);
  assert.equal(game.input.held('interact'), true);
  send('lostpointercapture', 1, 0, 0);
  send('pointercancel', 2, 0, 0);
  game.step();
  assert.equal(game.input.held('right'), false);
  assert.equal(game.input.held('interact'), false);
  game.stop();
  assert.equal(listeners.size, 0);
  assert.equal(domElement.style.touchAction, 'pan-x');
});

test('Web auto-sizing fits the projection, correcting roundoff but flooring fractional pixels', async (t) => {
  const canvas = { style: {} };
  const { windowEvents } = interactiveHost(t, false, {
    innerWidth: 1280,
    document: { createElement: () => canvas, body: { appendChild() {} } },
  });
  const camera = new THREE.PerspectiveCamera(59, 1.6, 0.17, 640);
  const game = setup({ camera }).game.start();
  // The canvas is sized synchronously, before a GPU is needed.
  await assert.rejects(game.renderer.ready, /requires WebGPU/);
  const size = () => [canvas.width, canvas.height];
  const resize = (w, h) => {
    globalThis.innerWidth = w;
    globalThis.innerHeight = h;
    windowEvents.get('resize')();
    return size();
  };
  assert.deepEqual(size(), [1280, 800]);
  assert.deepEqual(resize(1278, 800), [1278, 798]);
  assert.deepEqual(resize(1280, 798), [1276, 798]);
  assert.deepEqual(resize(1, 1), [1, 1]);
  assert.deepEqual(resize(0, 100), [0, 0]);
  camera.fov = 50;
  camera.updateProjectionMatrix();
  assert.deepEqual(resize(1024, 500), [800, 500]);
  camera.setViewOffset(1600, 1000, 0, 0, 800, 1000);
  assert.deepEqual(resize(1280, 800), [640, 800]);
  game.stop();
  assert.equal(windowEvents.has('resize'), false);
});

test('native presentation fits portrait and wide surfaces without altering authored cameras', (t) => {
  interactiveHost(t, true);
  for (const camera of [
    new THREE.OrthographicCamera(-8, 8, 5, -5, 0.1, 90),
    new THREE.PerspectiveCamera(60, 1.6, 0.1, 90),
  ]) {
    const matrix = camera.projectionMatrix.clone(),
      inverse = camera.projectionMatrixInverse.clone();
    const renderer = {
      setAnimationLoop(fn) {
        this.loop = fn;
      },
      render(_, view) {
        const p = view.projectionMatrix.elements;
        assert.ok(Math.abs(p[5] / p[0] - innerWidth / innerHeight) < 1e-6);
        assert.ok(p[0] <= matrix.elements[0] && p[5] <= matrix.elements[5]);
        assert.ok(view.projectionMatrix.clone().invert().equals(view.projectionMatrixInverse));
      },
    };
    const game = setup({ camera, renderer }).game.start();
    globalThis.innerWidth = 360;
    renderer.loop(0);
    globalThis.innerWidth = 1920;
    renderer.loop(17);
    assert.ok(camera.projectionMatrix.equals(matrix));
    assert.ok(camera.projectionMatrixInverse.equals(inverse));
    game.stop();
  }
});

test('level transitions retire bodies, hooks and only explicitly owned resources', () => {
  const { game, scene } = setup();
  const shared = game.assets.load('floor', () => new THREE.BoxGeometry());
  let ticks = 0,
    exits = 0,
    disposed = 0;
  const cleans = [];
  game.levels
    .add('island', (level) => {
      const mat = level.own(new THREE.MeshBasicMaterial());
      mat.addEventListener('dispose', () => disposed++);
      const prop = level.assets.spawn('floor', () => new THREE.Mesh(shared, mat));
      level.add(prop);
      level.body(prop, { type: 'static' });
      level.onTick(() => ticks++);
      level.onLeave(() => {
        exits++;
        cleans.push(1);
      });
      level.onLeave(() => cleans.push(2));
    })
    .add('bay', (level) => {
      const gem = new THREE.Mesh(shared);
      level.add(gem);
      level.body(gem, { type: 'sensor' });
    })
    .add('broken', (level) => {
      level.body(new THREE.Mesh(shared), { type: 'static' });
      throw Error('unavailable');
    });
  game.levels.go('island');
  game.start();
  game.step();
  assert.throws(() => game.levels.go('broken'), /unavailable/);
  assert.equal(game.levels.current, 'island');
  assert.equal(scene.children.length, 2);
  game.step();
  assert.equal(ticks, 2);
  game.levels.go('bay');
  assert.deepEqual(cleans, [2, 1]);
  assert.equal(disposed, 1);
  game.step();
  game.levels.clear();
  game.levels.clear();
  game.step();
  assert.equal(ticks, 2);
  assert.equal(exits, 1);
  assert.equal(scene.children.length, 1);
  assert.equal(game.physics.size, 1);
  assert.equal(
    game.assets.load('floor', () => null),
    shared,
  );
  assert.deepEqual(game.diagnostics, []);
});
test('UI renders from cached bitmaps and never accumulates overlay nodes', () => {
  const { game, scene } = setup();
  game.start();
  const n = scene.children.length;
  game.ui.label('stage', 'map 1');
  game.ui.label('charge', 'Cores 1/2', { anchor: 'top-right', progress: 0.5 });
  let map;
  const inspect = {
    render() {
      assert.equal(scene.children.length, n + 2);
      const texture = scene.children[n + 1].material.map;
      assert.ok(texture.image.data.some((v) => v));
      if (map) assert.equal(texture, map);
      map = texture;
    },
  };
  game.render(inspect);
  const version = map.version;
  game.ui.label('charge', 'Cores 1/2', { anchor: 'top-right', progress: 0.5 });
  game.render(inspect);
  assert.equal(map.version, version);
  game.ui.label('charge', 'Cores 2/2', { anchor: 'top-right', progress: 1 });
  game.render(inspect);
  assert.ok(map.version > version);
  assert.equal(game.snapshot().ui.charge, 'CORES 2/2');
  assert.throws(() => game.ui.label('bad', 'test', { progress: 1.1 }));
  assert.throws(
    () =>
      game.render({
        render() {
          throw Error('failure');
        },
      }),
    /failure/,
  );
  assert.equal(scene.children.length, n);
  game.ui.clear();
  assert.deepEqual(game.ui.snapshot(), {});
});

test('key aliases and panel buttons share game actions and detach on stop', (t) => {
  const { windowEvents } = interactiveHost(t, false);
  const renderer = {
    domElement: { getBoundingClientRect: () => ({ left: 100, top: 10, width: 200, height: 50 }) },
    setAnimationLoop() {},
  };
  const game = setup({ renderer, panelInput: true, keys: { KeyA: 'left', KeyQ: 'map' } }).game;
  game.ui.mount(new GamePanel(4, 2).button('map', 2, 0, 2, 2));
  let toggles = 0;
  game.input.on('map', () => toggles++);
  game.start();
  const key = (type, code) => windowEvents.get(type)({ type, code });
  key('keydown', 'KeyA');
  key('keydown', 'ArrowLeft');
  key('keyup', 'ArrowLeft');
  game.step();
  assert.equal(game.input.held('left'), true);
  key('keyup', 'KeyA');
  windowEvents.get('pointerdown')({ button: 0, clientX: 130, clientY: 35 });
  game.step();
  assert.equal(game.input.held('left'), false);
  assert.equal(toggles, 0);
  windowEvents.get('pointerdown')({ button: 0, clientX: 250, clientY: 35 });
  game.step();
  assert.equal(toggles, 1);
  assert.equal(game.input.held('map'), false);
  key('keydown', 'KeyQ');
  game.step();
  windowEvents.get('pointerdown')({ button: 0, clientX: 250, clientY: 35 });
  game.step();
  assert.equal(toggles, 2);
  assert.equal(game.input.held('map'), true);
  windowEvents.get('blur')();
  game.step();
  assert.equal(game.input.held('map'), false);
  game.stop();
  assert.equal(windowEvents.has('pointerdown'), false);
});

test('only the scheduler publishes physics poses and identities', () => {
  const { game, player, body } = setup();
  const other = setup().game;
  assert.equal(game.physics.tick, -1);
  assert.equal(game.physics.get(player), body);
  assert.equal(game.physics.submit, undefined);
  assert.equal(game.physics.byObject, undefined);
  assert.throws(() => { game.tick = 90; }, TypeError);
  assert.throws(() => { game.physics = other.physics; }, TypeError);
  assert.throws(() => other.physics.attach(player, { type: 'dynamic' }), /TIDE_POSITION_OWNER/);
  game.start();
  const report = game.physics.bridge;
  report.calls = 0;
  assert.equal(game.snapshot().bridge.calls, 1);
  assert.equal(game.physics.tick, 0);
  body.destroy();
  assert.equal(game.physics.get(player), undefined);
  const replacement = other.physics.attach(player, { type: 'dynamic' });
  assert.throws(() => body.destroy(), /TIDE_STALE_HANDLE/);
  assert.equal(other.physics.get(player), replacement);
});

test('unpublished bodies cancel all commands without reading an invalid scene transform', () => {
  const { game, player, body } = setup();
  player.scale.setScalar(0);
  body.applyImpulse(1, 2, 3);
  body.destroy();
  assert.throws(() => body.destroy(), /TIDE_STALE_HANDLE/);
  player.scale.setScalar(1);
  const live = game.physics.attach(player, { type: 'dynamic' });
  live.move(6, 0);
  game.start();
  assert.equal(actor(game.snapshot()).body.generation, 1);
  game.step();
  assert.deepEqual(live.velocity, [6, 0, 0]);
  assert.equal(game.physics.size, 1);
});

test('same callback identity cannot revive a cancelled fixed-step subscription', () => {
  const { game } = setup();
  const seen = [];
  const collect = ({tick}) => seen.push(tick);
  const release = game.afterPhysics(collect);
  game.afterPhysics(collect);
  game.onTick(({tick}) => {
    if (tick === 1) {
      release();
      game.afterPhysics(collect);
    }
  });
  game.start();
  game.step();
  game.step();
  assert.deepEqual(seen, [1, 2, 2]);
});

test('render checks shared, hidden and replaced materials without relying on version', () => {
  const { game, scene, player } = setup();
  const shared = player.material;
  const other = new THREE.MeshStandardMaterial();
  const hidden = new THREE.Mesh(player.geometry, [shared, other, shared]);
  hidden.visible = false;
  scene.add(hidden);
  const draws = [];
  const renderer = { render() { draws.push(other.opacity); } };
  game.start();
  const hiddenId = game.id(hidden);
  const revision = other.version;
  other.opacity = -1;
  assert.equal(other.version, revision);
  assert.throws(() => game.render(renderer), /MAT_RANGE/);
  assert.equal(game.diagnostics.at(-1).objectId, hiddenId);
  assert.equal(game.diagnostics.at(-1).materialId, game.id(other));
  game.render(renderer, { diagnostic: true });
  assert.equal(other.opacity, -1);
  scene.remove(hidden);
  game.render(renderer);
  hidden.material = new THREE.MeshStandardMaterial({ metalness: 2 });
  player.add(hidden);
  assert.throws(() => game.render(renderer), /MAT_RANGE/);
  assert.equal(game.diagnostics.at(-1).objectId, hiddenId);
  assert.equal(game.diagnostics.at(-1).materialId, game.id(hidden.material));
  assert.deepEqual(draws, [0, -1]);
  game.dispose();
});

test('native material preflight shares game IDs and keeps diagnostic previews transient', () => {
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera();
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshStandardMaterial());
  scene.add(mesh);
  const game = new Game({ scene, camera });
  const owner = { nodes: [scene, mesh], branches: [] };
  Object.defineProperty(scene, '__tideHandle', { value: { owner } });
  const enrolled = [], plans = [];
  const renderer = { render() {} };
  globalThis.__tideHost.materialPreflight = (nodes, traverse, known, ids, has, identify, report, plan) => {
    plans.push(plan);
    assert.equal(traverse, THREE.Object3D.prototype.traverse);
    assert.equal(nodes, owner.nodes);
    enrolled.push(known);
    if (nodes.some((node) => node.traverse !== traverse)) return false;
    for (const node of nodes) {
      if (!known && !has.call(ids, node)) identify(node);
      const m = node.material;
      if (!m) continue;
      if (!has.call(ids, m)) identify(m);
      if (m.opacity > 1) report(m, node, 'opacity', m.opacity);
    }
    return true;
  };
  try {
    game.render(renderer);
    assert.deepEqual([game.id(scene), game.id(mesh), game.id(mesh.material)], [1, 2, 3]);
    mesh.material = new THREE.MeshStandardMaterial({ opacity: 2 });
    assert.throws(() => game.render(renderer), /MAT_RANGE/);
    assert.equal(game.diagnostics[0].materialId, 4);
    assert.throws(() => game.render({
      render() {
        assert.equal(mesh.material.opacity, 1);
        throw Error('draw failed');
      },
    }, { diagnostic: true }), /draw failed/);
    assert.equal(mesh.material.opacity, 2);
    assert.equal(game.snapshot().materials[0].id, 4);
    assert.deepEqual(enrolled, [false, true, true]);
    mesh.material.opacity = 1;
    // Incomplete and released transform owners must use the public traversal.
    const hidden = new THREE.Group();
    hidden.visible = false;
    hidden.material = { metalness: -1 };
    scene.add(hidden);
    owner.branches = [hidden];
    assert.throws(() => game.render(renderer), /MAT_RANGE/);
    owner.nodes = null;
    assert.throws(() => game.render(renderer), /MAT_RANGE/);
    assert.equal(game.diagnostics.at(-1).objectId, game.id(hidden));
    scene.remove(hidden);
    owner.branches = [];
    owner.nodes = [scene, mesh];
    game.render(renderer);
    assert.deepEqual(enrolled, [false, true, true, false]);
    assert.ok(plans[0]);
    assert.equal(plans[1], plans[0]);
    assert.equal(plans[2], plans[0]);
    assert.notEqual(plans[3], plans[0]);

    // A custom traversal temporarily supersedes the native slot order.
    // The old bindings must be discarded even if the owner stays alive.
    mesh.traverse = function (visit) { visit(this); };
    game.render(renderer);
    delete mesh.traverse;
    game.render(renderer);
    assert.deepEqual(enrolled.slice(-2), [true, false]);
    assert.notEqual(plans.at(-1), plans[3]);

    // A getter retires the current order mid-batch. Its provisional issue
    // must not leak, and the newly attached material must fail this draw.
    const added = new THREE.Mesh(mesh.geometry, new THREE.MeshStandardMaterial({ roughness: 2 }));
    const current = mesh.material;
    Object.defineProperty(mesh, 'material', {
      configurable: true,
      get() {
        Object.defineProperty(mesh, 'material', { value: current, writable: true });
        scene.add(added);
        owner.nodes = null;
        return { opacity: 3 };
      },
    });
    const before = game.diagnostics.length;
    assert.throws(() => game.render(renderer), /MAT_RANGE/);
    assert.equal(game.diagnostics.length, before + 1);
    assert.equal(game.diagnostics.at(-1).objectId, game.id(added));
    assert.equal(game.diagnostics.at(-1).evidence.property, 'roughness');
  } finally {
    delete globalThis.__tideHost.materialPreflight;
    game.dispose();
  }
  assert.throws(() => game.id(mesh), /disposed/);
});
