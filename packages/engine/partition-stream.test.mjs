import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';
import { initSync, Simulation } from '../../target/tide3d-three/backend.js';
import { streamPartition } from './partition-stream.js';
import { AssetStream } from './stream.js';

initSync({ module: await readFile(new URL('../../target/tide3d-three/backend_bg.wasm', import.meta.url)) });
globalThis.__tideHost = { createSimulation: () => new Simulation() };

function fixture(options) {
  const calls = [], retired = [], live = new Set();
  const grid = streamPartition({
    items: [-20, -10, 0, 10, 20].map((x) => ({ x, z: 0 })),
    cellSize: 10, far: 2,
    concurrency: 2, budgetBytes: 32, bytes: ({ detail }) => detail === 'near' ? 16 : 8,
    load(cell, request) {
      const job = { ...Promise.withResolvers(), cell, request, aborted: 0 };
      calls.push(job);
      request.onCancel(() => job.aborted++);
      job.done = () => job.resolve({ dispose: () => retired.push('data:' + cell.key) });
      return job.promise;
    },
    mount({ key, detail }) {
      const tag = key + '/' + detail;
      assert(!live.has(tag));
      live.add(tag);
      return {
        dispose() {
          retired.push(tag);
          assert(live.delete(tag));
        },
      };
    },
    ...options,
  });
  return { calls, retired, live, grid };
}

test('nearest cells win the total byte budget and pending jobs reserve their full cost', async () => {
  const { grid, calls, retired, live } = fixture();
  assert(grid.update([0, 0]));
  assert.equal(grid.update([1, 1]), false);
  assert.deepEqual(calls.map((j) => j.cell.x), [0, -1]);
  assert.deepEqual([grid.stats.running, grid.stats.queued, grid.stats.deferred], [2, 1, 2]);
  assert.equal(grid.stats.reservedBytes, 24);
  calls[1].done();
  await Promise.resolve();
  assert.equal(grid.stats.bytes, 32);
  assert.equal(grid.stats.residentBytes, 8);
  assert.equal(calls[2].cell.key, '1,0');
  calls[2].done();
  calls[0].done();
  await grid.settled();
  assert.equal(grid.stats.running, 0);
  assert.equal(grid.stats.peakBytes, 32);
  assert.deepEqual(grid.stats.near, ['0,0']);
  assert.deepEqual(grid.stats.far, ['-1,0', '1,0']);
  grid.budgetBytes = 16;
  assert.deepEqual(grid.stats.far, []);
  assert.deepEqual([...live], ['0,0/near']);
  assert.deepEqual(retired, ['-1,0/far', 'data:-1,0', '1,0/far', 'data:1,0']);
  grid.budgetBytes = 24;
  calls[3].done();
  await grid.settled();
  assert.equal(grid.stats.bytes, 24);
  grid.dispose();
  grid.dispose();
  assert.equal(grid.stats.bytes, 0);
  assert.equal(grid.stats.loaded, grid.stats.retired);
  assert.equal(live.size, 0);
});

test('a stale job holds a reservation until completion and cannot publish after re-entry', async () => {
  const { grid, calls, retired, live } = fixture({ concurrency: 1, far: 0 });
  grid.update([0, 0]);
  const idle = grid.settled();
  grid.update([-10, 0]);
  grid.update([0, 0]);
  assert.equal(calls[0].request.cancelled, true);
  assert.equal(calls[0].aborted, 1);
  assert.throws(() => calls[0].request.onCancel(() => {}), /one partition abort/);
  assert.equal(calls.length, 1);
  assert.equal(grid.stats.queued, 1);
  calls[0].done();
  await Promise.resolve();
  assert.equal(calls.length, 2);
  assert.equal(calls[1].cell.key, '0,0');
  assert.deepEqual(retired, ['data:0,0']);
  assert.equal(live.size, 0);
  calls[1].done();
  await idle;
  assert.deepEqual([...live], ['0,0/near']);
  grid.dispose();
  assert.equal(retired.length, 3);
  assert.throws(() => grid.update([0, 0]), /disposed/);
});

test('shrinking and raising a budget while loading does not revive cancelled requests', async () => {
  const { grid, calls, retired } = fixture({ far: 0 });
  grid.update([0, 0]);
  grid.budgetBytes = 0;
  assert.equal(grid.stats.reservedBytes, 16);
  assert.equal(grid.stats.cancelled, 1);
  grid.budgetBytes = 16;
  assert.equal(calls.length, 1);
  calls[0].reject(Error('cancelled'));
  await Promise.resolve();
  assert.equal(calls.length, 2);
  assert.deepEqual(grid.stats.failures, []);
  grid.dispose();
  assert.equal(calls[1].aborted, 1);
  calls[1].done();
  await grid.settled();
  assert.equal(grid.stats.bytes, 0);
  assert.equal(grid.stats.loaded, 0);
  assert.deepEqual(retired, ['data:0,0']);
});

