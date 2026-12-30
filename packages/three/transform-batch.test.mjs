import test from 'node:test';
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { TransformBatch } from './transform-batch.js';
import { instanceSource, submitInstances } from './instances.js';

const T = await import(resolve(process.env.THREE_DIR || '../three.js', 'build/three.core.js'));
const mesh = () => new T.InstancedMesh(undefined, undefined, 2);
const counters = () => ({
  transferBytes: 0,
  transferCalls: 0,
  boundInstances: 0,
  boundBatches: 0,
});
const boxes = () => new T.InstancedMesh(new T.BoxGeometry(), new T.MeshBasicMaterial(), 2);
function pick(m, x, y = 0) {
  const ray = new T.Raycaster(new T.Vector3(x, y, 5), new T.Vector3(0, 0, -1));
  return ray.intersectObject(m)[0];
}

test('compile all Euler orders and non-uniform local scale against Matrix4', () => {
  for (const order of ['XYZ', 'YXZ', 'ZXY', 'ZYX', 'YZX', 'XZY']) {
    const m = mesh();
    const poses = new TransformBatch(({ time, attribute }) => ({
      position: [
        time.cos().mul(3),
        attribute('y').abs().sqrt(),
        time.neg().div(2).max(-2).min(0),
      ],
      rotation: [time, attribute('y').mul(0.25), time.sub(0.2)],
      order,
      scale: [2, 1, 0.5],
    })).bind(m, { y: -4 });
    const { data } = m[instanceSource];
    assert.deepEqual([...data], [2, -4, -4]);
    const t = 0.6;
    const ref = new T.Matrix4()
      .makeRotationFromEuler(new T.Euler(t, -1, t - 0.2, order))
      .scale(new T.Vector3(2, 1, 0.5))
      .setPosition(3 * Math.cos(t), 2, -0.3);
    poses.time = t;
    const actual = new T.Matrix4();
    assert.equal(m.getMatrixAt(0, actual), actual);
    assert.deepEqual(actual.elements, ref.elements.map(Math.fround), order);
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
  assert.equal(m.getMatrixAt(0, new T.Matrix4()).elements[12], 1);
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
  assert.throws(
    () => new TransformBatch(({ time }) => ({ position: [time * 2, 0, 0] })),
    /scalar/,
  );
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
    assert.equal(a.getMatrixAt(0, new T.Matrix4()).elements[12], Object.is(t, -0) ? -1 : 1);
    submitInstances(a[instanceSource], backend, batch, 2, counters(), a.matrix.elements);
  }
  assert.deepEqual(calls, [0, -0]);
  poses.unbind(a);
  assert.equal(b.instanceMatrix.version, b[instanceSource].version);
  poses.dispose();
});

test('picking sees local rows, current world matrices, repeated views and rewind before any draw', () => {
  const m = boxes(),
    group = new T.Group().add(m);
  group.position.set(4, 2, 0);
  group.rotation.z = Math.PI / 2;
  group.scale.set(2, 1, 1);
  m.position.x = 1;
  group.updateMatrixWorld();
  const manual = m.instanceMatrix.array.slice();
  const batch = new TransformBatch(({ time, attribute }) => ({
    position: [attribute('a').sub(attribute('b')).add(time), 0, 0],
  })).bind(m, { a: [1e12, 1e12 + 2], b: 1e12 });
  const matrix = new T.Matrix4();
  for (const time of [0, 4, 4, -3, 0]) {
    batch.time = time;
    assert.equal(m.getMatrixAt(1, matrix).elements[12], time + 2);
    const hit = pick(m, 4, 8 + time * 2);
    assert.equal(hit.object, m);
    assert.equal(hit.instanceId, 1);
    assert.equal(hit.distance, 4.5);
    assert.equal(pick(m, 4, 4 + time * 2).instanceId, 0);
    assert.equal(pick(m, 4, 6 + time * 2), undefined);
    assert.equal(m.boundingSphere, null); // Picking cannot alter transparent sorting.
  }
  group.position.x = -2;
  group.updateMatrixWorld();
  assert.equal(pick(m, 4, 8), undefined);
  assert.equal(pick(m, -2, 8).instanceId, 1);
  assert.deepEqual(m.instanceMatrix.array, manual);
  assert.equal(m.instanceMatrix.version, 0);
  batch.dispose();
});

