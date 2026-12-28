import { test } from 'node:test';
import assert from 'node:assert/strict';
import { profile } from './profile.mjs';
test('sum passes per tick, include cold packing and preserve unavailable phases', () => {
  const r = {
    debug: false,
    frames: 3,
    warmup: 1,
    cpu: [10, 20],
    completion: [12, 24],
    trace: [
      { tick: 0, passes: [{ packedVertices: 30, matrixMs: 300 }] },
      {
        tick: 1,
        cpuMs: 10,
        stepMs: 8,
        passes: [
          { matrixMs: 2, batchMs: 1 },
          { matrixMs: 3, batchMs: null },
        ],
      },
      { tick: 2, cpuMs: 20, stepMs: 15, passes: [{ matrixMs: 7, batchMs: 2 }] },
    ],
  };
  const result = profile(r);
  assert.deepEqual(result.perTick.matrixMs, { p50: 6, p95: 7 });
  assert.equal(result.perTick.batchMs, null);
  assert.equal(result.includingWarmup.packedVertices, 30);
  assert.throws(() => profile({ ...r, completion: [1, 2] }));
});
