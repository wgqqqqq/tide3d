import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { BehaviorGraph, initSync, Simulation } from '../../target/tide3d-three/backend.js';
import { Group, Mesh, PointLight, Quaternion, Vector3 } from '../../target/tide3d-three/index.js';
import { SceneBehavior } from './scene-behavior.js';
import { TransformBatch } from './transform-batch.js';

initSync({
  module: await readFile(new URL('../../target/tide3d-three/backend_bg.wasm', import.meta.url)),
});
globalThis.__tideHost = { createSimulation: () => new Simulation() };

test('the Wasm bridge creates one graph and returns only changed bindings', (t) => {
  const create = t.mock.method(Simulation.prototype, 'createBehaviorGraph');
  const update = t.mock.method(BehaviorGraph.prototype, 'update');
  const free = t.mock.method(BehaviorGraph.prototype, 'free');
  const v = new Vector3();
  const motion = new SceneBehavior(({ bind, input, time }) => {
    bind(v, 'x', time);
    bind(v, 'y', input('y'));
  });
  motion.update(1, { y: 2 });
  motion.update(1, { y: 3 });
  motion.update(1, { y: 3 });
  motion.dispose();
  motion.dispose();
  assert.equal(create.mock.callCount(), 1);
  assert.equal(free.mock.callCount(), 1);
  assert.deepEqual(
    update.mock.calls.map(({ result }) => [...result]),
    [
      [1, 2, 2, 0, 1, 1, 2],
      [1, 1, 1, 1, 3],
      [1, 0, 0],
    ],
  );
  assert.deepEqual(v.toArray(), [1, 3, 0]);
});

test('Rust publishes ordinary Three fields and Euler setters before a draw, including rewind', () => {
  const mesh = new Mesh(),
    light = new PointLight(),
    parent = new Group().add(mesh);
  parent.position.x = 8;
  const { position, rotation, scale } = mesh;
  let builds = 0;
  const motion = new SceneBehavior(({ time, input, bind }) => {
    builds++;
    bind(position, 'x', time.mul(5).sin().add(input('x')));
    bind(rotation, 'y', time.div(2).neg());
    const size = input('size').abs().sqrt();
    for (const key of ['x', 'y', 'z']) bind(scale, key, size);
    bind(light, 'intensity', time.cos().sub(0.1).max(0).min(2));
  });
  assert.equal(motion.backend, 'rust');
  assert.equal(light.intensity, 1);
  for (const [t, changed] of [
    [0.5, 6],
    [2, 3],
    [0.5, 3],
  ]) {
    assert.equal(motion.update(t, { size: -4, x: 1 }), changed);
    assert.equal(mesh.position, position);
    assert.equal(mesh.rotation, rotation);
    assert.equal(mesh.scale, scale);
    const x = Math.sin(5 * t) + 1;
    assert.ok(Math.abs(position.x - x) < 1e-12);
    assert.equal(rotation.y, -t / 2);
    assert.deepEqual(mesh.quaternion.toArray(), new Quaternion().setFromEuler(rotation).toArray());
    assert.deepEqual(scale.toArray(), [2, 2, 2]);
    assert.ok(Math.abs(light.intensity - Math.max(Math.cos(t) - 0.1, 0)) < 1e-12);
    assert.ok(Math.abs(mesh.getWorldPosition(new Vector3()).x - (8 + x)) < 1e-12);
  }
  assert.equal(builds, 1);
  motion.dispose();
  motion.dispose();
  assert.throws(() => motion.update(0), /disposed/);
  assert.equal(rotation.y, -0.25);
});

test('shared expressions propagate once and unchanged results skip the public setters', () => {
  const writes = [];
  const target = {
    get x() {
      return 0;
    },
    set x(v) {
      writes.push(['x', v]);
    },
    get y() {
      return 0;
    },
    set y(v) {
      writes.push(['y', v]);
    },
    z: 0,
  };
  const motion = new SceneBehavior(({ bind, input, time }) => {
    bind(target, 'x', input('n').abs().sqrt());
    bind(target, 'y', input('n').abs().sqrt());
    bind(target, 'z', time);
  });
  assert.equal(motion.update(0, { n: 4 }), 3);
  assert.equal(motion.evaluatedNodes, 4);
  assert.deepEqual(writes, [
    ['x', 2],
    ['y', 2],
  ]);
  writes.length = 0;
  assert.equal(motion.update(0, { n: 4 }), 0);
  assert.equal(motion.evaluatedNodes, 0);
  assert.equal(motion.update(0, { n: -4 }), 0);
  assert.equal(motion.evaluatedNodes, 2);
  assert.equal(motion.update(-0, { n: -4 }), 1);
  assert.equal(motion.evaluatedNodes, 1);
  assert.equal(target.z, -0);
  assert.deepEqual(writes, []);
  assert.equal(motion.update(-0, { n: 9 }), 2);
  assert.equal(motion.evaluatedNodes, 3);
  assert.deepEqual(writes, [
    ['x', 3],
    ['y', 3],
  ]);
  motion.dispose();
});

