import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import test from 'node:test';
import { Scene, PerspectiveCamera } from '../../target/tide3d-three/index.js';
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
const { Game, levels: levelsSystem, Goals } = await import('./index.js');
hook.deregister();
globalThis.__tideAgent = true;
globalThis.__tideHost = { createSimulation: () => new Simulation() };

function memory() {
  const slots = new Map();
  return {
    getItem: (key) => slots.get(key),
    setItem: (key, value) => slots.set(key, value),
  };
}

function create(storage, saveKey = 'dock') {
  const game = new Game({
    systems: [levelsSystem],
    progress: new Goals(),
    scene: new Scene(),
    camera: new PerspectiveCamera(),
    storage,
    saveKey,
  });
  game.progress.add('cells', { target: 3 }).add('gate');
  return game;
}

test('loadOr detaches defaults and restored data, never writing a missing slot', () => {
  const storage = memory();
  const game = create(storage);
  const initial = { bag: ['key'] };
  const state = game.loadOr(initial);
  state.bag.push('lamp');
  assert.deepEqual(initial.bag, ['key']);
  assert.equal(game.load(), undefined);
  game.progress.advance('cells');
  game.save(state);
  const restored = create(storage);
  const copy = restored.loadOr(initial);
  assert.deepEqual(copy, state);
  assert.equal(restored.progress.get('cells'), 1);
  copy.bag.pop();
  assert.deepEqual(restored.loadOr(initial), state);
  for (const value of [false, 0, '']) {
    game.save(value);
    assert.equal(restored.loadOr('default'), value);
  }
  game.progress.advance('gate');
  game.save(null);
  assert.equal(restored.load(), null);
  const fallback = restored.loadOr(initial);
  assert.deepEqual(fallback, initial);
  assert.notEqual(fallback.bag, initial.bag);
  assert.equal(restored.progress.complete('gate'), true);
});

test('restart replaces one slot and drops all room snapshots without rewinding', () => {
  const storage = memory();
  const game = create(storage);
  const other = create(storage, 'other');
  other.save('keep');
  let guard;
  for (const room of ['dock', 'hill']) {
    game.levels.add(room, (level) => {
      const actor = (guard = { hp: 10 });
      level.persist('guard', {
        save: () => actor.hp,
        restore: (value) => {
          actor.hp = value;
        },
      });
    });
  }
  game.levels.go('dock');
  guard.hp = 2;
  game.levels.go('hill');
  guard.hp = 3;
  game.progress.advance('gate');
  game.progress.advance('cells', 2);
  assert.deepEqual(game.save('old').levels, { dock: { guard: 2 }, hill: { guard: 3 } });
  game.start().step();
  const initial = { bag: ['key'] };
  // Resetting must not try to serialize a discarded live component.
  guard.hp = NaN;
  const state = game.restart(initial);
  assert.deepEqual(state, initial);
  assert.equal(game.tick, 1);
  assert.equal(game.levels.current, 'hill');
  assert.ok(Number.isNaN(guard.hp));
  assert.deepEqual(game.progress.snapshot(), { cells: 0, gate: 0 });
  state.bag.pop();
  assert.deepEqual(initial.bag, ['key']);
  assert.deepEqual(create(storage).load(), initial);
  assert.equal(other.load(), 'keep');
  const empty = { version: 2, progress: { cells: 0, gate: 0 }, data: initial };
  assert.deepEqual(JSON.parse(storage.getItem('dock')), empty);
  assert.deepEqual(game.save(initial), empty);
  for (const room of ['dock', 'hill']) {
    game.levels.go(room);
    assert.equal(guard.hp, 10);
  }
  game.step();
  assert.equal(game.tick, 2);
  assert.equal(game.progress.advance('cells', 5), 3);
});

test('invalid JSON and failed writes leave counters, storage and live level capture intact', () => {
  const storage = memory();
  const game = create(storage);
  let hp = 1;
  game.levels.add('dock', (level) => level.persist('guard', { save: () => hp, restore() {} }));
  game.levels.go('dock');
  game.progress.advance('gate');
  const saved = game.save('old');
  game.progress.advance('cells');
  const cycle = {};
  cycle.self = cycle;
  for (const value of [undefined, NaN, Infinity, 1n, new Date(), { bad: () => {} }, cycle]) {
    assert.throws(() => game.restart(value), TypeError);
    assert.throws(() => game.loadOr(value), TypeError);
  }
  const write = storage.setItem;
  storage.setItem = () => {
    // Only a state accepted by the live source may reach storage.
    assert.deepEqual(game.progress.snapshot(), { cells: 0, gate: 0 });
    throw Error('quota');
  };
  assert.throws(() => game.restart('new'), /quota/);
  assert.deepEqual(JSON.parse(storage.getItem('dock')), saved);
  assert.deepEqual(game.progress.snapshot(), { cells: 1, gate: 1 });
  storage.setItem = write;
  hp = 2;
  assert.equal(game.save('old').levels.dock.guard, 2);
  storage.setItem('dock', '{');
  assert.throws(() => game.loadOr('default'), SyntaxError);
  assert.deepEqual(game.progress.snapshot(), { cells: 1, gate: 1 });
});

