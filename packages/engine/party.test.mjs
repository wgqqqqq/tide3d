// Exercise the public Game API with the Rust/Wasm simulation and no GPU.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import test from 'node:test';
import { Group, Scene, PerspectiveCamera } from '../../target/tide3d-three/index.js';
import { initSync, Simulation } from '../../target/tide3d-three/backend.js';

initSync({
  module: readFileSync(new URL('../../target/tide3d-three/backend_bg.wasm', import.meta.url)),
});
const hook = registerHooks({
  resolve(name, context, next) {
    if (name !== '@tide3d/three') return next(name, context);
    return {
      url: new URL('../../target/tide3d-three/index.js', import.meta.url).href,
      shortCircuit: true,
    };
  },
});
const { Game, levels: levelsSystem, NavGrid } = await import('./index.js');
const { addParty } = await import('./kits.js');
hook.deregister();
globalThis.__tideAgent = true;
globalThis.__tideHost = { createSimulation: () => new Simulation() };

const createGame = () => new Game({ systems: [levelsSystem], scene: new Scene(), camera: new PerspectiveCamera() }).start();

// Two scouts cross a gate from the beach to the fort. A nonzero origin and
// nonunit scale exercise both grid path planning and local combat distances.
function fort({ data, enemyDamage = 1 } = {}) {
  const game = createGame();
  if (data) game.load(data);
  const flags = { playing: true, deploy: false, engage: false };
  const events = [];
  const s = {
    game,
    flags,
    events,
    tick(count = 1) {
      for (let i = 0; i < count; i++) game.step();
    },
  };
  const at = (x, z) => [2 * x - 10, 2 * z - 2];
  const unit = (id, x, z) => {
    const object = new Group();
    const [px, pz] = at(x, z);
    object.position.set(px, 0, pz);
    return { id, object, speed: 120, range: 6, cooldown: 0.1 };
  };
  game.levels.add('fort', (level) => {
    s.grid = level.own(new NavGrid(10, 3));
    s.party = addParty(level, 'watch', {
      grid: s.grid,
      origin: at(0, 0),
      cellSize: 2,
      allies: ['north', 'south'].map((id, i) => ({
        ...unit(id, 0, 2 * i),
        rally: at(5, 2 * i),
        hp: 10,
        damage: 2,
      })),
      enemies: ['gate', 'tower'].map((id, i) => ({
        ...unit(id, 7, 2 * i),
        hp: 6,
        damage: enemyDamage,
      })),
      deploy: () => flags.deploy,
      engage: () => flags.engage,
      enabled: () => flags.playing,
      onHits: (hits) => events.push(...hits),
    });
  });
  game.levels.add('camp', () => {});
  game.levels.go('fort');
  return s;
}

const wall = (x) => [
  [x, 0],
  [x, 1],
  [x, 2],
];
function rally(s) {
  s.flags.deploy = true;
  s.tick(10);
  assert.deepEqual(s.party.snapshot().positions.north, [0, -2]);
  assert.deepEqual(s.party.snapshot().positions.south, [0, 2]);
}

test('party rallies across zones, waits for the gate and replans through a new opening', () => {
  const { game, flags, tick, party, grid, events } = fort();
  assert.deepEqual(game.query('ally'), [game.find('north'), game.find('south')]);
  assert.deepEqual(game.query('enemy'), [game.find('gate'), game.find('tower')]);
  assert.equal(game.query('party').length, 4);
  tick(10);
  assert.ok(game.query('party').every((object) => !object.visible));
  assert.deepEqual(party.snapshot().positions.north, [-10, -2]);
  flags.deploy = true;
  tick();
  assert.ok(game.query('party').every((object) => object.visible));
  assert.deepEqual(party.snapshot().positions.north, [-8, -2]);
  grid.setBlockedCells(wall(3));
  tick(10);
  assert.deepEqual(party.snapshot().positions.south, [-8, 2]);
  grid.setBlocked(3, 1, false);
  tick(3);
  assert.deepEqual(party.snapshot().positions.north, [-4, 0]);
  assert.deepEqual(party.snapshot().positions.south, [-4, 0]);
  tick(6);
  assert.deepEqual(party.snapshot().positions.north, [0, -2]);
  assert.deepEqual(party.snapshot().positions.south, [0, 2]);
  assert.equal(party.canAssist, false);
  assert.deepEqual(events, []);
  game.levels.clear();
});

test('pursuit starts outside attack range and a saved chase resumes without early damage', () => {
  const a = fort();
  a.flags.deploy = a.flags.engage = true;
  a.tick(2);
  assert.deepEqual(a.events, []);
  assert.equal(a.party.canAssist, false);
  assert.equal(a.party.snapshot().positions.north[0], -6);
  const b = fort({ data: a.game.save() });
  b.flags.deploy = b.flags.engage = true;
  for (let i = 0; i < 6; i++) {
    a.tick();
    b.tick();
    assert.deepEqual(b.party.snapshot(), a.party.snapshot());
    assert.deepEqual(b.events, a.events);
  }
  assert.ok(a.events.length > 0);
  assert.deepEqual(a.party.snapshot().positions.gate, [4, -2]);
  for (const s of [a, b]) s.game.levels.clear();
});

test('a closed wall blocks party attacks, enemy attacks and player assistance', () => {
  const s = fort();
  rally(s);
  s.flags.engage = true;
  s.grid.setBlockedCells(wall(6));
  assert.equal(s.party.assist(3), false);
  s.tick(12);
  assert.deepEqual(s.events, []);
  s.grid.setBlockedCells(wall(6), false);
  assert.equal(s.party.canAssist, true);
  s.tick();
  assert.equal(s.events.length, 4);
  s.game.levels.clear();
});

