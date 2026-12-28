import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { test } from 'node:test';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const core = pathToFileURL(
  resolve(process.env.THREE_DIR || '../three.js', 'build/three.core.js'),
).href;
registerHooks({
  resolve(id, context, next) {
    if (id === './three.core.js') return { shortCircuit: true, url: core };
    return next(id, context);
  },
});
const T = await import(core);
const { heightfieldGeometry, geometryStats } = await import('../../../packages/three/geometry.js');

test('heightfield fallback has equal seams and editable Three.js attributes', () => {
  const options = { segments: 32, seed: 9 };
  const a = heightfieldGeometry(64, 64, { ...options, origin: [-64, 0] });
  const b = heightfieldGeometry(64, 64, options);
  assert.ok(a instanceof T.BufferGeometry);
  assert.ok(a.index.array instanceof Uint16Array);
  assert.equal(a.index.count, 6 * 32 * 32);
  assert.equal(a.attributes.uv.count, 33 * 33);
  const at = (attr, i) => new T.Vector3().fromBufferAttribute(attr, i);
  for (let row = 0; row <= 32; row++) {
    for (const attr of ['position', 'normal']) {
      const v = at(a.attributes[attr], row * 33 + 32);
      assert.deepEqual(v, at(b.attributes[attr], row * 33));
      if (attr === 'normal') assert.ok(Math.abs(v.length() - 1) < 1e-6 && v.y > 0);
    }
  }
  const original = a.attributes.position;
  a.translate(1, 0, 0);
  assert.equal(a.attributes.position, original);
  assert.equal(original.getX(0), -63);
  assert.equal(geometryStats().heightfields, 0);
});

test('imported elevations are read once, validated and indexed without restart collisions', () => {
  const input = new Float32Array([99, 3, 5, 3, 5, -99]).subarray(1, 5);
  const g = heightfieldGeometry(2, 1, { segments: 1, heights: input });
  input.fill(0);
  assert.deepEqual([...g.attributes.position.array], [0, 3, 0, 2, 5, 0, 0, 3, 1, 2, 5, 1]);
  assert.deepEqual([...g.index.array], [0, 2, 1, 2, 3, 1]);
  const large = heightfieldGeometry(1, 1, {
    segments: 255,
    heights: new Float32Array(65536),
  });
  assert.ok(large.index.array instanceof Uint32Array);
  assert.equal(large.index.array.at(-2), 65535);
  for (const params of [
    { segments: -1 },
    { seed: 1.25 },
    { origin: [Infinity, 0] },
    { heights: input },
    { segments: 1, heights: [0, 0, 0, 0] },
    { segments: 1, heights: new Float32Array([0, 1, 2, NaN]) },
  ])
    assert.throws(() => heightfieldGeometry(1, 1, params), RangeError);
});

test('road profiles grade both sides of tile edges, preserve inputs and blend shoulders', () => {
  const points = new Float32Array([99, -32, 4, 15, 32, 4, 15, 99]).subarray(1, 7);
  const road = { points, width: 2, shoulder: 2 };
  const a = heightfieldGeometry(32, 32, { segments: 32, origin: [-32, 0], road });
  const b = heightfieldGeometry(32, 32, { segments: 32, road });
  for (const key of ['position', 'normal']) {
    for (let z = 0; z <= 32; z++) {
      const edge = (tile, i) =>
        new T.Vector3().fromBufferAttribute(tile.attributes[key], z * 33 + i);
      assert.deepEqual(edge(a, 32), edge(b, 0));
    }
  }
  const heights = new Float32Array(1089);
  const g = heightfieldGeometry(32, 32, { segments: 32, heights, road });
  assert.deepEqual(
    [15, 16, 17, 18].map((z) => g.attributes.position.getY(z * 33)),
    [4, 4, 2, 0],
  );
  assert.ok(heights.every((v) => v === 0));
  assert.deepEqual([...points], [-32, 4, 15, 32, 4, 15]);
  for (const opt of [
    { points: new Float32Array(6) },
    { width: 0 },
    { shoulder: -1 },
    { points: new Float32Array([0, 1, 1, 3, NaN, 0]) },
  ])
    assert.throws(() => heightfieldGeometry(2, 2, { road: { ...road, ...opt } }), RangeError);
});

test('static point queries preserve input order, subarrays and ties', async () => {
  const { PointIndex2D } = await import('../../../packages/three/geometry.js');
  const xy = new Float64Array([33, 1, 0, 0, -1, -1, 0, 1, 0, 99]).subarray(1, 9);
  const index = new PointIndex2D(xy);
  xy.fill(8);
  assert.equal(index.isNative, false);
  assert.equal(index.nearest(0, 0), 0);
  assert.deepEqual(index.within(0, 0, 1), Uint32Array.of(0, 1, 2, 3));
  assert.deepEqual(index.within(1, 0, 0), Uint32Array.of(0, 3));
  assert.deepEqual(
    index.nearestBatch(Float64Array.of(-9, 0, 0, -1, 1, 0)),
    Uint32Array.of(2, 1, 0),
  );
  assert.deepEqual(index.nearestBatch(new Float64Array()), new Uint32Array());
  for (const xy of [[], [1], [NaN, 0], [1e10, 0]])
    assert.throws(() => new PointIndex2D(new Float64Array(xy)), RangeError);
  assert.throws(() => index.nearest(0, Infinity), RangeError);
  assert.throws(() => index.within(0, 0, -1), RangeError);
  assert.throws(() => index.nearestBatch(Float64Array.of(0)), RangeError);
});
