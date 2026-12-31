import assert from 'node:assert/strict';

// A and D both play the game. Their visual outputs are independently observed,
// never fed into the other implementation. JS and Rust libm can differ by ulps.
export function comparePresentation(reference, actual, initialA = [], initialD = []) {
  const a = JSON.parse(reference), d = JSON.parse(actual);
  assert.deepEqual(d.initial, a.initial, 'Different initial scene or interface');
  assert.equal(d.frames.length, a.frames.length);
  let maxError = 0, changes = 0;
  for (let i = -1; i < a.frames.length; i++) {
    const [rows, panels] = i < 0 ? [initialA, []] : a.frames[i];
    const [other, ui] = i < 0 ? [initialD, []] : d.frames[i];
    const tick = 'tick ' + (i + 1);
    assert.deepEqual(ui, panels, 'HUD drift at ' + tick);
    assert.equal(other.length, rows.length, 'Different channel count at ' + tick);
    for (let j = 0; j < rows.length; j++) {
      const [id, value] = rows[j], [channel, result] = other[j];
      assert.equal(channel, id, 'Different channel at ' + tick);
      if (i >= 0) changes++;
      // Require exact booleans, masks, instance versions and packed attributes.
      const exact = typeof value !== 'number' && !Array.isArray(value)
        || (Array.isArray(value) && Array.isArray(value[1]));
      if (exact) {
        assert.deepEqual(result, value, tick + ', channel ' + id);
        continue;
      }
      assert.equal(Array.isArray(value), Array.isArray(result));
      const left = Array.isArray(value) ? value : [value];
      const right = Array.isArray(result) ? result : [result];
      assert.equal(left.length, right.length);
      for (let k = 0; k < left.length; k++) {
        const error = Math.abs(left[k] - right[k]);
        if (!Number.isFinite(left[k]) || !Number.isFinite(right[k]) || error > 1e-12)
          assert.fail(tick + ', channel ' + id + ', component ' + k + ': ' + left[k] + ' vs ' + right[k]);
        maxError = Math.max(maxError, error);
      }
    }
  }
  return { initial: initialA.length, frames: a.frames.length, changes, maxError };
}

export const fourWay = ['ABDC', 'BCAD', 'CDBA', 'DACB'];

// Payload only. Count calls to readPose separately from the scalar graph
// update. Neither the initial binding nor readback at disposal is a frame.
export function behaviorPayload({ updates, writes, directPoses, directChanges, published, poseReads }) {
  for (const n of [updates, writes, directPoses, directChanges, published, poseReads])
    assert(Number.isSafeInteger(n) && n >= 0, 'Invalid behavior counter');
  assert.equal(writes, directChanges + published);
  if (!directPoses) assert.equal(directChanges + poseReads, 0);
  // v1 sends three header words, v2 adds one retained change count.
  const updateBytes = (updates * (directPoses ? 4 : 3) + published * 2) * 8;
  const snapshotBytes = poseReads * 13 * 8;
  return { updateBytes, snapshotBytes, totalBytes: updateBytes + snapshotBytes };
}
