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

test('keep cold uploads separate from per-tick native work and expose startup measurements', () => {
  const startup = { hostMs: 1, evalMs: 2, jobsMs: 7, collectMs: 0.5, sourceBytes: 5000 };
  const quickJsEnd = { objects: 23, allocatedBytes: 512 };
  const result = profile({
    debug: false,
    frames: 2,
    warmup: 1,
    cpu: [10],
    completion: [12],
    startup,
    quickJsEnd,
    trace: [
      { tick: 0, passes: [{ canvasUploadBytes: 8192, matrixWrites: 32 }] },
      {
        tick: 1,
        cpuMs: 10,
        stepMs: 8,
        passes: [
          { matrixWrites: 2, matrixSkins: 1, nativeCullTests: 16, canvasUploadBytes: 4 },
          { matrixWrites: 0, matrixSkins: 0, nativeCullTests: 20, canvasUploadBytes: 0 },
        ],
      },
    ],
  });
  assert.deepEqual(result.startup, startup);
  assert.deepEqual(result.quickJsEnd, quickJsEnd);
  assert.deepEqual(result.perTick.matrixWrites, { p50: 2, p95: 2 });
  assert.equal(result.perTick.matrixSkins.p50, 1);
  assert.equal(result.perTick.nativeCullTests.p50, 36);
  assert.equal(result.perTick.nativeCulled, null);
  assert.equal(result.perTick.canvasUploadBytes.p50, 4);
  assert.equal(result.includingWarmup.canvasUploadBytes, 8196);
});
