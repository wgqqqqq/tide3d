// The public level helper drives the real Wasm packet adapter without a canvas.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import test from 'node:test';
import { initSync, Simulation } from '../../target/tide3d-three/backend.js';
import { Scene, PerspectiveCamera } from '../../target/tide3d-three/index.js';
import { Combat } from './combat.js';

initSync({
  module: readFileSync(new URL('../../target/tide3d-three/backend_bg.wasm', import.meta.url)),
});
globalThis.__tideAgent = true;
globalThis.__tideHost = { createSimulation: () => new Simulation() };
const hook = registerHooks({
  resolve(name, context, next) {
    if (name !== '@tide3d/three') return next(name, context);
    const url = new URL('../../target/tide3d-three/index.js', import.meta.url).href;
    return { url, shortCircuit: true };
  },
});
const { Game, levels: levelsSystem } = await import('./index.js');
const { addCombat } = await import('./kits.js');
hook.deregister();

const enemy = { hp: 2, range: 2, damage: 2, windupTicks: 2, cooldownTicks: 1 };
const rules = {
  hp: 4,
  shield: 1,
  range: 5,
  damage: 2,
  cooldownTicks: 2,
  invulnerabilityTicks: 2,
  dodgeTicks: 2,
  dodgeCooldownTicks: 4,
  enemies: [enemy, { ...enemy, shield: 1 }],
};
const idle = {
  fired: false,
  hit: -1,
  killed: -1,
  hurt: 0,
  dodged: false,
  evaded: false,
  died: false,
};
const fire = { attack: true };

test('aim, shields, miss cooldown, stable views and target loss on kill', () => {
  const fight = new Combat(rules);
  const boss = fight.enemies[1];
  const near = new Float64Array([99, 3, 3]).subarray(1);
  assert.equal(fight.target, -1);
  assert.deepEqual(fight.step(near), idle);
  assert.equal(fight.target, 0);
  assert.deepEqual(fight.step(near, { ...fire, target: 1 }), { ...idle, fired: true, hit: 1 });
  assert.equal(fight.target, 1);
  assert.equal(fight.cooldownTicks, 2);
  assert.equal(boss.hp, 1);
  assert.equal(boss.shield, 0);
  assert.throws(() => {
    boss.hp = 99;
  }, TypeError);
  assert.deepEqual(fight.step([5, 3], fire), idle);
  assert.equal(fight.target, 1);
  assert.deepEqual(fight.step([5, 3], fire), { ...idle, fired: true, hit: 1, killed: 1 });
  assert.equal(fight.target, -1);
  assert.equal(fight.enemies[1], boss);
  assert.equal(boss.hp, 0);
  assert.equal(fight.kills, 1);
  fight.step([5, 0]);
  assert.equal(fight.target, 0);
  assert.deepEqual(fight.step([5, 0], { ...fire, target: -1 }), { ...idle, fired: true });
  assert.deepEqual(fight.step([5, 0], fire), idle);
  assert.equal(fight.step([5, 0], fire).killed, 0);
  assert.equal(fight.kills, 2);
  fight.dispose();
});

test('windups cancel on obstruction, dodge and immunity prevent stacked damage', () => {
  const fight = new Combat(rules);
  const first = fight.enemies[0];
  const close = [1, 1];
  fight.step(close);
  assert.equal(first.charge, 0.5);
  assert.equal(first.windupTicks, 2);
  fight.step([Infinity, Infinity]);
  assert.equal(first.charge, 0);
  assert.equal(fight.target, -1);
  fight.step(close);
  fight.step(close);
  assert.equal(first.charge, 1);
  assert.equal(first.windupTicks, 1);
  assert.deepEqual(fight.step(close, { dodge: true }), { ...idle, dodged: true, evaded: true });
  assert.equal(fight.dodgeTicks, 2);
  assert.equal(fight.dodgeCooldownTicks, 4);
  assert.ok(fight.enemies.every((e) => e.attacked && e.cooldownTicks === 1));
  assert.deepEqual(fight.step(close, { dodge: true }), idle);
  assert.equal(first.attacked, false);
  fight.step(close);
  assert.equal(fight.step(close, { dodge: true }).hurt, 2);
  assert.equal(fight.invulnerabilityTicks, 2);
  assert.equal(fight.hp, 3);
  assert.equal(fight.shield, 0);
  for (let i = 0; i < 5; i++) fight.step(close);
  assert.deepEqual(fight.step(close), { ...idle, hurt: 1, died: true });
  assert.equal(fight.hp, 0);
  assert.equal(fight.target, -1);
  assert.deepEqual(fight.step(close, fire), idle);
  assert.equal(fight.tick, 14);
  fight.dispose();
});

