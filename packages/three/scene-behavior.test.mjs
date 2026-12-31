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