test('invalid inputs and non-finite intermediates leave all outputs and dependencies retryable', () => {
  const target = new Vector3();
  const motion = new SceneBehavior(({ time, input, bind }) => {
    bind(target, 'x', time);
    bind(target, 'y', time.div(input('n')).min(10));
    bind(target, 'z', -0);
  });
  assert.throws(() => motion.update(1, { n: 0 }), /finite/i);
  assert.deepEqual(target.toArray(), [0, 0, 0]);
  assert.equal(motion.update(1, { n: 2 }), 3);
  assert.throws(() => motion.update(NaN, { n: 2 }), /finite/);
  assert.throws(() => motion.update(2), /input n/);
  assert.throws(() => motion.update(2, { n: Infinity }), /input n/);
  assert.throws(() => motion.update(2, { n: 0 }), /finite/i);
  assert.deepEqual(target.toArray(), [1, 0.5, -0]);
  assert.equal(motion.update(1, { n: 2 }), 0);
  assert.equal(motion.evaluatedNodes, 0);
  assert.equal(motion.update(2, { n: 2 }), 2);
  assert.deepEqual(target.toArray(), [2, 1, -0]);
  motion.dispose();
});

test('bindings are exclusive per field and release on construction failure and disposal', () => {
  const v = new Vector3();
  const build = ({ bind, time }) => bind(v, 'x', time);
  assert.throws(
    () =>
      new SceneBehavior((scope) => {
        build(scope);
        build(scope);
      }),
    /already bound/,
  );
  let late;
  const x = new SceneBehavior((scope) => {
    late = scope.bind;
    build(scope);
  });
  assert.throws(() => late(v, 'y', 4), /during construction/);
  assert.throws(() => new SceneBehavior(build), /already bound/);
  const y = new SceneBehavior(({ bind }) => bind(v, 'y', 7));
  y.update(2);
  x.update(3);
  x.dispose();
  const next = new SceneBehavior(build);
  next.update(4);
  assert.deepEqual(v.toArray(), [4, 7, 0]);
  y.dispose();
  next.dispose();
});

test('reject invalid targets, foreign expressions, bare arithmetic and missing Rust support', () => {
  const v = new Vector3();
  const build = ({ bind }) => bind(v, 'x', 5);
  let foreign;
  new TransformBatch(({ time }) => {
    foreign = time;
    return { scale: time };
  }).dispose();
  for (const value of [foreign, Infinity, '5']) {
    assert.throws(() => new SceneBehavior(({ bind }) => bind(v, 'x', value)), /scalar/);
  }
  assert.throws(() => new SceneBehavior(({ time, bind }) => bind(v, 'x', time * 2)), /scalar/);
  assert.throws(() => new SceneBehavior(() => {}), /at least one/);
  for (const target of [
    {},
    { x: false },
    Object.freeze({ x: 0 }),
    {
      get x() {
        return 2;
      },
    },
  ]) {
    assert.throws(() => new SceneBehavior(({ bind }) => bind(target, 'x', 2)), /writable/);
  }
  const host = globalThis.__tideHost;
  try {
    globalThis.__tideHost = undefined;
    assert.throws(() => new SceneBehavior(build), /TIDE_MISSING_SCENE_BEHAVIOR/);
  } finally {
    globalThis.__tideHost = host;
  }
  new SceneBehavior(build).dispose();
});

test('a throwing setter retires the advanced graph and releases its fields', () => {
  const target = {
    get x() {
      return 1;
    },
    set x(_) {
      throw Error('cannot publish');
    },
  };
  const build = ({ time, bind }) => bind(target, 'x', time);
  const behavior = new SceneBehavior(build);
  assert.throws(() => behavior.update(2), /cannot publish/);
  assert.throws(() => behavior.update(2), /disposed/);
  new SceneBehavior(build).dispose();
});

