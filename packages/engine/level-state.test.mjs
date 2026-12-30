// Public Game and Level API. State transfer does not need a renderer or simulation.
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test from 'node:test';
import { Scene, PerspectiveCamera } from '../../target/tide3d-three/index.js';

const hooks = registerHooks({
  resolve(name, context, next) {
    if (name !== '@tide3d/three') return next(name, context);
    return {
      url: new URL('../../target/tide3d-three/index.js', import.meta.url).href,
      shortCircuit: true,
    };
  },
});
const { Game, levels: levelsSystem, Goals } = await import('./index.js');
hooks.deregister();

function create(storage) {
  const game = new Game({
    systems: [levelsSystem],
    progress: new Goals(),
    scene: new Scene(),
    camera: new PerspectiveCamera(),
    storage,
  });
  game.progress.add('gate');
  return game;
}

function connect(level, state) {
  level.persist('npc:guard', {
    save: () => state,
    restore: (snapshot) => Object.assign(state, snapshot),
  });
}

test('component state follows save/load across game instances and preserves custom game data', () => {
  const store = new Map();
  const storage = { getItem: (k) => store.get(k), setItem: (k, v) => store.set(k, v) };
  const first = create(storage);
  const values = { hp: 4, point: [4, 3], stage: 'escort' };
  first.levels.add('port', (level) => connect(level, values));
  first.levels.go('port');
  first.progress.advance('gate');
  const saved = first.save({ items: ['lamp'] });
  assert.deepEqual(saved.levels.port['npc:guard'], values);
  values.point[0] = 100;
  assert.equal(saved.levels.port['npc:guard'].point[0], 4);
  saved.levels.port['npc:guard'].hp = 99;

  const second = create(storage);
  const restored = {};
  assert.deepEqual(second.load(), { items: ['lamp'] });
  second.levels.add('port', (level) => connect(level, restored));
  second.levels.go('port');
  assert.equal(second.progress.get('gate'), 1);
  assert.deepEqual(restored, { hp: 4, point: [4, 3], stage: 'escort' });
});

test('same ID in different rooms, re-entry, clear and pre-disposal capture are independent', () => {
  const game = create();
  let guard;
  for (const room of ['port', 'grove'])
    game.levels.add(room, (level) => {
      const state = (guard = { count: 0, point: [1, 3] });
      connect(level, state);
      level.onLeave(() => {
        state.point[0] = -999;
      });
    });
  for (let i = 0; i < 100; i++) {
    game.levels.go('port');
    assert.equal(guard.count, i);
    assert.equal(guard.point[0], 1);
    guard.count++;
    game.levels.go('grove');
    assert.equal(guard.count, i * 2);
    guard.count += 2;
  }
  game.levels.go('grove');
  assert.equal(guard.count, 200);
  game.levels.clear();
  assert.equal(game.save().levels.port['npc:guard'].count, 100);
  game.levels.go('port');
  assert.equal(guard.count, 100);
});

test('R and explicit load supersede an active room, including a save before go', () => {
  const game = create();
  const empty = { version: 2, progress: { gate: 0 }, data: null };
  assert.deepEqual(game.save(), empty);
  let state;
  game.levels.add('port', (level) => connect(level, (state = { hp: 10 })));
  game.levels.go('port');
  state.hp = 3;
  const wounded = game.save();
  state.hp = 1;
  game.load(wounded);
  wounded.levels.port['npc:guard'].hp = 9;
  assert.equal(game.save().levels.port['npc:guard'].hp, 3);
  game.levels.go('port');
  assert.equal(state.hp, 3);
  game.load(empty);
  assert.deepEqual(game.save(), empty);
  game.levels.go('port');
  assert.equal(state.hp, 10);
});

test('failed restore may mutate its detached copy, never the preceding level or checkpoint', () => {
  const game = create();
  const live = { hp: 4 };
  game.levels.add('port', (level) => connect(level, live));
  let fail = true;
  game.levels.add('tower', (level) => {
    level.persist('door', {
      save: () => ({ locks: [1] }),
      restore: (data) => {
        assert.deepEqual(data, { locks: [1] });
        data.locks.pop();
        if (fail) throw Error('missing model');
      },
    });
  });
  game.load({
    version: 2,
    progress: { gate: 1 },
    data: null,
    levels: { tower: { door: { locks: [1] } } },
  });
  game.levels.go('port');
  assert.throws(() => game.levels.go('tower'), /missing model/);
  assert.equal(game.levels.current, 'port');
  live.hp = 8;
  assert.equal(game.save().levels.port['npc:guard'].hp, 8);
  fail = false;
  game.levels.go('tower');
  assert.equal(game.save().levels.port['npc:guard'].hp, 8);
});

