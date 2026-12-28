// The same battle packet is exercised by native-js/src/simulation.rs.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { initSync, Simulation } from '../../target/tide3d-three/backend.js';
import { Squad } from './squad.js';

initSync({
  module: readFileSync(new URL('../../target/tide3d-three/backend_bg.wasm', import.meta.url)),
});
globalThis.__tideHost = { createSimulation: () => new Simulation() };

const config = {
  allies: ['a', 'b'].map((id) => ({ id, hp: 10, damage: 2, cooldown: 0.5, range: 2 })),
  enemies: ['x', 'y'].map((id) => ({ id, hp: 10, damage: 1, cooldown: 1, range: 1 })),
};
const matrix = new Float64Array([0, 2, 2, 8, 2]).subarray(1);

test('focus fire, pursuit, player skill, retarget and resume with independent cooldowns', () => {
  const squad = new Squad(config);
  assert.deepEqual(squad.step([8, 4, 8, 4], 100), []);
  assert.deepEqual(
    squad.snapshot().allies.map((a) => a.target),
    ['y', 'y'],
  );
  assert.deepEqual(squad.step(matrix, 3), [
    { from: 'player', to: 'y', damage: 3 },
    { from: 'a', to: 'y', damage: 2 },
    { from: 'b', to: 'y', damage: 2 },
  ]);
  const saved = JSON.parse(JSON.stringify(squad.snapshot()));
  assert.deepEqual(
    saved.allies,
    config.allies.map(({ id }) => ({ id, hp: 10, target: 'y', cooldownTicks: 30 })),
  );
  assert.deepEqual(saved.enemies, [
    { id: 'x', hp: 10, target: 'a', cooldownTicks: 0 },
    { id: 'y', hp: 3, target: 'a', cooldownTicks: 0 },
  ]);
  const resumed = new Squad(config);
  resumed.restore(saved);
  for (let i = 1; i < 30; i++) {
    assert.deepEqual(squad.step(matrix), []);
    assert.deepEqual(resumed.step(matrix), []);
    assert.deepEqual(resumed.snapshot(), squad.snapshot());
  }
  assert.deepEqual(resumed.step([2, 2, 2, 2], 99), [
    { from: 'player', to: 'y', damage: 3 },
    { from: 'a', to: 'x', damage: 2 },
    { from: 'b', to: 'x', damage: 2 },
  ]);
  assert.deepEqual(resumed.step(matrix, 100), [{ from: 'player', to: 'x', damage: 6 }]);
  assert.equal(resumed.status, 'won');
  const end = resumed.snapshot();
  squad.restore(end);
  assert.deepEqual(squad.step(matrix, 3), []);
  assert.deepEqual(squad.snapshot(), end);
  squad.dispose();
  resumed.dispose();
});

test('defeat is frozen until reset, disposal releases the handle', () => {
  const squad = new Squad({
    ...config,
    enemies: config.enemies.map((enemy) => ({ ...enemy, damage: 100 })),
  });
  const initial = squad.snapshot();
  const close = [0, 0, 0, 0];
  assert.deepEqual(squad.step(close).slice(2), [
    { from: 'x', to: 'a', damage: 10 },
    { from: 'y', to: 'b', damage: 10 },
  ]);
  assert.equal(squad.status, 'lost');
  assert.deepEqual(squad.step(close, 1000), []);
  squad.reset();
  assert.deepEqual(squad.snapshot(), initial);
  squad.dispose();
  squad.dispose();
  assert.throws(() => squad.step(close), /disposed/);
  assert.throws(() => squad.restore(initial), /disposed/);
  assert.throws(() => squad.reset(), /disposed/);
});

test('invalid roster, command and checkpoint cannot mutate the current match', () => {
  for (const change of [
    { hp: 0 },
    { damage: 2 ** 32 },
    { cooldown: 0 },
    { range: -1 },
    { id: 'x' },
    { id: 'player' },
    { id: '' },
  ]) {
    assert.throws(() => new Squad({ ...config, allies: [{ ...config.allies[0], ...change }] }));
  }
  const squad = new Squad(config);
  squad.step(matrix);
  const state = squad.snapshot();
  for (const distances of [[1], [0, 0, -1, 0], [0, NaN, 0, 0], [0, 0, 0, Infinity]]) {
    assert.throws(() => squad.step(distances));
  }
  for (const bonus of [-1, 0.1, Infinity, 2 ** 32]) assert.throws(() => squad.step(matrix, bonus));
  for (const change of [
    { id: 'x' },
    { target: 'player' },
    { target: 'b' },
    { target: 'ghost' },
    { hp: 11 },
    { hp: 0 },
    { cooldownTicks: 31 },
  ]) {
    const bad = squad.snapshot();
    Object.assign(bad.allies[0], change);
    assert.throws(() => squad.restore(bad));
  }
  assert.throws(() => squad.restore({ ...state, status: 'lost' }));
  assert.throws(() => squad.restore({ ...state, allies: [] }));
  assert.deepEqual(squad.snapshot(), state);
  squad.dispose();
});
