// Object identity crosses real SceneState and Physics wire paths, while
// aliases and referential reachability remain local to their owning level.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import test from 'node:test';
import { Group, Scene, PerspectiveCamera } from '../../target/tide3d-three/index.js';
import { initSync, Simulation } from '../../target/tide3d-three/backend.js';

initSync({
  module: readFileSync(new URL('../../target/tide3d-three/backend_bg.wasm', import.meta.url)),
});
const hook = registerHooks({
  resolve(name, context, next) {
    if (name !== '@tide3d/three') return next(name, context);
    return {
      url: new URL('../../target/tide3d-three/index.js', import.meta.url).href,
      shortCircuit: true,
    };
  },
});
const { SceneIdentity } = await import('./identity.js');
const { PhysicsBridge } = await import('./physics.js');
const { Levels } = await import('./levels.js');
const { Game, physics: physicsSystem, levels: levelsSystem } = await import('./index.js');
hook.deregister();
globalThis.__tideAgent = true;
globalThis.__tideHost = { createSimulation: () => new Simulation() };

const dynamic = { type: 'dynamic', size: [1, 1, 1] };

test('unknown lookups are inert and each scene registry has a bounded lifetime', () => {
  const first = new SceneIdentity();
  const second = new SceneIdentity();
  const resource = Object.freeze({});
  const node = new Group();
  assert.equal(first.get(node), undefined);
  assert.throws(() => first.id(null), TypeError);
  assert.equal(first.id(resource), 1);
  assert.equal(first.id(node), 2);
  assert.equal(second.id(node), 1);
  assert.equal(first.id(resource), 1);
  first.dispose();
  first.dispose();
  assert.throws(() => first.get(node), /disposed/);
  assert.throws(() => first.id(node), /disposed/);
  assert.throws(() => first.read(new Scene(), 0, {}), /disposed/);
  assert.equal(second.get(node), 1);
});

test('inspection copies private matrices without exposing them and tracks later public edits', () => {
  const identity = new SceneIdentity();
  const scene = new Scene();
  const node = new Group();
  scene.add(node);
  node.matrixAutoUpdate = false;
  node.matrix.makeTranslation(2, 0, 0);
  const matrix = node.matrix;
  matrix.__tideMatrixStorage = matrix.elements;
  let exposures = 0;
  Object.defineProperty(matrix, 'elements', {
    configurable: true,
    get() {
      exposures++;
      const value = this.__tideMatrixStorage;
      this.__tideMatrixStorage = null;
      Object.defineProperty(this, 'elements', { value });
      return value;
    },
  });
  const sim = new Simulation();
  try {
    const first = identity.read(scene, 1, sim);
    const id = identity.get(node);
    assert.equal(first.position(id).x, 2);
    assert.equal(identity.read(scene, 2, sim).sceneSync.upserts, 0);
    matrix.__tideMatrixStorage[12] = 3;
    const second = identity.read(scene, 3, sim);
    assert.deepEqual(second.sceneSync.changes.updated, [id]);
    assert.equal(second.position(id).x, 3);
    assert.equal(first.position(id).x, 2);
    assert.equal(exposures, 0);
    matrix.elements[12] = 4;
    assert.equal(exposures, 1);
    assert.equal(identity.read(scene, 4, sim).position(id).x, 4);
  } finally {
    sim.free();
    identity.dispose();
  }
});

test('name, UUID, parent and stage do not control registry identity', () => {
  const scene = new Scene();
  const identity = new SceneIdentity();
  const levels = new Levels({ scene }, undefined, identity);
  const a = new Group(),
    b = new Group();
  a.name = b.name = 'same';
  b.uuid = a.uuid;
  let original;
  levels.add('a', (level) => {
    level.register('agent', a, ['one', 'one']);
    original = identity.get(a);
    level.use('alias', (scope) => scope.register('friend', a, ['one', 'two']));
    level.add(a);
    assert.equal(level.find(original), a);
    assert.deepEqual(level.query('one'), [a]);
    level.remove('alias');
    assert.deepEqual(level.query('one'), [a]);
    assert.deepEqual(level.query('two'), []);
    assert.equal(level.find(original), a);
  });
  levels.go('a');
  levels.add('failed', (level) => {
    level.use('candidate', (scope) => scope.register('agent', b, ['one']));
    assert.equal(level.find(identity.get(b)), b);
    assert.equal(level.find(original), undefined);
    assert.equal(levels.find(identity.get(b)), undefined);
    assert.equal(levels.find(original), a);
    throw Error('reject candidate');
  });
  assert.throws(() => levels.go('failed'), /reject candidate/);
  levels.add('b', (level) => {
    level.register('agent', b, ['one']);
    level.add(b);
  });
  levels.go('b');
  assert.notEqual(original, identity.get(b));
  assert.equal(levels.find('agent'), b);
  assert.equal(levels.find(original), undefined);
  assert.deepEqual(levels.query('one'), [b]);
  levels.clear();
  assert.equal(levels.find(identity.get(b)), undefined);
  levels.go('a');
  assert.equal(levels.find(original), a);
});