test('invalid state is rejected before replacing counters, the active room or durable save', () => {
  const store = new Map();
  const game = create({ getItem: (k) => store.get(k), setItem: (k, v) => store.set(k, v) });
  let value = 1;
  game.levels.add('port', (level) => level.persist('guard', { save: () => value, restore() {} }));
  game.levels.add('road', () => {});
  game.levels.go('port');
  game.progress.advance('gate');
  const saved = game.save();
  for (const levels of [[], null, 2, { room: [] }, { room: null }, { room: { ' ': 2 } }]) {
    assert.throws(() => game.load({ ...saved, progress: { gate: 0 }, levels }));
    assert.equal(game.progress.get('gate'), 1);
  }
  for (value of [Infinity, new Date(), undefined, Promise.resolve(1), { nested: () => {} }]) {
    assert.throws(() => game.save(), TypeError);
    assert.throws(() => game.levels.go('road'), TypeError);
    assert.equal(game.levels.current, 'port');
    assert.deepEqual(JSON.parse(store.get('tide3d.save.v2')), saved);
  }
  value = 2;
  game.levels.go('road');
  assert.equal(game.save().levels.port.guard, 2);
});

test('persistent IDs are local, safe even as object keys, unique, and cannot be added after exit', () => {
  const game = create();
  const hooks = { save: () => false, restore: (v) => assert.equal(v, false) };
  let stale;
  game.levels.add('__proto__', (level) => {
    stale = level;
    level.persist('__proto__', hooks);
    assert.throws(() => level.persist('__proto__', hooks), /Duplicate persistent ID/);
    assert.throws(() => level.persist(' x ', hooks), TypeError);
    assert.throws(() => level.persist('x', {}), TypeError);
  });
  game.levels.go('__proto__');
  const saved = game.save();
  assert.equal(saved.levels.__proto__.__proto__, false);
  game.levels.clear();
  assert.throws(() => stale.persist('after', hooks), /Inactive/);
  game.load(saved);
  game.levels.go('__proto__');
});

test('only live rooms may mount a shared in-flight load, even across failed builds', async () => {
  const game = create();
  const { promise, resolve } = Promise.withResolvers();
  const mounted = [];
  const results = [];
  for (const name of ['port', 'broken', 'road']) {
    game.levels.add(name, (level) => {
      results.push(level.whenReady(promise, (value) => mounted.push([name, value])));
      if (name === 'broken') throw Error('bad component');
    });
  }
  game.levels.go('port');
  assert.throws(() => game.levels.go('broken'), /bad component/);
  game.levels.go('road');
  resolve(1);
  assert.deepEqual(await Promise.all(results), [false, false, true]);
  assert.deepEqual(mounted, [['road', 1]]);
});

test('active load and mount failures are reported, retired load failures are ignored', async () => {
  const game = create();
  let room;
  game.levels.add('port', (level) => {
    room = level;
  });
  game.levels.go('port');
  await assert.rejects(
    room.whenReady(Promise.reject(Error('load')), () => {}),
    /load/,
  );
  await assert.rejects(
    room.whenReady(42, () => {
      throw Error('attach');
    }),
    /attach/,
  );
  await assert.rejects(
    room.whenReady(42, async () => {}),
    /synchronous/,
  );
  const pending = room.whenReady(Promise.reject(Error('late')), () => {});
  game.levels.clear();
  assert.equal(await pending, false);
  assert.throws(() => room.whenReady(1, () => {}), /Inactive/);
});

test('inspectors are scoped, detached from mutable state and independent of checkpoints', () => {
  const game = create();
  const row = { depth: [5] };
  let stop;
  game.levels.add('sea', (level) => {
    stop = level.inspect('tick', () => row);
    assert.throws(() => level.inspect('tick', () => 12), /Duplicate/);
  });
  game.levels.add('port', () => {});
  game.levels.go('sea');
  const first = game.levels.gameplay();
  row.depth[0] = 7;
  assert.deepEqual(first.components, { tick: { depth: [5] } });
  assert.deepEqual(game.levels.gameplay().components.tick, row);
  assert.equal(first.tick, undefined);
  stop();
  assert.equal(game.levels.gameplay().components, undefined);
  game.levels.go('sea');
  assert.deepEqual(game.levels.gameplay().components.tick, row);
  game.levels.go('port');
  assert.equal(game.levels.gameplay().components, undefined);
});
