import assert from 'node:assert/strict';
import test from 'node:test';
import { GpuKernel } from './gpu-kernel.js';
import { instanceSource } from './instance-binding.js';

const mesh = (count) => ({
  count,
  isInstancedMesh: true,
  material: {},
  instanceMatrix: { count, version: 0, array: new Float32Array(16 * count) },
  frustumCulled: true,
});
const identity = Array.from({ length: 16 }, (_, i) => +(i % 5 === 0));
const options = () => ({
  shader: 'test shader',
  groups: 1,
  state: new Uint32Array([1]),
  controls: new Uint32Array([4]),
});

// One state allocation may feed several draw batches. Simulate a shader
// that reports its control value even when projection takes zero steps.
function harness(m) {
  const calls = [];
  const counters = { transferBytes: 0, transferCalls: 0, boundBatches: 0, boundInstances: 0 };
  let fail = false;
  const host = {
    create_kernel(shader, groups, state, data, control) {
      let active = control[0],
        observed;
      calls.push(['seed', state[0], active]);
      return {
        submit(id, slot, count, steps) {
          if (fail) throw Error('dispatch failed');
          observed = active;
          calls.push(['draw', id, count, steps, observed]);
          return 0;
        },
        controls(words) {
          active = words[0];
          calls.push(['controls', active]);
        },
        read: () => new Uint32Array([observed]),
        free: () => calls.push(['free']),
      };
    },
  };
  const primary = { id: 1 };
  return {
    calls,
    counters,
    fail: (value) => {
      fail = value;
    },
    render: (batch = primary, renderer = host) =>
      m[instanceSource].world.submit(renderer, batch, 0, counters, identity),
  };
}

test('a failed bind cannot change the capacity of the next mesh', () => {
  const k = new GpuKernel(options());
  const invalid = mesh(2);
  invalid.instanceColor = {};
  assert.throws(() => k.bind(invalid), TypeError);
  assert.equal(invalid[instanceSource], undefined);
  const valid = mesh(4);
  k.bind(valid);
  assert.equal(valid.count, 4);
  assert.throws(() => k.step(1, 5), RangeError);
  assert.equal(k.tick, 0);
  k.dispose();
});

test('a control change projects every paused view once without advancing simulation', () => {
  const m = mesh(2);
  const k = new GpuKernel(options()).bind(m);
  const { render, calls } = harness(m);
  const secondary = { id: 2 };
  k.step();
  render();
  render(secondary);
  const control = new Uint32Array([8]);
  k.controls(control).step(0);
  control[0] = 99;
  render();
  render(secondary);
  render();
  render(secondary);
  assert.equal(k.tick, 1);
  assert.equal(k.read()[0], 8);
  assert.deepEqual(calls, [
    ['seed', 1, 4],
    ['draw', 1, 2, 1, 4],
    ['draw', 2, 2, 0, 4],
    ['controls', 8],
    ['draw', 1, 2, 0, 8],
    ['draw', 2, 2, 0, 8],
  ]);
  k.dispose();
});

test('a failed zero-step dispatch never publishes a report', async () => {
  const m = mesh(3);
  const k = new GpuKernel(options()).bind(m);
  const { render, fail } = harness(m);
  fail(true);
  assert.throws(() => render(), /dispatch failed/);
  assert.throws(() => k.read());
  await assert.rejects(k.readAsync());
  fail(false);
  render();
  assert.equal(k.read()[0], 4);
  k.controls(new Uint32Array([7])).step(0);
  fail(true);
  assert.throws(() => render(), /dispatch failed/);
  assert.throws(() => k.read());
  fail(false);
  render();
  assert.equal((await k.readAsync())[0], 7);
  k.dispose();
});