test('returning to a retained tier with a different estimate replaces its old charge', async () => {
  let near = 16;
  const { grid, calls, live } = fixture({
    far: 0, budgetBytes: 24,
    bytes: ({ detail }) => detail === 'near' ? near : 8,
  });
  grid.update([0, 0]);
  calls[0].done();
  await grid.settled();
  grid.update([0, 0], { near: -1 });
  assert.equal(grid.stats.bytes, 24);
  near = 4;
  grid.update([0, 0]);
  assert.equal(calls[1].aborted, 1);
  calls[1].done();
  await Promise.resolve();
  grid.budgetBytes = 4;
  assert.equal(grid.stats.bytes, 4);
  assert.equal(calls.length, 3);
  calls[2].done();
  await grid.settled();
  assert.deepEqual([...live], ['0,0/near']);
  assert.equal(grid.stats.residentBytes, 4);
  assert.equal(grid.stats.loaded, 2);
  assert.equal(grid.stats.retired, 1);
  assert.deepEqual(grid.stats.failures, []);
  grid.dispose();
});

test('a late abort registration reports cleanup errors and runs once', async () => {
  const pending = Promise.withResolvers();
  let request, aborts = 0;
  const { grid } = fixture({
    far: 0,
    load(cell, token) {
      request = token;
      return pending.promise;
    },
  });
  grid.update([0, 0]);
  grid.dispose();
  request.onCancel(() => {
    aborts++;
    throw Error('late abort');
  });
  assert.throws(() => request.onCancel(() => aborts++), /one partition abort/);
  assert.equal(aborts, 1);
  assert.equal(grid.stats.cleanupErrors, 1);
  assert.match(grid.stats.lastCleanupError, /late abort/);
  pending.reject(Error('cancelled'));
  await grid.settled();
  assert.equal(grid.stats.bytes, 0);
});

test('keep previous tier while its replacement loads, fails and retries within budget', async () => {
  const { grid, calls, live } = fixture({ far: 0 });
  grid.update([0, 0]);
  calls[0].done();
  await grid.settled();
  grid.update([0, 0], { near: -1 });
  assert.deepEqual([...live], ['0,0/near']);
  assert.equal(grid.stats.bytes, 24);
  calls[1].reject(Error('unavailable'));
  await grid.settled();
  assert.equal(grid.stats.failures[0].key, '0,0');
  assert.match(grid.stats.failures[0].error, /unavailable/);
  assert.equal(grid.retry('no'), false);
  assert(grid.retry('0,0'));
  calls[2].done();
  await grid.settled();
  assert.equal(grid.stats.bytes, 8);
  assert.deepEqual([...live], ['0,0/far']);
  assert.deepEqual(grid.stats.failures, []);
  grid.budgetBytes = 16;
  grid.update([0, 0]);
  assert.equal(live.size, 0);
  assert.equal(grid.stats.reservedBytes, 16);
  calls[3].done();
  await grid.settled();
  assert.deepEqual([...live], ['0,0/near']);
  grid.dispose();
});

test('AssetStream leases are shared, kept alive through mount and released after all consumers', async () => {
  const bank = new AssetStream({ budgetBytes: 0 });
  let loads = 0, releases = 0, unmounts = 0;
  const mesh = bank.define('mesh', async () => {
    loads++;
    return { dispose() { releases++; } };
  }, { bytes: 32 });
  const { grid } = fixture({
    concurrency: 3,
    load: () => mesh.acquire(),
    mount(cell, lease) {
      return { dispose() {
        assert(lease.value);
        assert.equal(releases, 0);
        unmounts++;
      } };
    },
  });
  grid.update([0, 0]);
  await grid.settled();
  assert.equal(grid.stats.loaded, 3);
  assert.equal(loads, 1);
  assert.equal(bank.stats.pinned, 1);
  grid.dispose();
  assert.deepEqual([releases, unmounts, grid.stats.cleanupErrors], [1, 3, 0]);
  assert.equal(bank.stats.bytes, 0);
  bank.dispose();
});

test('invalid loads and teardown errors cannot strand other jobs or the index', async () => {
  let disposed = 0;
  const { grid } = fixture({
    concurrency: 1,
    load({ x }) {
      if (x === 0) throw Error('decode');
      return { dispose() { disposed++; } };
    },
    mount({ x }) {
      if (x < 0) throw Error('mount');
      return { dispose() { throw Error('teardown'); } };
    },
  });
  grid.update([0, 0]);
  await grid.settled();
  assert.equal(grid.stats.running, 0);
  assert.equal(grid.stats.failures.length, 2);
  assert.equal(grid.stats.loaded, 1);
  grid.dispose();
  assert.equal(grid.stats.bytes, 0);
  assert.equal(grid.stats.cleanupErrors, 1);
  assert.match(grid.stats.lastCleanupError, /teardown/);
  assert.equal(disposed, 2);
});

test('invalid options and failed weight estimates leave the last view intact', async () => {
  for (const args of [{ budgetBytes: -1 }, { bytes: -1 }, { concurrency: 1.5 }, { bytes: undefined }])
    assert.throws(() => fixture(args));
  const { grid, calls } = fixture({ bytes: ({ x }) => x === 1 ? NaN : 8, far: 0 });
  grid.update([0, 0]);
  calls[0].done();
  await grid.settled();
  const before = grid.stats;
  assert.throws(() => grid.update([10, 0]), /byte count/);
  assert.deepEqual(grid.stats, before);
  grid.dispose();
});