test('nested construction and stale disposal cannot take a live field from another graph', () => {
  const target = new Vector3();
  const x = ({ bind }) => bind(target, 'x', 1);
  const y = ({ bind }) => bind(target, 'y', 2);
  let inner;
  assert.throws(
    () =>
      new SceneBehavior((scope) => {
        x(scope);
        inner = new SceneBehavior(y);
        new SceneBehavior(x);
      }),
    /already bound/,
  );
  assert.throws(() => new SceneBehavior(y), /already bound/);
  const outer = new SceneBehavior(x);
  inner.update(0);
  outer.update(0);
  assert.deepEqual(target.toArray(), [1, 2, 0]);
  inner.dispose();
  const next = new SceneBehavior(y);
  inner.dispose();
  assert.throws(() => new SceneBehavior(y), /already bound/);
  outer.dispose();
  next.dispose();
});

test('reentrant writes and disposal are rejected while a setter consumes the Rust result', () => {
  let motion,
    published = 0;
  const target = {
    get x() {
      return published;
    },
    set x(v) {
      assert.throws(() => motion.update(v + 1), /in progress/);
      assert.throws(() => motion.dispose(), /in progress/);
      published = v;
    },
  };
  motion = new SceneBehavior(({ bind, time }) => bind(target, 'x', time));
  assert.equal(motion.update(3), 1);
  assert.equal(published, 3);
  assert.equal(motion.update(3), 0);
  motion.dispose();
});

test('scene bindings and engine position writers coordinate in both directions', async () => {
  const { claimPosition, releasePosition } = await import('../engine/position-owner.js');
  const mesh = new Group(), physics = {}, other = {};
  const animate = () => new SceneBehavior(({ bind, time }) => bind(mesh.position, 'x', time));
  claimPosition(mesh, physics);
  assert.throws(animate, /already bound/);
  const spin = new SceneBehavior(({ bind, time }) => bind(mesh.rotation, 'x', time));
  releasePosition(mesh, physics);
  const move = animate();
  assert.throws(() => claimPosition(mesh, other), { code: 'TIDE_POSITION_OWNER' });
  releasePosition(mesh, physics);
  assert.throws(animate, /already bound/);
  move.dispose();
  claimPosition(mesh, other);
  releasePosition(mesh, physics);
  assert.throws(animate, /already bound/);
  releasePosition(mesh, other);
  animate().dispose();
  spin.dispose();
});

test('releasing a replaced position cannot unlock a different vector', async () => {
  const { claimPosition, ownsPosition, releasePosition } = await import('../engine/position-owner.js');
  const first = new Vector3(), second = new Vector3(), body = {};
  const object = { position: first };
  const move = v => new SceneBehavior(({ bind, time }) => bind(v, 'x', time));
  claimPosition(object, body);
  object.position = second;
  const animation = move(second);
  assert.equal(ownsPosition(object, body), false);
  assert.throws(() => claimPosition(object, body), { code: 'TIDE_POSITION_OWNER' });
  releasePosition(object, body);
  assert.throws(() => move(second), /already bound/);
  move(first).dispose();
  animation.dispose();
});

test('non-XYZ transform uses ordinary Web setters, driving just the requested channels', () => {
  const node = new Group();
  node.position.set(3, 2, 1);
  node.rotation.set(0.3, -0.2, 0.15, 'ZYX');
  const motion = new SceneBehavior(({ time, transform }) => {
    transform(node, { position: { z: time }, rotation: { y: time.neg() }, scale: { x: -0 } });
  });
  assert.equal(motion.update(0.5), 3);
  assert.deepEqual(node.position.toArray(), [3, 2, 0.5]);
  assert.deepEqual(node.rotation.toArray(), [0.3, -0.5, 0.15, 'ZYX']);
  assert.deepEqual(node.quaternion.toArray(), new Quaternion().setFromEuler(node.rotation).toArray());
  assert.deepEqual(node.scale.toArray(), [-0, 1, 1]);
  assert.equal(motion.update(0.5), 0);
  assert.equal(motion.directPoses, 0);
  assert.equal(motion.directChanges, 0);
  assert.equal(motion.poseReads, 0);
  assert.ok(!('__tidePose' in node));
  motion.dispose();
});

