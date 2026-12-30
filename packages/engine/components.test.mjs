// Real public SDK and Rust/Wasm. No DOM, rendering or mocked simulation.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import test from 'node:test';
import { Group, PerspectiveCamera, Scene } from '../../target/tide3d-three/index.js';
import { initSync, Simulation } from '../../target/tide3d-three/backend.js';

initSync({
  module: readFileSync(new URL('../../target/tide3d-three/backend_bg.wasm', import.meta.url)),
});
const loader = registerHooks({
  resolve(name, context, next) {
    if (name !== '@tide3d/three') return next(name, context);
    const url = new URL('../../target/tide3d-three/index.js', import.meta.url).href;
    return { url, shortCircuit: true };
  },
});
const core = await import('@tide3d/engine');
const kits = await import('@tide3d/engine/kits');
const {
  Game, physics: physicsSystem, levels: levelsSystem, ui: uiSystem,
  audio: audioSystem, models: modelsSystem, NavGrid, addNPC, getNPC,
} = core;
const { addSettlement, addClock, addBuildSite } = kits;
const { sceneScope } = await import('./lifecycle.js');
loader.deregister();
globalThis.__tideAgent = true;
globalThis.__tideHost = { createSimulation: () => new Simulation() };

test('public core and kit exports are disjoint', () => {
  assert.deepEqual(Object.keys(kits).filter((key) => key in core), []);
  for (const key of ['Game', 'GpuKernel', 'Inventory', 'Goals', 'levels', 'physics', 'ui', 'hud', 'models', 'audio'])
    assert.ok(key in core, key);
  for (const key of ['addTrade', 'addLogistics', 'addSettlement', 'RPG', 'huntQuest', 'RoadNetwork', 'GpuNetworkFlow'])
    assert.ok(key in kits, key);
});

function world(saved) {
  const game = new Game({
    systems: [physicsSystem, levelsSystem, uiSystem, audioSystem, modelsSystem],
    scene: new Scene(),
    camera: new PerspectiveCamera(),
    gravity: 0,
  }).start();
  if (saved) game.load({ version: 2, data: null, levels: { lab: saved } });
  let level;
  game.levels
    .add('lab', (l) => {
      level = l;
    })
    .go('lab');
  return { game, level };
}

test('removal in a tick cancels the remaining callbacks, not a new instance sharing the ID', () => {
  const { game, level } = world();
  const events = [];
  const model = new Group();
  const tags = ['moving', 'moving'];
  let old, current;
  level.use('rotor', (scope) => {
    old = scope;
    scope.actor(scope.register('part', model, tags));
    tags.push('mutated');
    scope.body(model, { type: 'dynamic', size: [1, 1, 1] });
    scope.onInput('start', () => events.push('on'));
    scope.onRelease('start', () => assert.fail('retired'));
    scope.onTick(() => {
      assert.equal(level.remove('rotor'), true);
      assert.equal(level.remove('rotor'), false);
      assert.equal(game.physics.get(model), undefined);
      assert.deepEqual(game.query('moving'), []);
      assert.equal(model.parent, null);
      current = level.use('rotor', (replacement) => {
        replacement.actor(replacement.register('part', model, ['moving']));
        const body = replacement.body(model, { type: 'dynamic', size: [1, 1, 1] });
        replacement.onTick(() => events.push('new'));
        replacement.afterPhysics(() => events.push('after'));
        replacement.onRelease('start', () => events.push('off'));
        return body;
      });
    });
    scope.onTick(() => assert.fail('retired tick'));
    scope.afterPhysics(() => assert.fail('retired after'));
    scope.onReady(() => assert.fail('retired ready'));
  });
  game.step([{ action: 'start', pressed: true }]);
  assert.deepEqual(events, ['on']);
  old.dispose();
  assert.throws(() => old.onTick(() => {}), /Inactive/);
  assert.throws(() => old.register('foreign', new Group()), /Inactive/);
  const borrowed = { dispose() {} };
  assert.throws(() => old.own(borrowed), /Inactive/);
  assert.equal(level.own(borrowed), borrowed);
  assert.equal(game.physics.get(model), current);
  game.step([{ action: 'start', pressed: false }]);
  assert.deepEqual(events, ['on', 'off', 'new', 'after']);
  assert.deepEqual(game.query('moving'), [model]);
  game.levels.clear();
  assert.equal(model.parent, null);
  assert.equal(game.physics.get(model), undefined);
  assert.throws(() => level.remove('rotor'), /Inactive/);
});

