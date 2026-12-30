import { test } from 'node:test';
import assert from 'node:assert/strict';
import { streamCells } from './regions.js';

test('cell seeds survive negative coordinates, retirement, revisits and teleports', () => {
  const seen = new Map(),
    released = new Set();
  const cells = streamCells(
    16,
    1,
    (x, z, seed) => {
      const k = x + ',' + z;
      if (seen.has(k)) assert.equal(seen.get(k), seed);
      seen.set(k, seed);
      return { x, z };
    },
    (value) => {
      assert.ok(!released.has(value));
      released.add(value);
    },
    17,
  );
  cells.update(0, 0);
  cells.update(15.9, 15.9);
  assert.deepEqual(cells.stats, { live: 9, loaded: 9, retired: 0 });
  cells.update(-0.1, 15);
  assert.deepEqual(cells.stats, { live: 9, loaded: 12, retired: 3 });
  cells.update(1000, 1000);
  assert.equal(cells.stats.retired, 12);
  cells.update(0, 0);
  cells.dispose();
  cells.dispose();
  assert.deepEqual(cells.stats, { live: 0, loaded: 30, retired: 30 });
  assert.equal(released.size, 30);
  assert.throws(() => cells.update(0, 0), /closed/);
});
test('failed creation leaves the old cell set intact and can be retried', () => {
  const released = [];
  let fail = true;
  const cells = streamCells(
    1,
    1,
    (x, z) => {
      if (fail && x === 2 && z === 0) throw Error('failed');
      return [x, z];
    },
    (v) => released.push(v),
  );
  cells.update(0, 0);
  assert.throws(() => cells.update(1, 0), /failed/);
  assert.deepEqual(released, [[2, -1]]);
  assert.equal(cells.stats.live, 9);
  fail = false;
  cells.update(1, 0);
  assert.deepEqual(cells.stats, { live: 9, loaded: 13, retired: 4 });
  assert.throws(() => cells.update(0, Infinity), RangeError);
  cells.dispose();
});
test('release errors do not skip other cells or repeat successful releases', () => {
  let count = 0;
  const cells = streamCells(
    1,
    1,
    () => 0,
    () => {
      if (++count === 2) throw Error('dispose');
    },
  );
  cells.update(0, 0);
  assert.throws(() => cells.dispose(), AggregateError);
  cells.dispose();
  assert.equal(count, 9);
  assert.equal(cells.stats.live, 0);
});

test('generated cells cannot release another live cell on a duplicate creation', () => {
  const shared = {};
  const drops = [];
  const cells = streamCells(
    1,
    0,
    () => shared,
    (cell) => drops.push(cell),
  );
  cells.update(0, 0);
  assert.throws(() => cells.update(1, 0), /already has an owner/);
  assert.deepEqual(cells.stats, { live: 1, loaded: 1, retired: 0 });
  assert.deepEqual(drops, []);
  cells.dispose();
  assert.deepEqual(drops, [shared]);
});

test('a rejected async cell factory cannot put a promise in the live set', () => {
  const cells = streamCells(
    1,
    0,
    async () => {
      throw Error('bad cell');
    },
    () => assert.fail('No cell to release'),
  );
  assert.throws(() => cells.update(0, 0), /synchronous asset/);
  assert.deepEqual(cells.stats, { live: 0, loaded: 0, retired: 0 });
  cells.dispose();
});