test('a partial pose claims the whole transform, including aliases and engine writers', async () => {
  const { claimPosition, releasePosition } = await import('../engine/position-owner.js');
  const node = new Group(), other = new Group(), writer = {};
  const create = () => new SceneBehavior(({ transform }) => transform(node, { scale: { z: 0.5 } }));
  claimPosition(node, writer);
  assert.throws(create, /already bound/);
  releasePosition(node, writer);
  const alias = new SceneBehavior(({ bind }) => bind(node.quaternion, 'w', 1));
  assert.throws(create, /already bound/);
  const fallback = new SceneBehavior(({ transform, bind, time }) => {
    assert.throws(() => transform(node, { position: { x: time } }), /already bound/);
    assert.throws(() => bind(node.quaternion, 'w', 0), /already bound/);
    transform(other, { scale: { z: time } });
  });
  assert.equal(fallback.update(2), 1);
  assert.equal(node.position.x, 0);
  fallback.dispose();
  alias.dispose();
  const motion = create();
  assert.throws(() => claimPosition(node, writer), { code: 'TIDE_POSITION_OWNER' });
  for (const [field, axis] of [['rotation', '_y'], ['position', 'x'], ['quaternion', 'z'], ['scale', 'x']])
    assert.throws(() => new SceneBehavior(({ bind }) => bind(node[field], axis, 1)), /already bound/);
  motion.dispose();
  claimPosition(node, writer);
  releasePosition(node, writer);
});

test('transform rejects malformed requests and releases the reservation on failure', () => {
  const node = new Group();
  let late;
  for (const axes of [{}, { scale: { w: 1 } }, { color: { x: 1 } }, { rotation: null }, { scale: { x: NaN } }]) {
    assert.throws(() => new SceneBehavior(({ transform }) => transform(node, axes)), TypeError);
  }
  assert.throws(() => new SceneBehavior(({ transform }) => {
    transform(node, { position: { x: 1 } });
    transform(node, { rotation: { y: 2 } });
  }), /already bound/);
  const motion = new SceneBehavior(({ transform }) => {
    late = transform;
    transform(node, { scale: { z: 1 } });
  });
  assert.throws(() => late(node, { position: { x: 3 } }), /during construction/);
  motion.dispose();
});

// Simulate the narrow host protocol to count exactly when the SDK requests
// snapshots. Rust tests exercise the packet producer and retained scene tree.
function poseHost(t, graph) {
  const saved = globalThis.__tideHost;
  t.after(() => { globalThis.__tideHost = saved; });
  globalThis.__tideHost = { createSimulation: () => ({ createBehaviorGraph: () => graph }) };
  class Tracked extends Group {}
  Object.defineProperty(Tracked, Symbol.for('tide3d.objectLayout'), {
    value: { poseFields: () => true },
  });
  const node = new Tracked();
  Object.defineProperty(node.matrix, '__tideMatrixStorage', { value: node.matrix.elements });
  return node;
}

test('direct pose snapshots are lazy, coherent, read-only and handed back before release', (t) => {
  const initial = [3, 0, -0, 0, 0, 0, 1, 1, 1, 0, 0, 0, 1];
  let reads = 0, resets = 0, frees = 0, current = 0;
  const node = poseHost(t, {
    configurePoses(rows) {
      assert.deepEqual([...rows], [...initial, -1, 1, -1, -1, 2, -1, -1, -1, -1]);
      return new Uint32Array([17]);
    },
    update(time) {
      if (current === time) return new Float64Array([2, 0, 0, 0]);
      current = time;
      return new Float64Array([2, 2, 3, 2, 0, time + 2]);
    },
    readPose(id) {
      assert.equal(frees, 0);
      assert.equal(id, 17);
      reads++;
      const value = Float64Array.from(initial);
      value[1] = value[4] = current;
      value[10] = Math.sin(current / 2);
      value[12] = Math.cos(current / 2);
      return value;
    },
    free() { frees++; },
  });
  const { position, rotation, scale, quaternion } = node;
  const target = { intensity: 0 };
  node.__tideHandle = { reset() { resets++; } };
  position.set(3, 0, -0);
  // Mimic the native SDK's accessor-backed storage.
  let y = 0;
  const get = () => y;
  Object.defineProperty(position, 'y', { configurable: true, get, set(v) { y = v; } });
  const motion = new SceneBehavior(({ transform, time, bind }) => {
    bind(target, 'intensity', time.add(2));
    transform(node, { position: { y: time }, rotation: { y: time } });
  });
  assert.equal(node.__tidePose, 17);
  assert.ok(!Object.keys(node).includes('__tidePose'));
  assert.equal(resets, 1);
  assert.equal(motion.directPoses, 1);
  assert.equal(position.y, 0);
  assert.equal(motion.update(4), 3);
  assert.equal(motion.update(2), 3);
  assert.equal(motion.directChanges, 2);
  assert.equal(target.intensity, 4);
  assert.equal(reads, 0);
  assert.deepEqual(position.toArray(), [3, 2, -0]);
  assert.equal(rotation.y, 2);
  assert.deepEqual(quaternion.toArray(), [0, Math.sin(1), 0, Math.cos(1)]);
  assert.equal(node.getWorldPosition(new Vector3()).y, 2);
  assert.equal(reads, 1);
  assert.equal(motion.poseReads, 1);
  assert.equal(motion.update(2), 0);
  assert.equal(motion.directChanges, 0);
  assert.equal(position.y, 2);
  assert.equal(reads, 1);
  for (const [target, key, value] of [
    [position, 'x', 4], [rotation, 'z', 0], [rotation, 'order', 'ZYX'],
    [scale, 'y', 2], [quaternion, 'x', 1],
  ]) assert.throws(() => { target[key] = value; }, /TIDE_TRANSFORM_OWNER/);
  motion.update(1);
  assert.equal(reads, 1);
  motion.dispose();
  motion.dispose();
  assert.equal(resets, 2);
  assert.equal(frees, 1);
  assert.equal(motion.poseReads, 2);
  assert.equal(motion.directPoses, 0);
  assert.ok(!('__tidePose' in node));
  assert.equal(Object.getOwnPropertyDescriptor(position, 'y').get, get);
  assert.equal(position.y, 1);
  assert.equal(rotation.y, 1);
  assert.equal(quaternion.y, Math.sin(0.5));
  rotation.y = 0.4;
  assert.equal(quaternion.y, Math.sin(0.2));
  quaternion.identity();
  assert.equal(rotation.y, 0);
  position.y = 0;
  assert.equal(y, 0);
});

