// Run with Node 22.18+ (native TypeScript stripping).
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  cooldown,
  defend,
  initialWatch,
  raidAt,
  result,
  validWatch,
} from '../../../examples/tide-harbor/watch.ts';

test('an exact 18 m hit counts on the last tick, even after missing the previous wave', () => {
  const s = { ...initialWatch, x: 820, z: -80 };
  defend(s, 899, false);
  assert.equal(s.hp, 2);
  assert.equal(raidAt(s, 1439), null);
  assert.equal(raidAt(s, 1440).distance, 18);
  defend(s, 1799, true);
  assert.equal(s.hp, 2);
  assert.equal(s.lastRepelledWave, 2);
  assert.equal(s.repelled, 1);
  assert.equal(validWatch(s, 1799), true);
  assert.equal(raidAt(s, 1800), null);
  assert.equal(validWatch(s, 1800), true);
  defend(s, 2699, false);
  assert.equal(s.hp, 1);
});

test('a swing at 18.1 m spends the cooldown, even on reload', () => {
  const s = { ...initialWatch, x: 181, z: 80 };
  defend(s, 540, true);
  assert.equal(s.repelled, 0);
  const loaded = JSON.parse(JSON.stringify(s));
  assert.equal(validWatch(loaded, 540), true);
  loaded.x = 180;
  defend(loaded, 563, true);
  assert.equal(loaded.repelled, 0);
  assert.equal(cooldown(loaded, 563), 1);
  defend(loaded, 564, true);
  assert.equal(loaded.repelled, 1);
  assert.equal(raidAt(loaded, 588), null);
  assert.equal(validWatch(loaded, 588), true);
});

test('reject impossible saved health, wave credit, cooldown or ignition', () => {
  const s = { ...initialWatch, x: 0, z: 0 };
  assert.equal(validWatch(s, 0), true);
  assert.equal(validWatch({ ...s, lastStrikeTick: 550 }, 540), false);
  assert.equal(validWatch({ ...s, hp: 2 }, 898), false);
  assert.equal(validWatch({ ...s, repelled: 1, lastRepelledWave: 1 }, 899), false);
  assert.equal(validWatch({ ...s, ignited: 540 }, 540), false);
  assert.equal(validWatch({ ...s, ignited: 540 }, 540, 541), false);
  assert.equal(validWatch({ ...s, hp: 0, ignited: 2699 }, 2699, 1286), false);
  for (const tick of [899, 1799, 2699]) defend(s, tick, false);
  assert.equal(result(s), 'lost');
  assert.equal(validWatch(s, 2699, 1286), true);
});

test('four distinct harbor cues have a clean attack, decay and usable headroom', async () => {
  const { effect } = await import('../../../examples/tide-harbor/sounds.ts');
  const lengths = new Set();
  for (const name of ['barrier', 'repel', 'bell', 'ignition']) {
    const bytes = effect(name);
    const clip = new DataView(bytes.buffer);
    assert.equal(clip.getUint32(0), 0x52494646);
    assert.equal(clip.getUint32(24, true), 16000);
    assert.equal(clip.getUint32(40, true), bytes.length - 44);
    assert.equal(clip.getInt16(44, true), 0);
    assert.equal(clip.getInt16(bytes.length - 2, true), 0);
    let peak = 0,
      energy = 0;
    for (let i = 44; i < bytes.length; i += 2) {
      const s = clip.getInt16(i, true) / 32768;
      peak = Math.max(peak, Math.abs(s));
      energy += s * s;
    }
    assert.ok(peak > 0.35 && peak < 0.96);
    assert.ok(Math.sqrt((energy * 2) / (bytes.length - 44)) > 0.03);
    lengths.add(bytes.length);
  }
  assert.equal(lengths.size, 4);
});
