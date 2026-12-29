// Runs without a canvas after tools/three/build.mjs. Both implementations must
// settle the same voyages even when no renderer is consuming the transforms.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { initSync, Simulation } from '../../../target/tide3d-three/backend.js';
import { Traffic } from '../../../packages/engine/traffic.js';
import { Traffic as Control } from './vanilla-traffic.js';

initSync({ module: await readFile('target/tide3d-three/backend_bg.wasm') });
globalThis.__tideHost = { createSimulation: () => new Simulation() };

test('independent JS and Wasm traffic agree on headways, detours, arrivals and transforms', () => {
  for (const count of [0, 1, 24, 48, 145, 8192]) {
    const options = { count };
    const traffic = new Traffic(options);
    const reference = new Control(options);
    for (let i = 0; i < 300; i++) {
      const closed = i >= 35 && i < 240;
      assert.deepEqual(traffic.step(closed), reference.step(closed));
      if (i % 29 === 0) {
        assert.deepEqual(traffic.snapshot(), reference.snapshot());
        assert.deepEqual(traffic.matrices, reference.matrices);
      }
    }
    assert.equal(traffic.stats.moving, count);
    if (count >= 24) {
      assert.ok(traffic.stats.detours > 0 && traffic.stats.deliveries > 0);
      assert.ok(traffic.stats.yielding > 0);
    }
    const restored = new Traffic(options, reference.snapshot());
    assert.deepEqual(restored.stats, traffic.stats);
    assert.deepEqual(restored.step(false), reference.step(false));
    const control = new Control(options, traffic.snapshot());
    assert.deepEqual(control.step(false), traffic.step(false));
    restored.dispose();
    control.dispose();
    traffic.dispose();
    reference.dispose();
  }
});

test('traffic rejects damaged saves and invalid settings, dispose is idempotent', () => {
  const options = { count: 24 };
  const traffic = new Traffic(options);
  assert.throws(() => new Traffic({ count: -1 }), /count/);
  assert.throws(() => new Traffic({ count: 65537 }), /count/);
  assert.throws(() => new Traffic({ count: 1, scale: 0 }), /layout/);
  const save = traffic.snapshot();
  save[12]++;
  assert.throws(() => new Traffic(options, save), /snapshot/);
  assert.throws(() => new Traffic({ count: 0 }, save), /snapshot/);
  assert.throws(() => traffic.step(1), /boolean/);
  traffic.dispose();
  traffic.dispose();
  assert.throws(() => traffic.snapshot(), /disposed/);
});

test('a closure changes throughput without overlapping 2.6 by 0.8 hulls', () => {
  // Separating-axis test on *rendered* footprints, including merges and U-turns.
  function separated(m, i, j) {
    const x = m[i + 12] - m[j + 12],
      z = m[i + 14] - m[j + 14];
    if (x * x + z * z > 2.6 ** 2 + 0.8 ** 2) return true;
    const a = m[i],
      b = m[i + 2],
      c = m[j],
      d = m[j + 2];
    const cos = Math.abs(a * c + b * d),
      sin = Math.abs(a * d - b * c);
    const width = 0.4 * (1 + cos) + 1.3 * sin;
    const length = 1.3 * (1 + cos) + 0.4 * sin;
    return (
      Math.abs(a * x + b * z) >= width ||
      Math.abs(c * x + d * z) >= width ||
      Math.abs(a * z - b * x) >= length ||
      Math.abs(c * z - d * x) >= length
    );
  }
  const deliveries = [false, true].map((closed) => {
    const traffic = new Traffic({ count: 48 });
    const control = new Control({ count: 48 });
    try {
      for (let n = 0; n < 2400; n++) {
        assert.deepEqual(traffic.step(closed), control.step(closed));
        const m = traffic.matrices;
        for (let i = 0; i < m.length; i += 16) {
          for (let j = i + 16; j < m.length; j += 16) {
            if (!separated(m, i, j)) assert.fail('Overlap at step ' + traffic.stats.tick);
          }
        }
      }
      return traffic.stats.deliveries;
    } finally {
      traffic.dispose();
      control.dispose();
    }
  });
  assert.deepEqual(deliveries, [98, 86]);
});