test('a direct pose survives mixed publication and retires on residual setter failure', (t) => {
  let freed = false;
  const node = poseHost(t, {
    configurePoses: () => new Uint32Array([2]),
    update: () => new Float64Array([2, 1, 2, 1, 1, 9]),
    readPose: () => Float64Array.from([4, 0, 0, 0, 0, 0, 1, 1, 1, 0, 0, 0, 1]),
    free() { freed = true; },
  });
  const trigger = {
    get x() { return 0; },
    set x(_) {
      assert.equal(node.position.x, 4);
      throw Error('stop publishing');
    },
  };
  const motion = new SceneBehavior(({ transform, bind }) => {
    transform(node, { position: { x: 4 } });
    bind(trigger, 'x', 9);
  });
  assert.throws(() => motion.update(0), /stop publishing/);
  assert.ok(freed);
  assert.equal(motion.directPoses, 0);
  assert.equal(node.position.x, 4);
  assert.ok(!('__tidePose' in node));
  node.position.x = 5;
});

test('Web shares retained local matrices from Wasm memory with zero copies and survives memory.grow', async (t) => {
  const { updateWebWorld, isFreshWebPose } = await import('./pose-matrices.js');
  const write = t.mock.method(BehaviorGraph.prototype, 'writePoseMatrices');
  const ptr = t.mock.method(BehaviorGraph.prototype, 'poseMatricesPtr');
  const read = t.mock.method(BehaviorGraph.prototype, 'readPose');
  const root = new Group(), branch = new Group(), a = new Mesh(), b = new Group();
  root.add(a, branch);
  branch.add(b);
  branch.position.x = 7;
  const original = a.updateMatrix;
  const alias = a.position;
  const elements = a.matrix.elements;
  const graph = new SceneBehavior(({ time, transform }) => {
    transform(a, { position: { x: time } });
    transform(b, { rotation: { y: time }, position: { x: time }, scale: { z: -2 } });
  });
  assert.equal(graph.directPoses, 2);
  const draw = () => {
    const stats = { poseResolved: 0, poseChanged: 0, poseMatrixBytes: 0 };
    updateWebWorld(root, stats);
    return stats;
  };
  graph.update(0.2);
  graph.update(1.5);
  assert.equal(write.mock.callCount(), 0);
  assert.equal(ptr.mock.callCount(), 0);
  assert.deepEqual(draw(), { poseResolved: 2, poseChanged: 2, poseMatrixBytes: 0 });
  assert.equal(write.mock.callCount(), 0);
  assert.equal(ptr.mock.callCount(), 1);
  assert.equal(read.mock.callCount(), 0);
  assert.equal(isFreshWebPose(a), true);
  assert.strictEqual(elements, a.matrix.elements);
  assert.equal(elements[12], 1.5);
  assert.equal(b.matrixWorld.elements[12], 8.5);
  assert.equal(b.matrix.elements[6], 0);
  assert(Math.abs(b.matrix.elements[10] + 2 * Math.cos(1.5)) < 1e-13);
  assert.deepEqual(draw(), { poseResolved: 2, poseChanged: 0, poseMatrixBytes: 0 });
  elements[12] = 99;
  assert.equal(draw().poseChanged, 1);
  assert.equal(elements[12], 1.5);
  // Growing Wasm memory detaches the previous ArrayBuffer; both matrix and
  // pose-value views must rebind cleanly without throwing or losing values.
  const sim = new Simulation();
  const probe = sim.createBehaviorGraph(new Float64Array([1, 0, 1, 0, 0]), new Uint32Array([0]));
  const memory = probe.poseMemory();
  probe.free();
  sim.free();
  memory.grow(1);
  branch.add(a);
  graph.update(0.25);
  assert.equal(a.getWorldPosition(new Vector3()).x, 7.25);
  assert.equal(draw().poseMatrixBytes, 0);
  assert.equal(ptr.mock.callCount(), 2);
  assert.equal(read.mock.callCount(), 0);
  assert.equal(alias.x, 0.25);
  assert.equal(graph.poseReads, 1);
  memory.grow(1);
  graph.update(0.75);
  assert.equal(alias.x, 0.75);
  assert.equal(graph.poseReads, 2);
  assert.equal(read.mock.callCount(), 0);
  assert.throws(() => { alias.z = 42; }, /TIDE_TRANSFORM_OWNER/);
  graph.dispose();
  assert.strictEqual(a.updateMatrix, original);
  assert.strictEqual(alias, a.position);
  assert.equal(isFreshWebPose(a), false);
  alias.x = 1;
  assert.equal(draw().poseResolved, 0);
  assert.equal(a.matrixWorld.elements[12], 8);
});

