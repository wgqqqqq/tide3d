// Runs without a canvas after tools/three/build.mjs. Both implementations must
// settle the same voyages even when no renderer is consuming the transforms.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { initSync, Simulation } from '../../../target/tide3d-three/backend.js';
import { MirroredCircuit } from '../../../packages/engine/traffic.js';
import { Traffic as Control } from './vanilla-traffic.js';

initSync({ module: await readFile('target/tide3d-three/backend_bg.wasm') });
globalThis.__tideHost = { createSimulation: () => new Simulation() };

test('independent JS and Wasm traffic agree on headways, detours, arrivals and transforms', () => {
  for (const count of [0, 1, 24, 48, 145, 8192]) {
    const options = { count };
    const traffic = new MirroredCircuit(options);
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
    const restored = new MirroredCircuit(options, reference.snapshot());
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
  const traffic = new MirroredCircuit(options);
  assert.throws(() => new MirroredCircuit({ count: -1 }), /count/);
  assert.throws(() => new MirroredCircuit({ count: 65537 }), /count/);
  assert.throws(() => new MirroredCircuit({ count: 1, scale: 0 }), /layout/);
  const save = traffic.snapshot();
  save[12]++;
  assert.throws(() => new MirroredCircuit(options, save), /snapshot/);
  assert.throws(() => new MirroredCircuit({ count: 0 }, save), /snapshot/);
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
    const traffic = new MirroredCircuit({ count: 48 });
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

// Frozen from 49f46c4:tools/three/reference/vanilla-traffic.js. Run these
// options from tick 0 with the edge closed only on tick 29. The inputs are
// literal v1 saves so a change to both current implementations cannot hide a
// migration failure. Pose rows hold matrix elements [0, 2, 12, 14].
test('v1 traffic resumes at the fork, delivers once and rejoins after reopening', (t) => {
  const options = { count: 3, origin: [-4, 0.75, 7], scale: 1.5 };
  const atFork = [1, 3, 28, 0, 0, 0, 0, 0, 0, 3, 0, 16185517, 14940, 55852, 96765];
  const diverted = [1, 3, 29, 0, 0, 0, 1, 0, 0, 3, 0, 1023971879, 1063621, 55974, 96904];
  const matrices = (...rows) =>
    new Float32Array(
      rows.flatMap(([a, b, x, z]) => [a, 0, b, 0, 0, 1.5, 0, 0, -b, 0, a, 0, x, 0.75, z, 1]),
    );

  const first = new MirroredCircuit(options, atFork);
  t.after(() => first.dispose());
  assert.deepEqual(first.snapshot(), atFork);
  assert.equal(first.step(true).detours, 1);
  assert.deepEqual(first.snapshot(), diverted);

  const restored = new MirroredCircuit(options, diverted);
  t.after(() => restored.dispose());
  assert.deepEqual(
    restored.matrices,
    matrices(
      [1.4998762607574463, 0.019263451918959618, 0.2754347622394562, -40.24250030517578],
      [1.5, 0, 0.275, -101.636],
      [-1.5, -0, 4.625, -47.4515],
    ),
  );
  assert.equal(restored.step(false).delivered, 0);
  assert.equal(restored.step(false).delivered, 1);
  assert.deepEqual(
    restored.snapshot(),
    [1, 3, 31, 0, 1, 0, 1, 0, 1, 3, 0, 1024114261, 1063761, 56218, 97182],
  );
  assert.deepEqual(
    restored.matrices,
    matrices(
      [1.4980294704437256, 0.07686185091733932, 0.28221026062965393, -40.45249938964844],
      [1.495035171508789, 0.12194253504276276, 0.28219908475875854, -102.00181579589844],
      [-1.5, -0, 4.625, -47.0345],
    ),
  );
  for (let tick = 32; tick <= 286; tick++) restored.step(false);
  assert.deepEqual(
    restored.snapshot(),
    [1, 3, 286, 0, 1, 0, 1, 0, 0, 3, 0, 34465120, 33035, 87328, 11317],
  );
  assert.deepEqual(
    restored.matrices,
    matrices([1.5, 0, 0.275, -67.2275], [-1.5, -0, 4.625, -61.8155], [1.5, 0, 0.275, -34.6505]),
  );
});
