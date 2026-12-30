import test from 'node:test';
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { TransformBatch } from './transform-batch.js';
import { instanceSource, submitInstances } from './instances.js';

const T = await import(resolve(process.env.THREE_DIR || '../three.js', 'build/three.core.js'));
const mesh = () => new T.InstancedMesh(undefined, undefined, 2);
const counters = () => ({ transferBytes: 0, transferCalls: 0, boundInstances: 0, boundBatches: 0 });

function evaluate(program, inputs, time) {
  const values = [];
  for (let i = 0; i < program.length - 12; i += 3) {
    const a = program[i + 1],
      b = program[i + 2],
      x = values[a],
      y = values[b];
    values.push(
      [
        a,
        time,
        inputs[a],
        x + y,
        x - y,
        x * y,
        x / y,
        Math.sin(x),
        Math.cos(x),
        -x,
        Math.min(x, y),
        Math.max(x, y),
        Math.sqrt(x),
        Math.abs(x),
      ][program[i]],
    );
  }
  return new T.Matrix4().set(...program.slice(-12).map((i) => values[i]), 0, 0, 0, 1);
}

test('compile all Euler orders and non-uniform local scale against Matrix4', () => {
  for (const order of ['XYZ', 'YXZ', 'ZXY', 'ZYX', 'YZX', 'XZY']) {
    const m = mesh();
    const poses = new TransformBatch(({ time, attribute }) => ({
      position: [time.cos().mul(3), attribute('y').abs().sqrt(), time.neg().div(2).max(-2).min(0)],
      rotation: [time, attribute('y').mul(0.25), time.sub(0.2)],
      order,
      scale: [2, 1, 0.5],
    })).bind(m, { y: -4 });
    const { program, data } = m[instanceSource];
    assert.deepEqual([...data], [2, -4, -4]);
    const t = 0.6;
    const ref = new T.Matrix4()
      .makeRotationFromEuler(new T.Euler(t, -1, t - 0.2, order))
      .scale(new T.Vector3(2, 1, 0.5))
      .setPosition(3 * Math.cos(t), 2, -0.3);
    const actual = evaluate(program, [-4], t);
    ref.elements.forEach((x, i) => assert.ok(Math.abs(actual.elements[i] - x) < 1e-12, order));
    poses.dispose();
  }
});

test('one setup per renderer batch, immutable inputs, deterministic rewind and retry', () => {
  let builds = 0;
  const poses = new TransformBatch(({ attribute, time }) => {
    builds++;
    return { position: [attribute('x').add(time), 0, 0] };
  });
  const m = mesh(),
    x = new Float64Array([1, 2]),
    batch = { id: 7 },
    info = counters();
  const calls = [];
  const backend = {
    transform_setup(id, p, d) {
      assert.equal(id, 7);
      assert.deepEqual([...d], [2, 1, 2]);
      calls.push('setup');
    },
    transform_sync(id, slot, parent, t) {
      calls.push([slot, parent[12], t]);
      if (t === -1) throw Error('backend error');
      return 136;
    },
  };
  poses.bind(m, { x });
  x[0] = 9;
  const draw = (slot = 2) =>
    submitInstances(m[instanceSource], backend, batch, slot, info, m.matrix.elements);
  assert.equal(draw(), 136);
  assert.equal(draw(), 0);
  assert.equal(info.transferCalls, 2);
  m.matrix.elements[12] = 4;
  draw();
  draw(3);
  poses.time = 2;
  draw(3);
  poses.time = -1;
  assert.throws(() => draw(3), /backend/);
  assert.throws(() => draw(3), /backend/);
  poses.time = 0;
  draw(3);
  batch.state = null;
  draw(3);
  assert.deepEqual(calls, [
    'setup',
    [2, 0, 0],
    [2, 4, 0],
    [3, 4, 0],
    [3, 4, 2],
    [3, 4, -1],
    [3, 4, -1],
    [3, 4, 0],
    'setup',
    [3, 4, 0],
  ]);
  assert.equal(builds, 1);
  assert.throws(() => poses.bind(m, { x }), /already/);
  assert.equal(m.frustumCulled, false);
  m.dispose();
  assert.equal(m[instanceSource], undefined);
  assert.equal(m.frustumCulled, true);
  poses.bind(m, { x });
  poses.dispose();
  assert.equal(m[instanceSource], undefined);
});

test('invalid authoring cannot silently select another writer or a stale cache', () => {
  let foreign;
  const poses = new TransformBatch(({ time, attribute }) => {
    foreign = time;
    return { position: [attribute('x'), time, 0] };
  });
  assert.throws(() => new TransformBatch(() => ({ position: [foreign, 0, 0] })), /scalar/);
  assert.throws(() => new TransformBatch(({ time }) => ({ position: [time * 2, 0, 0] })), /scalar/);
  assert.throws(() => new TransformBatch(() => ({ rotation: [1, 2] })), /components/);
  assert.throws(() => new TransformBatch(() => ({ order: 'zyx' })), /Euler/);
  const m = mesh();
  assert.throws(() => (poses.time = NaN), /finite/);
  assert.throws(() => poses.bind(m, { x: [1] }), /per instance/);
  assert.throws(() => poses.bind(m, { x: [0, Infinity] }), /finite/);
  assert.equal(m[instanceSource], undefined);
  poses.bind(m, { x: 2 });
  const draw = (backend) =>
    submitInstances(m[instanceSource], backend, { id: 1 }, 0, counters(), m.matrix.elements);
  assert.equal(draw({ prewarm: true }), 0);
  assert.throws(() => draw({}), /matching/);
  poses.dispose();
});

test('signed times and shared input arrays preserve distinct owners', () => {
  const a = mesh(),
    b = mesh();
  b.instanceMatrix = a.instanceMatrix;
  const poses = new TransformBatch(({ time }) => ({
    position: [time.add(1).div(time).max(-1).min(1), 0, 0],
  }));
  poses.bind(a).bind(b);
  const calls = [],
    batch = { id: 7 },
    backend = {
      transform_setup() {},
      transform_sync(id, slot, parent, t) {
        calls.push(t);
        return 136;
      },
    };
  for (const t of [0, -0, -0]) {
    poses.time = t;
    submitInstances(a[instanceSource], backend, batch, 2, counters(), a.matrix.elements);
  }
  assert.deepEqual(calls, [0, -0]);
  poses.unbind(a);
  assert.equal(b.instanceMatrix.version, b[instanceSource].version);
  poses.dispose();
});