test('allies focus fire, pause, resume a checkpoint and switch targets after one skill', () => {
  const a = fort();
  rally(a);
  a.flags.engage = true;
  a.tick();
  assert.deepEqual(a.events.slice(0, 2), [
    { from: 'north', to: 'gate', damage: 2 },
    { from: 'south', to: 'gate', damage: 2 },
  ]);
  assert.deepEqual(
    a.party.snapshot().allies.map((s) => s.target),
    ['gate', 'gate'],
  );
  assert.equal(a.party.assist(999), true);
  const checkpoint = a.game.save();
  a.flags.playing = false;
  a.tick(30);
  assert.equal(a.party.canAssist, false);
  assert.deepEqual(a.game.save(), checkpoint);
  a.flags.playing = true;
  const b = fort({ data: checkpoint });
  b.flags.deploy = b.flags.engage = true;
  assert.deepEqual(b.party.snapshot(), a.party.snapshot());
  assert.deepEqual(b.events, []);
  a.events.length = 0;
  for (const s of [a, b]) {
    assert.equal(s.party.assist(3), false);
    s.tick();
    assert.deepEqual(s.events, [{ from: 'player', to: 'gate', damage: 2 }]);
    assert.equal(s.game.find('gate').visible, false);
    assert.deepEqual(
      s.party.snapshot().allies.map((m) => m.target),
      ['tower', 'tower'],
    );
  }
  for (let i = 0; i < 16; i++) {
    a.tick();
    b.tick();
    assert.deepEqual(b.party.snapshot(), a.party.snapshot());
    assert.deepEqual(b.events, a.events);
  }
  assert.equal(a.party.status, 'won');
  assert.equal(a.party.retry(), false);
  assert.ok(a.game.query('enemy').every((enemy) => !enemy.visible));
  assert.equal(a.party.canAssist, false);
  for (const s of [a, b]) s.game.levels.clear();
});

test('defeat survives a level change, retry restores spawns and leaving retires actors and inputs', () => {
  const s = fort({ enemyDamage: 20 });
  const { game, flags, tick, events } = s;
  const start = s.party.snapshot();
  assert.equal(s.party.retry(), false);
  rally(s);
  flags.engage = true;
  tick();
  assert.equal(s.party.status, 'lost');
  assert.ok(game.query('ally').every((ally) => !ally.visible));
  const old = s.party,
    grid = s.grid,
    actors = game.query('party'),
    end = old.snapshot();
  game.levels.go('camp');
  assert.equal(old.retry(), false);
  assert.equal(old.assist(5), false);
  assert.throws(() => grid.isBlocked(1, 1), /disposed/);
  assert.deepEqual(game.query('party'), []);
  for (const actor of actors) {
    assert.equal(actor.parent, null);
    game.actors.add(actor).remove();
  }
  game.levels.go('fort');
  assert.deepEqual(s.party.snapshot(), end);
  assert.ok(s.party.retry());
  assert.deepEqual(s.party.snapshot(), start);
  assert.ok(game.query('party').every((object) => object.visible));
  flags.engage = false;
  tick(10);
  flags.engage = true;
  tick();
  assert.equal(s.party.status, 'lost');
  assert.equal(events.length, 8);
  game.levels.clear();
});

test('invalid saved positions, assists or targets reject the whole party checkpoint', () => {
  const s = fort();
  for (const corrupt of [
    (row) => (row.positions.north = [-60, 0]),
    (row) => (row.bonus = -1),
    (row) => (row.allies[0].target = 'south'),
  ]) {
    const data = s.game.save();
    corrupt(data.levels.fort['party:watch']);
    assert.throws(() => fort({ data }), { code: 'TIDE_PARTY_SAVE' });
  }
  s.game.levels.clear();
});

test('a healer can attack but cannot heal through a closed gate; opening it enables support', () => {
  const game = createGame();
  const hits = [];
  let grid, party;
  game.levels.add('keep', (level) => {
    grid = level.own(new NavGrid(5, 3));
    grid.setBlocked(1, 1, true);
    const member = (id, x, z) => {
      const object = new Group();
      object.position.set(x, 0, z);
      return { id, object, hp: 15, damage: 1, cooldown: 0.016, range: 3.5 };
    };
    party = addParty(level, 'watch', {
      grid,
      allies: [
        { ...member('tank', 1, 0), role: 'tank' },
        { ...member('priest', 1, 2), role: 'healer', heal: 5 },
      ],
      enemies: [{ ...member('monster', 4, 1), damage: 2 }],
      onHits: (events) => hits.push(...events),
    });
  });
  game.levels.go('keep');
  game.step();
  game.step();
  assert.ok(!hits.some((h) => h.heal));
  assert.equal(hits.filter((h) => h.from === 'priest' && h.to === 'monster').length, 2);
  // Tank is wounded. The healer cannot reach it through the intervening wall.
  const [tank] = party.snapshot().allies;
  assert.equal(tank.hp, 11);
  assert.equal(tank.threat, 8);
  grid.setBlocked(1, 1, false);
  game.step();
  assert.deepEqual(
    hits.find((h) => h.heal),
    { from: 'priest', to: 'tank', damage: 0, heal: 4 },
  );
  const state = party.snapshot();
  assert.equal(state.allies[1].healing, 4);
  assert.deepEqual(game.snapshot().parties.watch, state);
  game.levels.clear();
});
