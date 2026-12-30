import { test } from 'node:test';
import assert from 'node:assert/strict';
import { visits, aggregate } from './visits.mjs';
test('rotate chapters and omit both the first visit and between-frame diagnostics from re-entry', () => {
  const order = [3, 2];
  const sample = {
    starts: [0, 50, 100, 150, 200, 250, 300, 350],
    groups: [36, 52, 134, 153, 208, 251, 317, 352],
    submit: [30, 1, 25, 2, 4, 0.5, 6, 1],
  };
  const blocks = visits(sample, { order, span: 2 }, 2);
  assert.deepEqual(
    blocks.map((b) => b.chapter),
    [3, 2, 3, 2],
  );
  const [a, b] = aggregate([{ mode: 'test', blocks }]);
  assert.equal(a.firstVisit, 34);
  assert.equal(a.reentry, 17);
  assert.equal(a.over, 1);
  assert.equal(b.over, 0);
  assert.equal(b.reentrySubmit, 4);
  assert.equal(b.steady, 1);
  assert.equal(b.update, null);
  assert.throws(() => visits({ ...sample, probe: [] }, { order, span: 2 }, 2));
  assert.throws(() => visits(sample, { order, span: 3 }, 2));
});