test('fixed steps merge once and the bound resource is released once', () => {
  const m = mesh(4);
  const init = options();
  const k = new GpuKernel(init).bind(m);
  init.state[0] = 40;
  init.controls[0] = 60;
  const { render, calls, counters } = harness(m);
  k.step(119).step(1, 3);
  assert.throws(() => k.step(), RangeError);
  assert.throws(() => k.controls(new Uint32Array([3])));
  assert.equal(k.tick, 120);
  render();
  assert.equal(counters.transferBytes, 12);
  k.step(1, 4);
  assert.throws(() => render(undefined, {}), /renderer/);
  assert.throws(() => k.read());
  render();
  assert.equal(counters.transferBytes, 12);
  k.dispose();
  k.dispose();
  assert.throws(() => k.step(), /disposed/);
  assert.equal(m[instanceSource], undefined);
  assert.equal(m.frustumCulled, true);
  assert.deepEqual(calls, [['seed', 1, 4], ['draw', 1, 3, 120, 4], ['draw', 1, 4, 1, 4], ['free']]);
});

test('a short update owns its exact vec4 slice and whole instance rows', () => {
  const rows = new Float32Array([99, 2, 3, 4, 5, 6, 7, 8, 9, 99]);
  const init = { state: rows.subarray(1, 9), update: 'p.y += dt;' };
  assert.throws(() => new GpuKernel({ ...init, state: rows }), TypeError);
  const k = new GpuKernel(init);
  const m = mesh(3);
  rows.fill(0);
  assert.throws(() => k.bind(mesh(1)), TypeError);
  assert.throws(() => k.bind(m, 3), RangeError);
  k.bind(m);
  assert.equal(m.count, 2);
  const { render } = harness(m);
  let freed = false;
  const web = {
    create_kernel(shader, groups, state) {
      assert.equal(groups, 1);
      assert.deepEqual(
        new Float32Array(state.buffer, state.byteOffset, state.length),
        new Float32Array([2, 3, 4, 5, 6, 7, 8, 9]),
      );
      return {
        free() {
          freed = true;
        },
      };
    },
    run_kernel(resource, id, slot, count, steps) {
      assert.deepEqual([id, slot, count, steps], [1, 0, 2, 1]);
      return 0;
    },
  };
  k.step();
  render(undefined, { kernelOwner: web });
  render(undefined, web);
  k.dispose();
  assert.equal(freed, true);
});

test('hidden steps survive dispatch failure and disposal cancels outstanding work', () => {
  const m = mesh(2);
  const k = new GpuKernel(options()).bind(m, 0);
  const pending = m[Symbol.for('tide3d.pendingSimulation')];
  const attempts = [];
  let freed = 0;
  const host = {
    create_kernel: () => ({
      advance(...args) {
        attempts.push(args);
        if (attempts.length === 1) throw Error('failed');
        return 16;
      },
      free() {
        freed++;
      },
      read: () => new Uint32Array([120]),
    }),
  };
  const counters = { transferCalls: 0, transferBytes: 0, instanceBytes: 0 };
  const flush = () => {
    for (const submit of pending) submit(host, counters);
  };
  k.step(120);
  assert.throws(flush, /failed/);
  assert.equal(k.submittedTick, 0);
  assert.equal(k.tick, 120);
  assert.throws(() => k.read());
  assert.throws(() => k.controls(new Uint32Array([8])));
  flush();
  flush();
  assert.deepEqual(attempts, Array(2).fill([120]));
  assert.equal(k.submittedTick, 120);
  assert.equal(k.read()[0], 120);
  assert.equal(pending.size, 0);
  k.step();
  k.dispose();
  flush();
  assert.equal(pending.size, 0);
  assert.equal(attempts.length, 2);
  assert.equal(freed, 1);
});

test('an ancestor that rejects scheduling cannot leave a half-bound producer', () => {
  const m = mesh(2);
  const k = new GpuKernel(options());
  m.parent = Object.preventExtensions({});
  assert.throws(() => k.bind(m, 0), TypeError);
  assert.equal(m.count, 2);
  assert.equal(m.frustumCulled, true);
  assert.equal(m[instanceSource], undefined);
  m.parent = {};
  k.bind(m, 1).step();
  const jobs = m.parent[Symbol.for('tide3d.pendingSimulation')];
  assert.equal(jobs.size, 1);
  const old = { create_kernel: () => ({ free() {} }) };
  assert.throws(() => [...jobs][0](old, {}), /TIDE_MISSING_KERNEL_ADVANCE/);
  assert.equal(k.submittedTick, 0);
  k.dispose();
  assert.equal(jobs.size, 0);
});
