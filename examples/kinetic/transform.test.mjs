import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { checkMatrices, compile, measure } from './transform.mjs';

test('Rust writes all matrix components in scene order, including partial rows', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'tide-kinetic-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const binary = compile(dir);
  for (const count of [1, 229, 5000]) {
    const { parity, rustMs } = measure(binary, count, 8, 2, [3.75, 0, 1 / 60]);
    assert.equal(parity.matrices, count * 3);
    assert.equal(parity.floats, count * 3 * 16);
    assert.ok(parity.maxAbs <= 1e-5);
    assert.ok(rustMs.p50 >= 0 && rustMs.p95 >= rustMs.p50);
  }
});

test('the comparator rejects incomplete and non-finite matrix streams', () => {
  assert.throws(() => checkMatrices(Buffer.alloc(63), 1, [0]), assert.AssertionError);
  const bytes = Buffer.alloc(64);
  bytes.writeFloatLE(NaN, 60);
  assert.throws(() => checkMatrices(bytes, 1, [0]), /instance=0 maxAbs=NaN/);
});