test('restart without storage resets live progress and returns detached JSON', () => {
  const game = create();
  game.progress.advance('cells');
  const initial = { bag: [] };
  game.restart(initial).bag.push('key');
  assert.deepEqual(initial.bag, []);
  assert.equal(game.progress.get('cells'), 0);
  assert.equal(game.load(), undefined);
  assert.equal(game.loadOr(false), false);
});

test('restart inside a level builder fails before writing and keeps the previous level live', () => {
  const storage = memory();
  const write = storage.setItem;
  let writes = 0;
  storage.setItem = (key, value) => {
    writes++;
    write(key, value);
  };
  const game = create(storage);
  let hp = 2;
  game.levels.add('dock', (level) => level.persist('guard', { save: () => hp, restore() {} }));
  game.levels.add('hill', () => game.restart('new'));
  game.levels.go('dock');
  game.progress.advance('gate');
  const saved = game.save('old');

  assert.throws(() => game.levels.go('hill'), /restart.*level transition/);
  assert.equal(writes, 1);
  assert.deepEqual(JSON.parse(storage.getItem('dock')), saved);
  assert.equal(game.levels.current, 'dock');
  assert.equal(game.progress.get('gate'), 1);
  hp = 3;
  assert.equal(game.save('old').levels.dock.guard, 3);
  assert.equal(game.restart('new'), 'new');
  assert.equal(game.save('new').levels, undefined);
});

test('restart is also rejected during level cleanup and allowed once clear returns', () => {
  const game = create();
  game.levels.add('dock', (level) => {
    level.onLeave(() => assert.throws(() => game.restart('new'), /restart.*level transition/));
  });
  game.levels.go('dock');
  game.progress.advance('gate');
  game.levels.clear();
  assert.equal(game.progress.get('gate'), 1);
  assert.equal(game.restart('new'), 'new');
  assert.equal(game.progress.get('gate'), 0);
});

test('restore cannot mix saved quests with a level captured before a transition', () => {
  const storage = memory();
  const game = create(storage);
  let hp = 10;
  game.levels.add('dock', (level) => {
    level.persist('guard', { save: () => hp, restore: (value) => (hp = value) });
    level.onLeave(() => {
      assert.throws(() => game.loadOr('fresh'), /loadOr.*level transition/);
      assert.throws(() => game.load(), /load.*level transition/);
    });
  });
  game.levels.go('dock');
  game.progress.advance('cells');
  const checkpoint = game.save('saved');
  hp = 2;
  game.progress.advance('cells');
  game.levels.add('hill', () => game.loadOr('fresh'));
  game.levels.add('lake', () => game.load(checkpoint));
  assert.throws(() => game.levels.go('hill'), /loadOr.*level transition/);
  assert.throws(() => game.levels.go('lake'), /load.*level transition/);
  assert.equal(game.progress.get('cells'), 2);
  assert.equal(game.levels.current, 'dock');
  game.levels.clear();
  assert.equal(game.progress.get('cells'), 2);
  assert.equal(game.loadOr('fresh'), 'saved');
  game.levels.go('dock');
  assert.equal(hp, 10);
  assert.equal(game.progress.get('cells'), 1);
});

test('a component cannot replace the level or recursively capture while it is saving', () => {
  const game = create(memory());
  let callback;
  game.levels.add('old', (level) => {
    level.persist('model', { save: () => callback(), restore() {} });
  });
  game.levels.add('new', () => game.save('during build'));
  game.levels.go('old');
  callback = () => game.levels.clear();
  assert.throws(() => game.save(), /Nested checkpoint/);
  assert.equal(game.levels.current, 'old');
  callback = () => game.save();
  assert.throws(() => game.save(), /Nested checkpoint/);
  callback = () => 42;
  assert.throws(() => game.levels.go('new'), /save.*level transition/);
  assert.equal(game.save().levels.old.model, 42);
});
