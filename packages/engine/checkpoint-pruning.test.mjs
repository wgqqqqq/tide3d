// Exercise checkpoint selection and late component registration without a renderer.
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
const { Game, levels: levelsSystem } = await import('./index.js');
const { physicsReady } = await import('./lifecycle.js');
hooks.deregister();

function create(levels) {
  const game = new Game({ systems: [levelsSystem], scene: new Scene(), camera: new PerspectiveCamera() });
  game.load({ version: 2, data: null, levels });
  return game;
}

function counter(level, id) {
  const state = { value: 0, restores: 0 };
  level.persist(id, {
    save: () => state.value,
    restore(value) {
      state.restores++;
      state.value = value;
    },
  });
  return state;
}

test('capture replaces only the active row, including an empty room', () => {
  const dormant = { old: 3 };
  const game = create({ room: { old: 2, live: 1 }, dormant });
  let live;
  game.levels.add('room', (level) => {
    live = counter(level, 'live');
    assert.throws(() => counter(level, 'live'), /Duplicate persistent ID/);
  });
  game.levels.add('dormant', () => {});
  game.levels.go('room');
  assert.deepEqual(live, { value: 1, restores: 1 });
  live.value++;
  const expected = { room: { live: 2 }, dormant };
  assert.deepEqual(game.save().levels, expected);
  game.levels.clear();
  assert.deepEqual(game.save().levels, expected);
  game.levels.go('dormant');
  assert.deepEqual(game.save().levels, { room: { live: 2 } });
  game.levels.clear();
  assert.deepEqual(game.save().levels, { room: { live: 2 } });
});

test('a room with no writers removes the last saved row without reviving stale keys', async () => {
  const game = create({ room: { removed: 1 } });
  let room;
  game.levels.add('room', (level) => {
    room = level;
  });
  game.levels.go('room');
  const saved = game.save();
  assert.deepEqual(saved, { version: 2, data: null });
  game.load(saved);
  game.levels.go('room');
  const pending = room.whenReady(1, () => {});
  assert.equal(game.save().levels, undefined);
  await pending;
  assert.deepEqual(counter(room, 'removed'), { value: 0, restores: 0 });
});

test('physics and asset mounts retain unclaimed keys until the last callback completes', async () => {
  const saved = { current: 1, physics: 2, asset: 3, retired: 4 };
  const game = create({ room: saved });
  const { promise, resolve } = Promise.withResolvers();
  let mounted, asset, physics;
  game.levels.add('room', (level) => {
    counter(level, 'current').value++;
    level.onReady(() => {
      physics = counter(level, 'physics');
      physics.value++;
    });
    mounted = level.whenReady(promise, () => {
      asset = counter(level, 'asset');
    });
  });
  game.levels.go('room');
  assert.deepEqual(game.save().levels.room, { ...saved, current: 2 });
  game.levels[physicsReady]();
  game.levels[physicsReady]();
  assert.deepEqual(physics, { value: 3, restores: 1 });
  assert.deepEqual(game.save().levels.room, { ...saved, current: 2, physics: 3 });
  resolve();
  assert.equal(await mounted, true);
  assert.deepEqual(asset, { value: 3, restores: 1 });
  assert.deepEqual(game.save().levels.room, { current: 2, physics: 3, asset: 3 });
});

test('leaving before deferred mounts keeps data without invoking retired callbacks', async () => {
  const rows = { room: { actor: 1 }, other: { light: 2 } };
  const game = create(rows);
  let result, actor;
  let first = true;
  game.levels.add('room', (level) => {
    if (first) {
      first = false;
      result = level.whenReady(1, () => assert.fail('retired mount'));
    } else {
      level.onReady(() => {
        actor = counter(level, 'actor');
      });
    }
  });
  game.levels.add('broken', () => {
    throw Error('bad build');
  });
  game.levels.go('room');
  assert.throws(() => game.levels.go('broken'), /bad build/);
  game.levels.clear();
  assert.equal(await result, false);
  assert.deepEqual(game.save().levels, rows);
  game.levels.go('room');
  assert.deepEqual(game.save().levels, rows);
  game.levels[physicsReady]();
  assert.deepEqual(actor, { value: 1, restores: 1 });
  assert.deepEqual(game.save().levels, rows);
});

test('save inside a mount sees the unclaimed row, even for the final callback', async () => {
  const rows = { room: { gate: 2, retired: 3 } };
  for (const kind of ['physics', 'asset']) {
    const game = create(rows);
    let pending;
    game.levels.add('room', (level) => {
      const mount = () => {
        assert.deepEqual(game.save().levels, rows);
        assert.deepEqual(counter(level, 'gate'), { value: 2, restores: 1 });
      };
      if (kind === 'physics') level.onReady(mount);
      else pending = level.whenReady(1, mount);
    });
    game.levels.go('room');
    game.levels[physicsReady]();
    await pending;
    assert.deepEqual(game.save().levels, { room: { gate: 2 } });
  }
});

test('failed mounts preserve unclaimed state for a later visit and cancelled hooks do not', async () => {
  const rows = { room: { gate: 2, retired: 3 } };
  for (const kind of ['resource', 'mount', 'physics']) {
    const game = create(rows);
    let pending, restored;
    let first = true;
    game.levels.add('room', (level) => {
      if (!first) {
        level.onReady(() => assert.fail('cancelled'))();
        restored = counter(level, 'gate');
        return;
      }
      first = false;
      function fail() {
        throw Error('unavailable');
      }
      if (kind === 'physics') level.onReady(fail);
      else {
        const resource = kind === 'resource' ? Promise.reject(Error('unavailable')) : 1;
        pending = level.whenReady(resource, fail);
      }
    });
    game.levels.go('room');
    if (pending) await assert.rejects(pending, /unavailable/);
    else assert.throws(() => game.levels[physicsReady](), /unavailable/);
    assert.deepEqual(game.save().levels, rows);
    game.levels.go('room');
    assert.deepEqual(restored, { value: 2, restores: 1 });
    assert.deepEqual(game.save().levels, { room: { gate: 2 } });
  }
});
