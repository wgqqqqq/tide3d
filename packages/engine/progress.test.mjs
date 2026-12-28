import assert from 'node:assert/strict';
import test from 'node:test';
import { Progress } from './progress.js';

function game(options) {
  const progress = new Progress(options);
  progress.quests.add('collect', { target: 3 }).add('escape');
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
  const { quests } = game();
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
  assert.deepEqual(game().quests.snapshot(), { collect: 0, escape: 0 });
});

test('manual save and restore detach game data and counters in both directions', () => {
  const first = game();
  first.quests.advance('collect');
  const data = { inventory: ['key'], player: [1.5, 0, -4], door: false };
  const saved = first.save(data);
  first.quests.advance('collect');
  data.player[0] = 8;
  const second = game();
  const restored = second.load(saved);
  assert.deepEqual(restored.player, [1.5, 0, -4]);
  assert.equal(second.quests.get('collect'), 1);
  restored.inventory.push('torch');
  saved.quests.collect = 3;
  assert.deepEqual(saved.data.inventory, ['key']);
  assert.equal(second.quests.get('collect'), 1);
  assert.equal(first.quests.get('collect'), 2);
  assert.equal(second.load(), undefined);
  assert.equal(second.save().data, null);
});

test('optional storage uses isolated slots and explicit checkpoints take precedence', () => {
  const storage = memory();
  const first = game({ storage });
  assert.equal(first.load(), undefined);
  first.quests.advance('collect', 2);
  const checkpoint = first.save({ level: 4 });
  assert.deepEqual(JSON.parse(storage.getItem('tide3d.save')), checkpoint);
  const second = game({ storage, saveKey: 'slot-2' });
  assert.equal(second.load(), undefined);
  second.save(false);
  assert.deepEqual(second.load(checkpoint), { level: 4 });
  assert.equal(second.quests.get('collect'), 2);
  assert.equal(second.load(), false);
  assert.equal(second.quests.get('collect'), 0);
  assert.deepEqual(game({ storage }).load(), { level: 4 });
});

test('bad data never overwrites a prior save or partially resets active counters', () => {
  const storage = memory();
  const current = game({ storage });
  current.quests.advance('collect');
  const saved = current.save({ level: 3 });
  const cycle = {};
  cycle.other = cycle;
  for (const bad of [undefined, Infinity, NaN, 1n, () => {}, new Date(), new Map(), cycle]) {
    assert.throws(() => current.save({ bad }), TypeError);
    assert.deepEqual(JSON.parse(storage.getItem('tide3d.save')), saved);
  }
  for (const bad of [
    null,
    { ...saved, version: 2 },
    { version: 1, quests: {} },
    { ...saved, quests: { collect: 0 } },
    { ...saved, quests: { collect: 2, unknown: 1 } },
    { ...saved, quests: { collect: 2, escape: 2 } },
    { ...saved, quests: { collect: 2, escape: -1 } },
    { ...saved, quests: { collect: 2, escape: 0.5 } },
  ]) {
    assert.throws(() => current.load(bad));
    assert.deepEqual(current.quests.snapshot(), saved.quests);
  }
  for (const text of ['{', '{"version":1,"quests":{"collect":2,"escape":0},"data":1e999}']) {
    storage.setItem('tide3d.save', text);
    assert.throws(() => current.load());
    assert.deepEqual(current.quests.snapshot(), saved.quests);
  }
});
