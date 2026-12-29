import assert from 'node:assert/strict';
import test from 'node:test';
import { GpuFlow } from './gpu-flow.js';
import { instanceSource } from './instance-binding.js';

const options = () => ({
  bounds: [-5, -5, 5, 5],
  particles: new Float32Array([1, 2, 0, 1, -1, -2, 1, 0]),
});
const mesh = () => ({
  isInstancedMesh: true,
  instanceMatrix: { count: 2, array: new Float32Array(32), version: 0 },
  frustumCulled: true,
});
const identity = Array.from({ length: 16 }, (_, i) => +(i % 5 === 0));

test('GPU motion seeds are isolated, validated and owned until unbound', () => {
  const m = mesh(),
    input = options(),
    f = new GpuFlow(input).bind(m);
  assert.equal(f.count, 2);
  assert.throws(() => f.bind(mesh()));
  assert.throws(() => new GpuFlow(input).bind(m));
  input.particles[0] = 100;
  input.bounds[0] = 50;
  const calls = [];
  const backend = {
    sync_autonomous(id, slot, bounds, rows) {
      assert.equal(rows[0], 1);
      assert.equal(bounds[0], -5);
      calls.push([id, slot]);
      return 48;
    },
    seek_autonomous(id, tick) {
      calls.push([id, tick]);
      return 0;
    },
  };
  const a = { id: 1 },
    b = { id: 2 };
  const counters = { transferBytes: 0, transferCalls: 0, boundBatches: 0, boundInstances: 0 };
  const submit = (batch, slot = 7, matrix = identity) =>
    m[instanceSource].world.submit(backend, batch, slot, counters, matrix);
  assert.equal(submit(a), 48);
  f.step().step(5);
  assert.equal(submit(a), 0);
  f.step(0);
  assert.equal(submit(a), 0);
  assert.equal(counters.transferBytes, 48);
  assert.equal(submit(b), 48);
  assert.equal(submit(a, 3), 48);
  f.restart();
  submit(a, 3);
  assert.deepEqual(calls, [
    [1, 7],
    [1, 6],
    [2, 7],
    [2, 6],
    [1, 3],
    [1, 6],
    [1, 0],
  ]);
  assert.throws(() => submit(a, 3, identity.with(12, 4)), /identity/);
  assert.throws(() => f.seek(0xffffffff).step(), /tick/);
  f.unbind();
  assert.equal(m.frustumCulled, true);
  assert.equal(m.count, 0);
  f.bind(m).dispose();
  assert.throws(() => f.step(), /disposed/);
  assert.throws(() => f.bind(m), /disposed/);
});
test('GPU motion rejects incomplete rows, invalid bounds and nonfinite values', () => {
  for (const particles of [
    new Float32Array(3),
    new Float32Array([0, 0, Infinity, 0]),
    new Float32Array([0, 17000, 0, 1]),
  ])
    assert.throws(() => new GpuFlow({ ...options(), particles }));
  for (const bounds of [
    [0, 0, 0.00001, 2],
    [1, 0, 0, 1],
    [1, 2],
    [-Infinity, 0, 3, 4],
  ])
    assert.throws(() => new GpuFlow({ ...options(), bounds }));
});
