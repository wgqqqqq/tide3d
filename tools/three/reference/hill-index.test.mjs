import assert from 'node:assert/strict';
import { test } from 'node:test';
import { connectHillIndex } from './hill-index.mjs';

test('terrain adapter preserves source order inside cells and audits every hit', () => {
  const samples = [
    { x: 9, z: 1 },
    { x: -1, z: 9 },
    { x: -3, z: 5 },
    { x: -2, z: -2 },
  ];
  const byCell = [samples[3], samples[1], samples[2], samples[0]];
  const project = (sample) => ({ sample, dist: 1, lat: 0 });
  const original = {
    bounds: {},
    nearest: () => project(byCell[0]),
    query: () => byCell.map(project),
  };
  class Index {
    isNative = true;
    constructor(xy) {
      assert.deepEqual(xy, Float64Array.of(-2, -2, -1, 9, -3, 5, 9, 1));
    }
    nearest() {
      return 0;
    }
    within() {
      return Uint32Array.of(0, 1, 2, 3);
    }
  }
  const report = {
    mode: 'verify',
    checkedQueries: 0,
    checkedHits: 0,
    nearest: 0,
    radius: 0,
    candidates: 0,
    mismatches: 0,
  };
  const index = connectHillIndex(original, samples, project, Index, report);
  assert.equal(index.bounds, original.bounds);
  assert.equal(index.nearest(0, 0).sample, samples[3]);
  assert.deepEqual(index.query(0, 0, 20), original.query());
  assert.equal(report.checkedQueries, 2);
  assert.equal(report.checkedHits, 5);
  assert.equal(report.mismatches, 0);
  original.query = () => byCell.map(project).reverse();
  assert.throws(() => index.query(0, 0, 20), /order/);
  assert.equal(report.mismatches, 1);
});

test('old hosts keep the original index and cannot claim a verified native path', () => {
  const original = {};
  const fallback = {};
  class NoNative {}
  assert.equal(connectHillIndex(original, [], null, NoNative, fallback), original);
  assert.equal(fallback.path, 'fallback');
  assert.throws(
    () => connectHillIndex(original, [], null, NoNative, { mode: 'verify' }),
    /Missing native/,
  );
});
