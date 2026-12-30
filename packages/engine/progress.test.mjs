import assert from 'node:assert/strict';
import test from 'node:test';
import { Goals } from './goals.js';
import { Progress } from './progress.js';

function game(options) {
  const progress = new Progress({ ...options, progress: new Goals() });
  progress.progress.add('collect', { target: 3 }).add('escape');
  return progress;
}

function memory() {
  const items = new Map();
  return {
    getItem: (key) => items.get(key) ?? null,
    setItem: (key, value) => items.set(key, value),
  };
}

test('independent objectives count to their target and reject invalid operations', () => {
  const { progress: quests } = game();
  assert.equal(quests.advance('collect', 2), 2);
  assert.equal(quests.complete('collect'), false);
  assert.equal(quests.advance('collect', 10), 3);
  assert.equal(quests.complete('collect'), true);
  assert.equal(quests.advance('collect'), 3);
  assert.equal(quests.complete('escape'), false);
  assert.equal(quests.advance('escape'), 1);
  assert.equal(quests.complete('escape'), true);
  assert.throws(() => quests.add('escape'));
  assert.throws(() => quests.add(' '));
  assert.throws(() => quests.get('missing'));
  for (const n of [-1, 0.5, NaN, Infinity, '2', Number.MAX_SAFE_INTEGER + 1]) {
    assert.throws(() => quests.advance('collect', n));
    assert.throws(() => quests.add('new', { target: n }));
  }
  assert.throws(() => quests.add('new', { target: 0 }));
  assert.deepEqual(quests.snapshot(), { collect: 3, escape: 1 });
  assert.deepEqual(game().progress.snapshot(), { collect: 0, escape: 0 });
});

test('manual save and restore detach game data and counters in both directions', () => {
  const first = game();
  first.progress.advance('collect');
  const data = { inventory: ['key'], player: [1.5, 0, -4], door: false };
  const saved = first.save(data);
  first.progress.advance('collect');
  data.player[0] = 8;
  const second = game();
  const restored = second.load(saved);
  assert.deepEqual(restored.player, [1.5, 0, -4]);
  assert.equal(second.progress.get('collect'), 1);
  restored.inventory.push('torch');
  saved.progress.collect = 3;
  assert.deepEqual(saved.data.inventory, ['key']);
  assert.equal(second.progress.get('collect'), 1);
  assert.equal(first.progress.get('collect'), 2);
  assert.equal(second.load(), undefined);
  assert.equal(second.save().data, null);
});

test('optional storage uses isolated slots and explicit checkpoints take precedence', () => {
  const storage = memory();
  const first = game({ storage });
  assert.equal(first.load(), undefined);
  first.progress.advance('collect', 2);
  const checkpoint = first.save({ level: 4 });
  assert.deepEqual(JSON.parse(storage.getItem('tide3d.save.v2')), checkpoint);
  const second = game({ storage, saveKey: 'slot-2' });
  assert.equal(second.load(), undefined);
  second.save(false);
  assert.deepEqual(second.load(checkpoint), { level: 4 });
  assert.equal(second.progress.get('collect'), 2);
  assert.equal(second.load(), false);
  assert.equal(second.progress.get('collect'), 0);
  assert.deepEqual(game({ storage }).load(), { level: 4 });
});

test('bad data never overwrites a prior save or partially resets active counters', () => {
  const storage = memory();
  const current = game({ storage });
  current.progress.advance('collect');
  const saved = current.save({ level: 3 });
  const cycle = {};
  cycle.other = cycle;
  for (const bad of [undefined, Infinity, NaN, 1n, () => {}, new Date(), new Map(), cycle]) {
    assert.throws(() => current.save({ bad }), TypeError);
    assert.deepEqual(JSON.parse(storage.getItem('tide3d.save.v2')), saved);
  }
  for (const bad of [
    null,
    { ...saved, version: 1 },
    { version: 2, progress: {} },
    { ...saved, progress: { collect: 0 } },
    { ...saved, progress: { collect: 2, unknown: 1 } },
    { ...saved, progress: { collect: 2, escape: 2 } },
    { ...saved, progress: { collect: 2, escape: -1 } },
    { ...saved, progress: { collect: 2, escape: 0.5 } },
  ]) {
    assert.throws(() => current.load(bad));
    assert.deepEqual(current.progress.snapshot(), saved.progress);
  }
  for (const text of ['{', '{"version":2,"progress":{"collect":2,"escape":0},"data":1e999}']) {
    storage.setItem('tide3d.save.v2', text);
    assert.throws(() => current.load());
    assert.deepEqual(current.progress.snapshot(), saved.progress);
  }
});

test('plain checkpoints need no quest package and refuse foreign progress', () => {
  const storage = memory();
  storage.setItem('tide3d.save', 'old save');
  const basic = new Progress({ storage });
  assert.equal(basic.load(), undefined);
  assert.equal(basic.progress, undefined);
  assert.deepEqual(basic.save('north'), { version: 2, data: 'north' });
  assert.equal(storage.getItem('tide3d.save'), 'old save');
  assert.throws(() => basic.load({ version: 1, data: null, quests: {} }));
  assert.throws(() => basic.load({ version: 2, data: null, quests: {} }));
  assert.throws(() => basic.load(game().save()));
  assert.throws(() => game().load(basic.save()));
  assert.equal(basic.restart(42), 42);
  assert.equal(basic.load(), 42);
});

test('game-wide progress can be an unrelated synchronous model', () => {
  let selected = 'blue';
  const model = {
    initial: () => 'red',
    snapshot: () => selected,
    restore: (v) => {
      selected = v;
    },
  };
  assert.throws(() => new Progress({ progress: {} }));
  const game = new Progress({ progress: model });
  const saved = game.save('notes');
  assert.equal(game.restart(null), null);
  assert.equal(selected, 'red');
  assert.equal(game.load(saved), 'notes');
  assert.equal(selected, 'blue');
});

test('a rejected progress replacement cannot poison storage or the active checkpoint', () => {
  const storage = memory();
  let value = { count: 4 };
  const progress = {
    initial: () => ({ count: -1 }),
    snapshot: () => value,
    restore(next) {
      value.count = next.count;
      if (value.count < 0) throw Error('negative count');
    },
  };
  const slot = new Progress({ storage, progress, saveKey: 'slot' });
  const saved = slot.save('before');
  assert.throws(() => slot.restart('after'), /negative count/);
  assert.deepEqual(JSON.parse(storage.getItem('slot')), saved);
  assert.deepEqual(value, saved.progress);
  assert.throws(() => slot.load({ ...saved, progress: { count: -2 } }), /negative count/);
  assert.deepEqual(value, saved.progress);
  assert.equal(slot.load(), 'before');
});

test('checkpoint operations have one synchronous writer, including storage callbacks', () => {
  const storage = memory();
  const slot = new Progress({ storage });
  const write = storage.setItem;
  storage.setItem = () => slot.load();
  assert.throws(() => slot.save(1), /Nested checkpoint/);
  storage.setItem = async () => { throw Error('unsupported store'); };
  assert.throws(() => slot.save(2), /synchronous/);
  storage.setItem = write;
  assert.equal(slot.save(3).data, 3);
  assert.equal(slot.load(), 3);
  const progress = { initial: () => 0, snapshot: async () => 1, restore() {} };
  assert.throws(() => new Progress({ progress }).save(4), /synchronous/);
});
