// Exercise the public-facing adapter with the actual Rust/Wasm implementation.
// No canvas, scene graph or GPU is required.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { initSync, Simulation } from '../../target/tide3d-three/backend.js';
import { Encounter } from './encounter.js';

initSync({
  module: readFileSync(new URL('../../target/tide3d-three/backend_bg.wasm', import.meta.url)),
});
globalThis.__tideHost = { createSimulation: () => new Simulation() };

const config = {
  hp: 10,
  damage: 2,
  cooldown: 0.5,
  enemyHp: 12,
  enemyDamage: 1,
  enemyCooldown: 1,
  range: 2,
  assistDamage: 3,
};
const quiet = { hit: 0, counter: 0, assist: 0 };

test('pursuit, independent cooldowns, one contact edge and JSON roundtrip', () => {
  const duel = new Encounter(config);
  assert.equal(duel.status, 'chasing');
  assert.deepEqual(duel.step(2.01, true), quiet);
  assert.deepEqual(duel.step(2, true), { hit: 2, counter: 1, assist: 3 });
  assert.equal(duel.status, 'fighting');
  const checkpoint = duel.snapshot();
  assert.deepEqual(checkpoint, {
    version: 1,
    hp: 9,
    enemyHp: 7,
    status: 'fighting',
    cooldownTicks: 30,
    enemyCooldownTicks: 60,
    assistCooldownTicks: 30,
  });
  const resumed = new Encounter(config, JSON.parse(JSON.stringify(checkpoint)));
  checkpoint.hp = 1;
  assert.equal(duel.hp, 9);
  assert.equal(resumed.hp, 9);
  for (let i = 1; i < 30; i++) {
    const distance = i < 10 ? 4 : 1;
    assert.deepEqual(duel.step(distance, true), quiet);
    assert.deepEqual(resumed.step(distance, true), quiet);
    assert.deepEqual(resumed.snapshot(), duel.snapshot());
  }
  assert.deepEqual(resumed.step(0, true), { hit: 2, counter: 0, assist: 3 });
  assert.equal(resumed.enemyHp, 2);
  assert.equal(duel.enemyHp, 7);
  for (let i = 1; i < 30; i++) assert.deepEqual(resumed.step(0, true), quiet);
  assert.deepEqual(resumed.step(0, true), { hit: 2, counter: 0, assist: 0 });
  assert.equal(resumed.status, 'won');
  const outcome = new Encounter(config, resumed.snapshot());
  assert.deepEqual(outcome.step(0, true), quiet);
  assert.deepEqual(outcome.snapshot(), resumed.snapshot());
  for (const fight of [duel, resumed, outcome]) fight.dispose();
});

test('an assist has its own timer and damage never exceeds remaining health', () => {
  const leader = new Encounter({ ...config, cooldown: 2, enemyHp: 8 });
  leader.step(1, false);
  assert.deepEqual(leader.step(1, true), { ...quiet, assist: 3 });
  for (let i = 1; i < 30; i++) assert.deepEqual(leader.step(1, true), quiet);
  assert.deepEqual(leader.step(1, true), { ...quiet, assist: 3 });
  assert.equal(leader.status, 'won');
  leader.dispose();

  const ally = new Encounter({ ...config, enemyDamage: 1000 });
  assert.deepEqual(ally.step(0), { ...quiet, hit: 2, counter: 10 });
  assert.equal(ally.hp, 0);
  assert.equal(ally.status, 'lost');
  assert.deepEqual(ally.step(0, true), quiet);
  ally.dispose();
  ally.dispose();
  assert.throws(() => ally.step(0), /disposed/);
});

test('reject malformed config, invalid distances and impossible save states', () => {
  for (const field of [
    { hp: 0 },
    { cooldown: 0 },
    { damage: 0.5 },
    { enemyHp: 2 ** 32 },
    { assistDamage: -1 },
    { range: NaN },
  ]) {
    assert.throws(() => new Encounter({ ...config, ...field }));
  }
  const duel = new Encounter(config);
  const snapshot = duel.snapshot();
  for (const field of [
    { version: 2 },
    { status: 'bad' },
    { status: 'won' },
    { enemyHp: 13 },
    { hp: 0 },
    { cooldownTicks: 31 },
    { assistCooldownTicks: -1 },
  ]) {
    assert.throws(() => new Encounter(config, { ...snapshot, ...field }));
  }
  assert.throws(() => duel.step(Infinity));
  assert.throws(() => duel.step(-0.5));
  assert.throws(() => duel.step(0, 1));
  assert.deepEqual(duel.snapshot(), snapshot);
  duel.dispose();
});