test('a failed restore is retryable, explicit removal forgets the row even during pending loads', async () => {
  const { game, level } = world({ a: { value: 9 }, b: 77 });
  const pending = level.whenReady(Promise.resolve(), () => {});
  const freed = [];
  assert.throws(
    () =>
      level.use('a', (scope) => {
        scope.own({ dispose: () => freed.push(1) });
        scope.onLeave(() => freed.push(2));
        scope.inspect(() => 'bad');
        scope.onTick(() => assert.fail('failed setup'));
        scope.persist({
          save: () => 0,
          restore: (v) => {
            v.value = 0;
            throw Error('failed restore');
          },
        });
      }),
    /failed restore/,
  );
  assert.deepEqual(freed, [2, 1]);
  assert.equal(game.snapshot().components, undefined);
  const meter = (scope) => {
    const state = { value: 1 };
    scope.persist({ save: () => state, restore: (data) => Object.assign(state, data) });
    scope.inspect(() => state);
    scope.onTick(() => state.value++);
    return state;
  };
  const restored = level.use('a', meter);
  assert.equal(restored.value, 9);
  game.step();
  game.snapshot().components.a.value = 1000;
  assert.equal(restored.value, 10);
  assert.deepEqual(game.save().levels.lab, { a: { value: 10 }, b: 77 });
  level.remove('a');
  assert.deepEqual(game.save().levels.lab, { b: 77 });
  const fresh = level.use('a', meter);
  await pending;
  assert.equal(fresh.value, 1);
  game.step();
  assert.deepEqual(game.save().levels.lab, { a: { value: 2 } });
  assert.equal(restored.value, 10);
  game.levels.clear();
});

test('ID, observer, resource and writer conflicts have no partial side effects', () => {
  const { game, level } = world();
  const keep = level.inspect('sensor', () => 'original');
  const hooks = { save: () => 1, restore() {} };
  level.persist('save', hooks);
  assert.throws(
    () =>
      level.use('sensor', (scope) => {
        scope.persist(hooks);
        scope.inspect(() => 'conflicting');
      }),
    /Duplicate inspection/,
  );
  assert.throws(
    () =>
      level.use('save', (scope) => {
        scope.inspect(() => 'conflicting');
        scope.persist(hooks);
      }),
    /Duplicate persistent/,
  );
  assert.deepEqual(game.snapshot().components, { sensor: 'original' });
  assert.deepEqual(game.save().levels.lab, { save: 1 });
  keep();
  let releases = 0;
  const resource = level.own({ dispose: () => releases++ });
  assert.throws(() => level.use('sensor', (scope) => scope.own(resource)), /owner/);
  assert.equal(releases, 0);
  let mountCount = 0;
  const setup = (scope) => {
    mountCount++;
    scope.onLeave(() => {
      throw Error('teardown');
    });
    scope.inspect(() => 'new');
  };
  level.use('sensor', setup);
  assert.throws(() => level.use('sensor', setup), /Duplicate/);
  assert.equal(mountCount, 1);
  assert.throws(() => level.remove('sensor'), AggregateError);
  assert.equal(game.snapshot().components, undefined);
  assert.equal(
    level.use('sensor', () => 123),
    123,
  );
  game.levels.clear();
  assert.equal(releases, 1);
});

test('setup must be synchronous, aborted lifetimes cannot attach a late object', async () => {
  const { game, level } = world();
  let stale;
  assert.throws(
    () =>
      level.use('async', async (scope) => {
        stale = scope;
        scope.onTick(() => assert.fail('async'));
        await Promise.resolve();
        scope.register('too-late', new Group());
      }),
    /synchronous/,
  );
  await Promise.resolve();
  assert.equal(game.find('too-late'), undefined);
  assert.equal(
    level.use('async', () => 42),
    42,
  );
  stale.dispose();
  assert.equal(level.remove('async'), true);
  game.step();
  game.levels.clear();
});

test('simulation, patrol, zone and building bindings release independently on the same level', () => {
  const { game, level } = world();
  const grid = level.own(new NavGrid(3, 3));
  const node = new Group();
  const npc = addNPC(level, 'guide', node, { grid, patrol: [[2, 0]] });
  const clock = addClock(level, 'day');
  const model = addSettlement(level, 'plant', { population: 3 });
  const site = addBuildSite(level, 'works', {
    grid: 1,
    persist: true,
    pieces: { box: { model: new Group(), size: [1, 1, 1] } },
  });
  assert.ok(site.place('box', [0, 0]));
  const zone = level.zone('near', node, { center: [0, 0], radius: 2 });
  game.step();
  assert.ok(zone.inside);
  assert.equal(game.physics.overlapSphere([0, 0.5, 0], 0.1).length, 1);
  assert.equal(model.stats.tick, 1);
  assert.throws(() => addSettlement(level, 'plant'), /Duplicate/);
  for (const name of ['npc:guide', 'zone:near', 'settlement:plant', 'build:works'])
    assert.equal(level.remove(name), true);
  assert.equal(getNPC(node), undefined);
  assert.equal(game.find('guide'), undefined);
  assert.equal(game.find('works/1'), undefined);
  assert.equal(zone.inside, false);
  assert.throws(() => model.step(), /disposed/);
  assert.throws(() => site.place('box', [0, 0]), /disposed/);
  const next = addNPC(level, 'guide', node, { grid });
  assert.notEqual(next, npc);
  assert.equal(getNPC(node), next);
  game.step();
  assert.equal(game.physics.overlapSphere([0, 0.5, 0], 0.1).length, 0);
  assert.deepEqual(game.snapshot().clocks.day, clock.snapshot());
  assert.equal(game.snapshot().settlements, undefined);
  assert.deepEqual(Object.keys(game.save().levels.lab).sort(), ['clock:day', 'npc:guide']);
  game.levels.clear();
});