test('explicit bounds follow time and geometry, while detach restores manual queries and bounds', () => {
  for (const release of ['unbind', 'dispose', 'mesh']) {
    const m = boxes();
    m.setMatrixAt(0, new T.Matrix4().makeTranslation(-8, 0, 0));
    m.computeBoundingSphere();
    m.computeBoundingBox();
    const { boundingSphere, boundingBox, getMatrixAt, setMatrixAt, raycast } = m;
    const batch = new TransformBatch(({ time }) => ({ position: [time, 0, 0] })).bind(m);
    const boundGet = m.getMatrixAt;
    for (const time of [5, -3, 5]) {
      batch.time = time;
      assert.equal(m.boundingSphere, null);
      assert.equal(m.boundingBox, null);
      m.computeBoundingSphere();
      m.computeBoundingBox();
      assert.equal(m.boundingSphere.center.x, time);
      assert.equal(m.boundingBox.min.x, time - 0.5);
      assert.equal(new T.Box3().setFromObject(m).max.x, time + 0.5);
      assert.equal(pick(m, time).instanceId, 0);
      assert.equal(pick(m, -8), undefined);
    }
    const original = m.geometry;
    m.geometry = new T.BoxGeometry(4, 1, 1);
    assert.equal(pick(m, 6.8).instanceId, 0);
    m.geometry = original;
    if (release === 'mesh') m.dispose();
    else if (release === 'dispose') batch.dispose();
    else batch.unbind(m);
    assert.equal(m.boundingSphere, boundingSphere);
    assert.equal(m.boundingBox, boundingBox);
    assert.equal(m.getMatrixAt, getMatrixAt);
    assert.equal(m.setMatrixAt, setMatrixAt);
    assert.equal(m.raycast, raycast);
    assert.equal(pick(m, -8).instanceId, 0);
    assert.equal(pick(m, 5), undefined);
    assert.equal(m.setMatrixAt(0, new T.Matrix4()), m);
    batch.bind(m);
    assert.throws(() => boundGet(0, new T.Matrix4()), /Detached/);
    batch.dispose();
  }
});

test('queries reject competing writers, invalid indices and partial bounds without poisoning retries', () => {
  const m = boxes(),
    other = boxes(),
    matrix = new T.Matrix4();
  other.instanceMatrix = m.instanceMatrix;
  const poses = new TransformBatch(({ time, attribute }) => ({
    position: [attribute('offset').add(time).sqrt().min(Number.MAX_VALUE), 0, 0],
  })).bind(m, { offset: [4, -1] });
  assert.throws(() => m.setMatrixAt(0, matrix), /Unbind/);
  for (const index of [-1, 0.5, 2]) assert.throws(() => m.getMatrixAt(index, matrix), /index/);
  // A single-row query never evaluates unrelated instances.
  assert.equal(m.getMatrixAt(0, matrix).elements[12], 2);
  assert.throws(() => m.getMatrixAt(1, matrix), /Non-finite/);
  assert.equal(matrix.elements[12], 2);
  for (let i = 0; i < 2; i++) {
    assert.throws(() => pick(m, 40), /Non-finite/);
    assert.throws(() => m.computeBoundingBox(), /Non-finite/);
    assert.equal(m.boundingBox, null);
    assert.equal(m.boundingSphere, null);
  }
  poses.time = 1e100;
  assert.throws(() => m.getMatrixAt(0, matrix), /Non-finite/); // f32 overflow
  poses.time = 1;
  assert.equal(pick(m, 0).instanceId, 1);
  assert.equal(other.getMatrixAt(0, matrix).elements[12], 0);
  m.matrixWorld.elements[12] = 1e100;
  assert.throws(() => pick(m, 0), /Non-finite/);
  m.matrixWorld.identity();
  m.count = 0;
  assert.throws(() => pick(m, 40), /owns/);
  m.count = 2;
  m.instanceMatrix.needsUpdate = true;
  assert.throws(() => m.getMatrixAt(0, matrix), /owns/);
  assert.throws(() => pick(m, 40), /owns/);
  poses.dispose();
  assert.equal(m.getMatrixAt(0, matrix).elements[12], 0);
});
