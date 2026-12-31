import test from 'node:test';
import assert from 'node:assert/strict';
import { behaviorPayload, comparePresentation, fourWay } from './execution-parity.mjs';

test('presentation checks cover intermediate ticks, channel IDs, HUD and attributes', () => {
  function tape({ id = 0, x = 1, flag = true, attr = 1, panels = [] } = {}) {
    const rows = [[id, [x, 1, 2]], [1, flag], [2, [4, [attr]]]];
    return JSON.stringify({ initial: [1], frames: [[rows, panels], [[], []]] });
  }
  assert.equal(comparePresentation(tape(), tape({ x: 1 + Number.EPSILON })).changes, 3);
  assert.throws(() => comparePresentation(tape(), tape(), [[0, [0, 1, 0]]], [[0, [0, 2, 0]]]));
  for (const diff of [{ id: 9 }, { x: 1.001 }, { x: null }, { flag: 1 },
    { attr: 1 + Number.EPSILON }, { panels: [['clear']] }]) {
    assert.throws(() => comparePresentation(tape(), tape(diff)));
  }
});

test('ABCD balances position and predecessor for each mode', () => {
  for (let i = 0; i < 4; i++)
    assert.equal(fourWay.map(row => row[i]).sort().join(''), 'ABCD');
  const pairs = fourWay.flatMap(row => [0, 1, 2].map(i => row.slice(i, i+2)));
  assert.equal(new Set(pairs).size, 12);
});

test('pose traffic counts requested snapshots and all residual values, even on mixed graphs', () => {
  const ordinary = { updates: 2, writes: 5, published: 5, directPoses: 0, directChanges: 0, poseReads: 0 };
  assert.deepEqual(behaviorPayload(ordinary), { updateBytes: 128, snapshotBytes: 0, totalBytes: 128 });
  const mixed = { ...ordinary, directPoses: 1, directChanges: 4, published: 1, poseReads: 1 };
  assert.deepEqual(behaviorPayload(mixed), { updateBytes: 80, snapshotBytes: 104, totalBytes: 184 });
  assert.throws(() => behaviorPayload({ ...mixed, published: 2 }));
  assert.throws(() => behaviorPayload({ ...ordinary, poseReads: 1 }));
  assert.throws(() => behaviorPayload({ ...mixed, poseReads: -1 }));
});