test('Web falls back to writePoseMatrices when direct Wasm memory is unavailable', async (t) => {
  const { updateWebWorld } = await import('./pose-matrices.js');
  const saved = globalThis.__tideHost;
  t.after(() => { globalThis.__tideHost = saved; });
  let writes = 0;
  let current = 0;
  globalThis.__tideHost = {
    createSimulation: () => ({
      createBehaviorGraph: () => ({
        configurePoses: () => new Uint32Array([9]),
        update(time) {
          current = time;
          return new Float64Array([2, 1, 1, 1]);
        },
        readPose: () => Float64Array.from([current, 0, 0, 0, 0, 0, 1, 1, 1, 0, 0, 0, 1]),
        writePoseMatrices(out) {
          writes++;
          out.set([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, current, 0, 0, 1]);
        },
        free() {},
      }),
    }),
  };
  const root = new Group(), mesh = new Mesh();
  root.add(mesh);
  const graph = new SceneBehavior(({ time, transform }) => {
    transform(mesh, { position: { x: time } });
  });
  graph.update(4.5);
  const stats = { poseResolved: 0, poseChanged: 0, poseMatrixBytes: 0 };
  updateWebWorld(root, stats);
  assert.deepEqual(stats, { poseResolved: 1, poseChanged: 1, poseMatrixBytes: 128 });
  assert.equal(writes, 1);
  assert.equal(mesh.matrixWorld.elements[12], 4.5);
  graph.dispose();
});

test('Web leaves manual, pivoted and custom local composition under script control', () => {
  const manual = new Group(), pivot = new Group(), custom = new Group(), ordinary = new Group();
  manual.matrixAutoUpdate = false;
  pivot.pivot = new Vector3(2, 1, 0);
  let calls = 0;
  custom.updateMatrix = function () { calls++; Group.prototype.updateMatrix.call(this); };
  const graph = new SceneBehavior(({ time, transform }) => {
    for (const node of [manual, pivot, custom, ordinary]) transform(node, { position: { x: time } });
  });
  graph.update(3);
  assert.equal(graph.directPoses, 1);
  assert.equal(graph.directChanges, 1);
  custom.updateMatrixWorld();
  assert.equal(calls, 1);
  assert.equal(custom.matrixWorld.elements[12], 3);
  assert.equal(manual.matrix.elements[12], 0);
  assert.equal(manual.position.x, 3);
  assert.equal(pivot.position.x, 3);
  assert.equal(graph.poseReads, 0);
  graph.dispose();
});