test('bad rules and inputs never advance cooldowns or replace a lock', () => {
  for (const invalid of [
    { hp: 0 },
    { damage: 1.5 },
    { range: Infinity },
    { shield: -1 },
    { dodgeCooldownTicks: 1 },
    { enemies: [] },
    { enemies: [{ ...enemy, windupTicks: 2 ** 32 }] },
  ])
    assert.throws(() => new Combat({ ...rules, ...invalid }));
  const fight = new Combat(rules);
  fight.step([Infinity, 1], fire);
  for (const d of [[0], [0, NaN], [-1, 1], [0, '2']]) assert.throws(() => fight.step(d));
  for (const input of [{ target: 2 }, { target: -2 }, { target: 0.5 }, { attack: 1 }, { dodge: 0 }])
    assert.throws(() => fight.step([0, 0], input));
  assert.equal(fight.tick, 1);
  assert.equal(fight.target, 1);
  assert.equal(fight.cooldownTicks, 2);
  assert.equal(fight.step([0, 0], fire).fired, false);
  fight.dispose();
  fight.dispose();
  assert.throws(() => fight.step([1, 1]), /disposed/);
});

test('level rollback and same-level restart dispose only the retired battle', () => {
  const { levels } = new Game({ systems: [levelsSystem], scene: new Scene(), camera: new PerspectiveCamera() });
  let active, broken;
  levels.add('arena', (level) => {
    active = addCombat(level, rules);
  });
  levels.add('broken', (level) => {
    broken = addCombat(level, rules);
    throw Error('build failed');
  });
  levels.go('arena');
  const previous = active;
  previous.step([1, 1], fire);
  assert.throws(() => levels.go('broken'), /build failed/);
  assert.throws(() => broken.step([1, 1]), /disposed/);
  assert.equal(previous.step([1, 1], fire).fired, false);
  levels.go('arena');
  assert.throws(() => previous.step([1, 1]), /disposed/);
  assert.equal(active.tick, 0);
  assert.equal(active.kills, 0);
  levels.clear();
  assert.throws(() => active.step([1, 1]), /disposed/);
});

test('held shots and a short dodge produce the same ticks at 30 and 120 Hz', () => {
  function replay(hz) {
    const game = new Game({ systems: [levelsSystem], scene: new Scene(), camera: new PerspectiveCamera() });
    const trace = [];
    game.levels.add('arena', (level) => {
      const combat = addCombat(level, {
        ...rules,
        enemies: [{ ...enemy, hp: 10, windupTicks: 1 }],
      });
      let dodge = false;
      level.onInput('dodge', () => {
        dodge = true;
      });
      level.onTick(() => {
        const event = combat.step([1], { attack: game.input.held('attack'), dodge });
        dodge = false;
        trace.push([combat.tick, event.fired, event.evaded, event.hurt]);
      });
    });
    game.levels.go('arena');
    game.start();
    assert.equal(
      game.advance(0, [
        { action: 'attack', pressed: true },
        { action: 'dodge', pressed: true },
        { action: 'dodge', pressed: false },
      ]),
      0,
    );
    assert.equal(trace.length, 0);
    for (let i = 0; i < hz / 10; i++) game.advance(1 / hz);
    game.levels.clear();
    game.stop();
    return trace;
  }
  const trace = replay(30);
  assert.deepEqual(trace, replay(120));
  assert.deepEqual(trace, [
    [1, true, false, 0],
    [2, false, true, 0],
    [3, true, false, 0],
    [4, false, false, 2],
    [5, true, false, 0],
    [6, false, false, 2],
  ]);
});