test('teardown retires published and pending handles without closing the shared registry', () => {
  const identity = new SceneIdentity();
  const world = new PhysicsBridge({ identity, gravity: 0, hz: 60 });
  const sim = new Simulation();
  const a = new Group(),
    b = new Group();
  const published = world.api.attach(a, dynamic);
  world.submit(sim, 0);
  const pending = world.api.character(b);
  pending.walk([1, 0]);
  assert.equal(world.api.get(identity.id(a)), published);
  assert.equal(world.api.get(identity.id(b)), pending);
  world.dispose();
  world.dispose();
  assert.equal(world.api.size, 0);
  assert.throws(() => world.api.get(a), /disposed/);
  assert.throws(() => world.api.attach(a, dynamic), /disposed/);
  assert.throws(() => world.api.raycast([0, 0, 0], [1, 0, 0]), /disposed/);
  assert.throws(() => world.submit(sim, 1), /disposed/);
  assert.throws(() => published.move(1, 0), /TIDE_STALE_HANDLE/);
  assert.throws(() => pending.jump(), /TIDE_STALE_HANDLE/);
  assert.throws(() => published.worldPosition, /TIDE_STALE_HANDLE/);
  const next = new PhysicsBridge({ identity, gravity: 0, hz: 60 });
  assert.equal(next.api.attach(a, dynamic).id, published.id);
  assert.equal(next.api.attach(b, dynamic).id, pending.id);
  assert.throws(() => pending.destroy(), /TIDE_STALE_HANDLE/);
  next.dispose();
  sim.free();
});

test('Rust scene rows, aliases, events and physics use one game ID across slot reuse', () => {
  const game = new Game({
    scene: new Scene(),
    camera: new PerspectiveCamera(),
    gravity: 0,
    systems: [physicsSystem, levelsSystem],
  });
  const a = new Group(),
    b = new Group();
  let first, second, level;
  game.id(Object.freeze({}));
  game.levels.add('room', (current) => {
    level = current;
    current.use('active', (scope) => {
      scope.add(scope.register('agent', a, ['moving']));
      first = scope.body(a, dynamic);
    });
    const sensor = current.register('sensor', new Group());
    current.add(sensor);
    current.body(sensor, { type: 'sensor', size: [3, 3, 3] });
  });
  game.levels.go('room');
  game.start();
  game.step();
  const { events, scene } = game.snapshot();
  const event = events.find((e) => e.type === 'sensorEnter');
  const row = scene.find((item) => item.gameIds?.includes('agent'));
  assert.equal(game.id(a), row.id);
  assert.equal(first.id, row.id);
  assert.notEqual(first.id, row.body.slot);
  assert.equal(event.a, row.id);
  assert.equal(game.find(event.a), a);
  assert.equal(game.physics.get(event.a), first);
  assert.equal(game.physics.get(event.b).object, game.find('sensor'));
  assert.equal(game.physics.get(row.id), first);
  level.remove('active');
  level.use('active', (scope) => {
    scope.add(scope.register('agent', b, ['moving']));
    second = scope.body(b, dynamic);
  });
  assert.equal(game.find(row.id), undefined);
  assert.equal(game.physics.get(row.id), undefined);
  game.step();
  const after = game.snapshot();
  const next = after.scene.find((node) => node.gameIds?.includes('agent'));
  assert.notEqual(next.id, row.id);
  assert.equal(next.id, second.id);
  assert.equal(next.body.slot, row.body.slot);
  assert.equal(next.body.generation, row.body.generation + 1);
  assert.deepEqual(after.sceneSync.changes.removed, [row.id]);
  assert.deepEqual(after.sceneSync.changes.added, [next.id]);
  assert.throws(() => first.destroy(), /TIDE_STALE_HANDLE/);
  assert.equal(game.physics.get(next.id), second);
  b.removeFromParent();
  assert.throws(() => game.worldPosition(b), /TIDE_SCENE_ID/);
  assert.equal(game.find(next.id), b);
  assert.equal(game.physics.get(next.id), second);
  level.add(b);
  assert.deepEqual(game.snapshot().sceneSync.changes.added, [next.id]);
  game.dispose();
});