test('a failed resource disposer cannot strand other owners, subscriptions or registered objects', () => {
  const { game, level } = world();
  const node = new Group();
  const log = [];
  level.use('stage', (scope) => {
    scope.add(scope.register('fixture', node, ['lamp']));
    scope.onTick(() => assert.fail('retired'));
    scope.own({
      dispose() {
        log.push('first');
      },
    });
    scope.own({
      dispose() {
        log.push('middle');
        throw Error('release');
      },
    });
    scope.own({
      dispose() {
        log.push('last');
      },
    });
  });
  node.removeFromParent();
  assert.throws(() => level.use('other', (scope) => scope.add(node)), /unowned/);
  assert.throws(() => level.remove('stage'), AggregateError);
  assert.deepEqual(log, ['last', 'middle', 'first']);
  assert.deepEqual(game.query('lamp'), []);
  assert.equal(game.find('fixture'), undefined);
  level.use('stage', (scope) => scope.add(node));
  game.step();
  assert.equal(node.parent, level.root);
  game.levels.clear();
  assert.equal(node.parent, null);
  assert.equal(log.length, 3);
});

test('level, scene and component teardown report async callbacks and drain the stack', async () => {
  const { game, level } = world();
  const events = [];
  const exercise = (scope, finish) => {
    scope.onLeave(() => events.push('tail'));
    scope.onLeave(async () => {
      events.push('async');
      throw Error('reject');
    });
    scope.onLeave(() => {
      throw Error('sync');
    });
    scope.onLeave(() => Promise.resolve());
    scope.onLeave(() => ({
      then(resolve, reject) {
        events.push('observed');
        reject(Error('thenable'));
      },
    }));
    assert.throws(finish, (error) => {
      assert.ok(error instanceof AggregateError);
      assert.equal(error.errors.length, 4);
      const [thenable, resolved, sync, rejected] = error.errors;
      for (const issue of [thenable, resolved, rejected]) {
        assert.ok(issue instanceof TypeError);
        assert.match(issue.message, /synchronous cleanup/);
      }
      assert.equal(sync.message, 'sync');
      return true;
    });
  };
  const node = new Group();
  const scene = level[sceneScope]();
  scene.add(scene.register('fixture', node));
  exercise(scene, scene.dispose);
  scene.dispose();
  assert.equal(node.parent, null);
  assert.equal(game.find('fixture'), undefined);
  const part = level.use('part', (scope) => scope);
  exercise(part, () => level.remove('part'));
  assert.equal(level.remove('part'), false);
  exercise(level, () => game.levels.clear());
  assert.equal(level.root.parent, null);
  assert.deepEqual(events, ['async', 'tail', 'async', 'tail', 'async', 'tail']);
  // Let the promise rejection tracker and thenable assimilation run.
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(events.slice(6), ['observed', 'observed', 'observed']);
});

test('the same input callback has independent subscriptions within and across scopes', () => {
  const { game, level } = world();
  let hits = 0;
  const count = () => hits++;
  function listen(owner) {
    const off = owner.onInput('swap', count);
    owner.onRelease('swap', count);
    return off;
  }
  const press = () =>
    game.step([
      { action: 'swap', pressed: true },
      { action: 'swap', pressed: false },
    ]);
  const stop = listen(level);
  let duplicate;
  const stopA = level.use('a', (scope) => {
    duplicate = scope.onInput('swap', count);
    return listen(scope);
  });
  level.use('b', listen);
  press();
  assert.equal(hits, 7);
  duplicate();
  stop();
  press();
  assert.equal(hits, 12);
  level.remove('a');
  level.use('a', listen);
  stopA();
  duplicate();
  press();
  assert.equal(hits, 17);
  game.levels.clear();
  press();
  assert.equal(hits, 17);
});

test('a checkpoint cannot mix two generations of the same writer', () => {
  const { game, level } = world();
  level.use('writer', (scope) => {
    scope.persist({
      save() {
        scope.dispose();
        level.use('writer', (fresh) => fresh.persist({ save: () => 2, restore() {} }));
        return 1;
      },
      restore() {},
    });
  });
  assert.throws(() => game.save(), /bindings changed/);
  assert.deepEqual(game.save().levels.lab, { writer: 2 });
});
