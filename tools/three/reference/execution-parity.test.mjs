import test from 'node:test';
import assert from 'node:assert/strict';
import { comparePresentation, fourWay } from './execution-parity.mjs';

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
