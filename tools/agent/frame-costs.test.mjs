import assert from 'node:assert/strict';
import test from 'node:test';
import { frameCosts } from './frame-costs.mjs';

test('costs account for coincident CPU and wait samples with scoped uploads', () => {
  const profile = {
    cpuMs: { samples: [10, 2, 1, 4, 1] },
    queueMs: { samples: [15, 3, 1, 4, 7] },
    callbackMs: [2, 1, 1, 2, 1],
    submitMs: [0, 0.25, 0, 0.5, 0],
    frameUploads: [null, null, [1, 1, 2, 1, 3, 1, 0, 0, 0, 0, 32, 2], null, null],
    colorPassMs: [8, 1, null, 0, 2],
  };
  const result = frameCosts(profile, 1);
  assert.deepEqual(result.middleHalf, {
    frames: 2,
    fullMs: 3.5,
    cpuMs: 3,
    waitMs: 0.5,
    callbackMs: 1.5,
    hostEncodeMs: 1.125,
    submitMs: 0.375,
  });
  assert.equal(result.uploads.measuredFrames, 1);
  assert.deepEqual(result.uploads.texture, { bytes: 32, writes: 2 });
  assert.deepEqual(result.colorPass, { frames: 2, meanMs: 1.5 });
  assert.equal(
    frameCosts({ cpuMs: profile.cpuMs, queueMs: profile.queueMs }, 0).mean.callbackMs,
    null,
  );
  assert.throws(() => frameCosts({ ...profile, submitMs: [0] }, 0));
  assert.throws(() =>
    frameCosts({ ...profile, queueMs: profile.cpuMs, callbackMs: [2, 1, 1, 4, 1] }, 0),
  );
});
