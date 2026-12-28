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

const roles = {
  allies: [
    { id: 'shield', role: 'tank', hp: 20, damage: 1, range: 2, cooldown: 0.08 },
    { id: 'medic', role: 'healer', heal: 10, hp: 10, damage: 1, range: 2, cooldown: 0.016 },
  ],
  enemies: [{ id: 'sentry', hp: 30, damage: 7, range: 2, cooldown: 0.016 }],
};

test('tank takes aggro, then actual healing draws attention and survives JSON checkpoints', () => {
  const a = new Squad(roles),
    b = new Squad(roles);
  assert.deepEqual(a.step([1, 1]), [
    { from: 'shield', to: 'sentry', damage: 1 },
    { from: 'medic', to: 'sentry', damage: 1 },
    { from: 'sentry', to: 'shield', damage: 7 },
  ]);
  const before = a.snapshot();
  assert.deepEqual(
    before.allies.map((u) => u.threat),
    [4, 1],
  );
  assert.equal(before.enemies[0].target, 'shield');
  assert.deepEqual(a.step([1, 1], 0, [1, 0]), [
    { from: 'medic', to: 'shield', damage: 0, heal: 7 },
    { from: 'sentry', to: 'medic', damage: 7 },
  ]);
  const state = a.snapshot();
  assert.equal(state.allies[0].hp, 20);
  assert.equal(state.allies[1].healing, 7);
  assert.equal(state.allies[1].threat, 8);
  assert.equal(state.enemies[0].target, 'medic');
  b.restore(JSON.parse(JSON.stringify(state)));
  assert.deepEqual(b.snapshot(), state);
  for (let i = 0; i < 16; i++) {
    const bonus = i > 3 ? 3 : 0;
    assert.deepEqual(a.step([1, 1], bonus), b.step([1, 1], bonus));
    assert.deepEqual(a.snapshot(), b.snapshot());
  }
  a.reset();
  assert.ok(a.snapshot().allies.every((u) => u.threat === 0 && u.healing === 0));
  b.restore(before);
  assert.equal(b.step([1, 1], 0, [3, 0])[0].to, 'sentry');
  assert.equal(b.snapshot().allies[1].healing, 0);
  a.dispose();
  b.dispose();
});

test('an existing encounter can opt into roles, invalid role data and support rows roll back', () => {
  const old = new Squad({
    ...roles,
    allies: roles.allies.map(({ role, heal, ...member }) => member),
  });
  old.step([1, 1]);
  const checkpoint = old.snapshot();
  const a = new Squad(roles);
  a.restore(checkpoint);
  const upgraded = a.snapshot();
  assert.deepEqual(
    upgraded.allies.map((u) => u.role),
    ['tank', 'healer'],
  );
  assert.ok(upgraded.allies.every((u) => u.threat === 0 && u.healing === 0));
  assert.deepEqual(
    upgraded.allies.map((u) => u.hp),
    checkpoint.allies.map((u) => u.hp),
  );
  for (const change of [
    { role: 'unknown' },
    { role: 'damage', heal: 1 },
    { role: 'healer', heal: -1 },
    { role: 'healer', heal: 0 },
    { role: 'tank', heal: 2 },
    { role: 'healer', heal: 1.1 },
  ])
    assert.throws(() => new Squad({ ...roles, allies: [{ ...roles.allies[0], ...change }] }));
  for (const change of [
    { threat: -1 },
    { threat: 1.2 },
    { healing: 1 },
    { role: 'damage' },
    { threat: 2 ** 32 },
  ]) {
    const bad = a.snapshot();
    Object.assign(bad.allies[0], change);
    assert.throws(() => a.restore(bad));
  }
  for (const row of [[0], [-1, 0], [Infinity, 0], [0, 0, 0]])
    assert.throws(() => a.step([1, 1], 0, row));
  assert.deepEqual(a.snapshot(), upgraded);
  old.dispose();
  a.dispose();
});

test('custom tank threat uses the Rust rules packet without changing other roles', () => {
  const options = (threatMultiplier, role = 'tank') => ({
    allies: [{ ...config.allies[0], role, threatMultiplier }],
    enemies: [config.enemies[0]],
  });
  for (const multiplier of [0, 7]) {
    const squad = new Squad(options(multiplier));
    squad.step([0]);
    assert.equal(squad.snapshot().allies[0].threat, multiplier * 2);
    squad.dispose();
  }
  for (const invalid of [-1, 1.5, 2 ** 32])
    assert.throws(() => new Squad(options(invalid)), /multiplier/);
  assert.throws(() => new Squad(options(7, 'damage')), /multiplier/);
});
