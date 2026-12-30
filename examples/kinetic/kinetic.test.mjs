import assert from 'node:assert/strict';
import test from 'node:test';
import { T, capture } from './reference.mjs';

test('default workload animates all 5000 scales and replays any frame exactly', () => {
  assert.equal(T.REVISION, '188');
  const draw = capture();
  const { bands } = draw(1.25);
  assert.equal(bands.length, 50);
  assert.ok(bands.every((b) => b.count === 100 && b.material.isMeshStandardMaterial));
  assert.equal(new Set(bands.map((b) => b.geometry)).size, 1);
  assert.equal(new Set(bands.map((b) => b.material)).size, 11);
  const state = bands.map((b) => ({
    version: b.instanceMatrix.version,
    matrices: b.instanceMatrix.array.slice(),
  }));
  const next = draw(1.25 + 1 / 60);
  for (const [j, band] of next.bands.entries()) {
    assert.equal(band, bands[j]);
    assert.equal(band.instanceMatrix.version, state[j].version + 1);
    const updated = band.instanceMatrix.array;
    for (let i = 0; i < updated.length; i += 16) {
      assert.notDeepEqual(
        updated.subarray(i + 12, i + 15),
        state[j].matrices.subarray(i + 12, i + 15),
      );
    }
  }
  const replay = draw(1.25);
  for (const [j, band] of replay.bands.entries()) {
    assert.deepEqual(band.instanceMatrix.array, state[j].matrices);
  }
});

test('all instance centres stay in frame after resizing or changing the count', () => {
  const position = new T.Vector3();
  for (const count of [1, 229, 5000, 20003]) {
    const draw = capture(count);
    for (const [t, w, h] of [
      [0, 960, 540],
      [1.25, 390, 844],
      [3.75, 960, 540],
    ]) {
      const { camera, bands } = draw(t, w, h);
      assert.equal(
        bands.reduce((total, b) => total + b.count, 0),
        count,
      );
      for (const band of bands) {
        for (let i = 0; i < band.count; i++) {
          position.fromArray(band.instanceMatrix.array, 16 * i + 12).project(camera);
          assert.ok(Math.max(Math.abs(position.x), Math.abs(position.y), Math.abs(position.z)) < 1);
        }
      }
    }
  }
  for (const count of [0, -1, 0.5, NaN, Infinity]) assert.throws(() => capture(count), RangeError);
});
