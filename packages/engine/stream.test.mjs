import assert from 'node:assert/strict';
import test from 'node:test';
import { AssetStream } from './stream.js';

function deferred() {
  let resolve, reject;
  const promise = new Promise((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}
const level = () => ({
  own(slot) {
    return slot;
  },
});

test('overlapping requests share a load, pinned assets can exceed the budget and release once', async () => {
  const cache = new AssetStream({ budgetBytes: 0 });
  let loads = 0,
    drops = 0;
  const ref = cache.define(
    'tree',
    async () => ({
      id: ++loads,
      dispose() {
        drops++;
      },
    }),
    { bytes: 4 },
  );
  const [a, b] = await Promise.all([ref.acquire(), ref.acquire(), ref.preload()]);
  assert.equal(loads, 1);
  assert.equal(a.value, b.value);
  a.dispose();
  a.dispose();
  assert.equal(cache.stats.bytes, 4);
  cache.dispose();
  assert.equal(drops, 0);
  b.dispose();
  assert.equal(drops, 1);
  assert.equal(cache.stats.ready, 0);
  await assert.rejects(ref.acquire(), /closed/);
});

test('recently used parents keep a shared dependency live until last eviction', async () => {
  const cache = new AssetStream();
  const dropped = [];
  const add = (key, needs = []) =>
    cache.define(key, (file = '') => file + key, {
      bytes: 1,
      needs,
      dispose: (v) => dropped.push(v),
    });
  const file = add('file'),
    a = add('a', [file]),
    b = add('b', [file]);
  await a.preload();
  await b.preload();
  await a.preload();
  cache.budgetBytes = 2;
  assert.deepEqual(dropped, ['fileb']);
  assert.equal(cache.stats.pinned, 1);
  cache.budgetBytes = 0;
  assert.deepEqual(dropped, ['fileb', 'filea', 'file']);
});

test('failed sibling load unwinds late successes, then retries', async () => {
  const cache = new AssetStream({ budgetBytes: 0 });
  let attempts = 0,
    drops = 0;
  const slow = deferred();
  const a = cache.define('bad', () => {
    if (++attempts === 1) throw Error('bad');
    return 2;
  });
  const b = cache.define('slow', () => slow.promise, { bytes: 4, dispose: () => drops++ });
  const c = cache.define('total', (x, y) => x + y, { needs: [a, b], bytes: 1 });
  const failure = assert.rejects(c.preload(), /bad/);
  await Promise.resolve();
  await Promise.resolve();
  slow.resolve(3);
  await failure;
  assert.equal(drops, 1);
  assert.equal(cache.stats.pinned, 0);
  const success = await c.acquire();
  assert.equal(success.value, 5);
  success.dispose();
  assert.equal(cache.stats.ready, 0);
});

test('invalid keys, budgets and foreign dependencies cannot enter the graph', () => {
  const c = new AssetStream();
  const ref = c.define('a', () => 1);
  assert.throws(() => c.define('a', () => 2), /duplicate/);
  assert.throws(() => (c.budgetBytes = -1), /byte/);
  assert.throws(() => new AssetStream().define('x', () => 1, { needs: [ref] }), /dependency/);
  assert.throws(() => c.define('x', () => 1, { needs: [{ ...ref }] }), /dependency/);
});

test('shutdown while loading refuses a late lease and recycles its value', async () => {
  const c = new AssetStream();
  let dropped = 0;
  const started = deferred(),
    late = deferred();
  const pending = c
    .define('asset', () => {
      started.resolve();
      return late.promise;
    })
    .acquire();
  await started.promise;
  c.dispose();
  late.resolve({
    dispose() {
      dropped++;
    },
  });
  await assert.rejects(pending, /closed/);
  assert.equal(dropped, 1);
  assert.equal(c.stats.ready, 0);
});

test('superseded scenes do not spawn, spawn errors preserve previous scene, exit cancels requests', async () => {
  const c = new AssetStream({ budgetBytes: 0 }),
    slot = c.slot(level());
  const log = [];
  const model = (key) => ({
    spawn() {
      log.push(key);
      return {
        dispose() {
          log.push('-' + key);
        },
      };
    },
  });
  const delayed = deferred();
  const late = c.define('slow', () => delayed.promise, { bytes: 1 });
  const bad = c.define(
    'bad',
    () => ({
      spawn() {
        throw Error('conflict');
      },
    }),
    { bytes: 1 },
  );
  const next = c.define('next', () => model('new'), { bytes: 1 });
  const pending = slot.show(late);
  const live = await slot.show(next);
  delayed.resolve(model('late'));
  assert.equal(await pending, undefined);
  await assert.rejects(slot.show(bad), /conflict/);
  assert.equal(slot.current, live);
  assert.equal(await slot.show(next), live);
  const cancelled = slot.show(late);
  slot.dispose();
  assert.equal(await cancelled, undefined);
  assert.deepEqual(log, ['new', '-new']);
  assert.equal(c.stats.ready, 0);
});

test('disposer errors do not strand dependencies or other idle assets', async () => {
  const c = new AssetStream();
  const a = c.define('a', () => 0, { bytes: 1 });
  await c
    .define('b', () => 0, {
      needs: [a],
      bytes: 1,
      dispose() {
        throw Error('failed');
      },
    })
    .preload();
  await c.define('c', () => 1, { bytes: 1 }).preload();
  assert.throws(() => c.dispose(), /eviction/);
  assert.equal(c.stats.ready, 0);
});

test('a retired lease cannot read a replacement, and only the last user can trigger eviction', async () => {
  const stream = new AssetStream({ budgetBytes: 0 });
  let disposed = 0;
  const ref = stream.define('mesh', () => ({ dispose: () => disposed++ }), { bytes: 1 });
  const first = await ref.acquire();
  const peer = await ref.acquire();
  assert.equal(first.value, peer.value);
  first.dispose();
  assert.throws(() => first.value, /lease released/);
  assert.equal(disposed, 0);
  peer.dispose();
  assert.equal(disposed, 1);
  const next = await ref.acquire();
  first.dispose();
  assert.throws(() => first.value, /lease released/);
  assert.equal(disposed, 1);
  next.dispose();
  assert.equal(disposed, 2);
});

test('a borrowed alias pins its dependency and rejects a second owner of the same object', async () => {
  const stream = new AssetStream({ budgetBytes: 0 });
  let drops = 0;
  const value = { dispose: () => drops++ };
  const source = stream.define('source', () => value, { bytes: 2 });
  const borrowed = stream.define('alias', (x) => x, { needs: [source], borrowed: true, bytes: 1 });
  const duplicate = stream.define('other', () => value, { bytes: 1 });
  assert.throws(
    () => stream.define('bad', () => value, { borrowed: true, dispose() {} }),
    /borrowing/,
  );
  const lease = await borrowed.acquire();
  assert.equal(lease.value, value);
  await assert.rejects(duplicate.acquire(), /already has an owner/);
  assert.equal(stream.stats.pinned, 2);
  assert.equal(drops, 0);
  lease.dispose();
  assert.equal(drops, 1);
  assert.equal(stream.stats.bytes, 0);
});

test('clearing a slot from inside spawn rolls back the new instance and its lease', async () => {
  const stream = new AssetStream({ budgetBytes: 0 });
  const slot = stream.slot(level());
  const releases = [];
  const scene = stream.define(
    'door',
    () => ({
      spawn() {
        slot.clear();
        return {
          dispose() {
            releases.push('instance');
          },
        };
      },
      dispose() {
        releases.push('asset');
      },
    }),
    { bytes: 5 },
  );
  assert.equal(await slot.show(scene), undefined);
  assert.equal(slot.key, undefined);
  assert.equal(slot.current, undefined);
  assert.deepEqual(releases, ['instance', 'asset']);
  assert.equal(stream.stats.ready, 0);
});

test('one region owner unloads all cells even if a previous scene failed to retire', async () => {
  const stream = new AssetStream({ budgetBytes: 0 });
  let owned = 0;
  const region = stream.regions(
    {
      own(value) {
        owned++;
        return value;
      },
    },
    { radius: 2 },
  );
  const freed = [];
  for (const key of ['a', 'b']) {
    const ref = stream.define(
      key,
      () => ({
        spawn() {
          return {
            dispose() {
              if (key === 'a') throw Error('broken scene');
            },
          };
        },
        dispose() {
          freed.push(key);
        },
      }),
      { bytes: 3 },
    );
    region.add(ref, [0, 0]);
  }
  assert.equal(owned, 1);
  region.update([0, 0]);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(stream.stats.pinned, 2);
  assert.throws(() => region.dispose(), AggregateError);
  region.dispose();
  assert.deepEqual(freed, ['a', 'b']);
  assert.equal(stream.stats.bytes, 0);
});
