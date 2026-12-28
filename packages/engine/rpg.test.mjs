import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import test from 'node:test';
import { RPG } from './rpg.js';
import { Progress } from './progress.js';

function campaignOptions() {
  return {
    coins: 18,
    items: {
      spear: { name: 'Spear', slot: 'hand', price: 8, power: 2 },
      bow: { slot: 'hand', price: 11, power: 4 },
      helm: { slot: 'head', power: 1 },
      potion: { name: 'Potion', price: 3 },
      key: {},
    },
    skills: {
      wave: { name: 'Wave', power: 5, cooldown: 0.25, requires: 'spear' },
      jab: { power: 1 },
    },
    quests: [
      { id: 'signal', title: 'Raise flags', target: 2, reward: { coins: 5, items: { potion: 2 } } },
      { id: 'rescue', reward: { items: { spear: 1, key: 1 } } },
    ],
  };
}
const campaign = () => new RPG(campaignOptions());

test('shop debits full cost, consumes stacks and rejects repeated sales after loading', () => {
  const r = campaign();
  assert.equal(r.buy('potion', 7, 1), false);
  assert.equal(r.buy('potion', 4, 1), true);
  assert.equal(r.buy('potion', 1, 1), false);
  assert.equal(r.count('potion'), 4);
  assert.equal(r.coins, 6);
  assert.equal(r.use('potion', 2), true);
  assert.equal(r.sell('potion', 3, 2), false);
  assert.equal(r.sell('potion', 1, 2), true);
  assert.equal(r.coins, 7);
  const loaded = campaign();
  loaded.restore(JSON.parse(JSON.stringify(r.snapshot())));
  assert.equal(loaded.sell('potion', 1, 2), false);
  assert.equal(loaded.buy('potion', 1, 1), false);
  assert.equal(loaded.buy('key'), false);
  assert.equal(loaded.sell('key'), false);
  assert.equal(loaded.use('potion', 2), false);
  assert.deepEqual(loaded.snapshot(), r.snapshot());
  assert.equal(loaded.use('potion'), true);
  assert.equal(loaded.count('potion'), 0);
});

test('one-coin items cannot be sold for zero proceeds', () => {
  const r = new RPG({ coins: 1, items: { leaf: { price: 1 } } });
  assert.ok(r.buy('leaf'));
  assert.equal(r.sell('leaf'), false);
  assert.equal(r.count('leaf'), 1);
});

test('slot changes keep the old gear, costs and skill requirements use the equipped item', () => {
  const r = campaign();
  assert.equal(r.equip('spear'), false);
  assert.equal(r.cast('wave'), 0);
  assert.equal(r.buy('spear', 2), false);
  assert.equal(r.buy('spear'), true);
  assert.equal(r.buy('spear'), false);
  assert.equal(r.use('spear'), false);
  assert.equal(r.equip('spear'), true);
  assert.equal(r.sell('spear'), false);
  assert.equal(r.equip('spear'), false);
  assert.equal(r.give('helm'), true);
  assert.equal(r.equip('helm'), true);
  assert.equal(r.power, 3);
  assert.equal(r.cast('jab'), 4);
  assert.equal(r.give('bow'), true);
  assert.equal(r.equip('bow'), true);
  assert.equal(r.power, 5);
  assert.equal(r.equipped('hand'), 'bow');
  assert.equal(r.count('spear'), 1);
  assert.equal(r.cast('wave'), 0);
  assert.equal(r.sell('spear'), true);
  assert.equal(r.coins, 14);
  assert.equal(r.unequip('hand'), true);
  assert.equal(r.equipped('hand'), null);
  assert.equal(r.power, 1);
});

test('checkpoints preserve integer cooldowns, equipped items and one-shot chain rewards', () => {
  const r = campaign();
  r.buy('spear');
  r.equip('spear');
  assert.equal(r.current, 'signal');
  assert.equal(r.advance('rescue'), false);
  assert.equal(r.advance('signal'), true);
  assert.equal(r.progress('signal'), 1);
  assert.equal(r.coins, 10);
  assert.equal(r.advance('signal', 5), true);
  assert.equal(r.progress('signal'), 2);
  assert.equal(r.complete('signal'), true);
  assert.equal(r.cast('wave'), 7);
  assert.equal(r.cooldown('wave'), 15);
  r.step();
  const checkpoint = new Progress().save(r.snapshot());
  const restored = campaign();
  const saved = new Progress().load(checkpoint);
  restored.restore(saved);
  saved.items.spear = 99;
  assert.deepEqual(restored.snapshot(), r.snapshot());
  assert.equal(restored.cooldown('wave'), 14);
  for (let i = 0; i < 14; i++) {
    assert.equal(restored.cast('wave'), 0);
    restored.step();
  }
  assert.equal(restored.cast('wave'), 7);
  assert.equal(restored.current, 'rescue');
  assert.equal(restored.advance('signal'), false);
  assert.equal(restored.coins, 15);
  assert.equal(restored.count('potion'), 2);
  assert.equal(restored.advance('rescue'), true);
  assert.equal(restored.current, null);
  assert.equal(restored.advance('rescue'), false);
  assert.equal(restored.count('spear'), 1);
  assert.equal(restored.count('key'), 1);
});

test('invalid catalogs, numerical inputs and unknown IDs fail early', () => {
  for (const options of [
    { coins: -1 },
    { items: { salt: { price: -1 } } },
    { items: { salt: { power: 1 } } },
    { skills: { wave: { power: 2, requires: 'missing' } } },
    { skills: { wave: { power: 2, cooldown: Infinity } } },
    { quests: [{ id: 'a' }, { id: 'a' }] },
    { quests: [{ id: 'b', target: 1.5 }] },
    { quests: [{ id: 'b', reward: { items: { missing: 1 } } }] },
  ])
    assert.throws(() => new RPG(options));
  const r = campaign();
  const before = r.snapshot();
  for (const value of [NaN, Infinity, 0, -1, 1.2, '2', Number.MAX_SAFE_INTEGER + 1]) {
    for (const method of ['give', 'use', 'sell', 'buy'])
      assert.throws(() => r[method]('potion', value));
    assert.throws(() => r.buy('potion', 1, value));
    assert.throws(() => r.advance('signal', value));
  }
  for (const method of ['buy', 'cast', 'count', 'advance'])
    assert.throws(() => r[method]('toString'));
  assert.deepEqual(r.snapshot(), before);
});

test('malformed checkpoints cannot partially replace a live game', () => {
  const r = campaign();
  r.buy('spear');
  r.equip('spear');
  r.cast('wave');
  r.advance('signal');
  const before = r.snapshot();
  for (const patch of [
    { version: 2 },
    { items: [] },
    { lastTrade: -1 },
    { items: { spear: 2 } },
    { items: { spear: 1, unknown: 2 } },
    { items: {} },
    { equipment: { head: 'spear' } },
    { cooldowns: { wave: 16 } },
    { cooldowns: { unknown: 1 } },
    { quests: { signal: 2 } },
    { quests: { signal: 1, rescue: 1 } },
    { quests: { signal: 3, rescue: 0 } },
  ]) {
    assert.throws(() => r.restore({ ...before, coins: 999, ...patch }));
    assert.deepEqual(r.snapshot(), before);
  }
});

test('overflows cannot partially pay a reward or remove a sold item', () => {
  const r = campaign();
  r.give('potion', Number.MAX_SAFE_INTEGER);
  const before = r.snapshot();
  assert.throws(() => r.advance('signal', 2));
  assert.deepEqual(r.snapshot(), before);
  r.restore({ ...before, coins: Number.MAX_SAFE_INTEGER });
  const full = r.snapshot();
  assert.throws(() => r.sell('potion', 1, 1));
  assert.deepEqual(r.snapshot(), full);
  const heavy = new RPG({
    items: {
      sword: { slot: 'hand', power: Number.MAX_SAFE_INTEGER },
      helm: { slot: 'head', power: 1 },
    },
  });
  heavy.give('sword');
  heavy.give('helm');
  heavy.equip('sword');
  assert.throws(() => heavy.equip('helm'));
  assert.equal(heavy.equipped('head'), null);
  assert.throws(() =>
    heavy.restore({ ...heavy.snapshot(), equipment: { hand: 'sword', head: 'helm' } }),
  );
  assert.equal(heavy.power, Number.MAX_SAFE_INTEGER);
});

// Exercise Game.step and the level checkpoint hooks with a real Rust/Wasm simulation.
test('level.rpg owns ticks, pause, departure, re-entry and explicit save restoration', async () => {
  const sdk = '../../target/tide3d-three/';
  const { Scene, PerspectiveCamera } = await import(sdk + 'index.js');
  const { Simulation, initSync } = await import(sdk + 'backend.js');
  initSync({ module: readFileSync(new URL(sdk + 'backend_bg.wasm', import.meta.url)) });
  const hooks = registerHooks({
    resolve(name, context, next) {
      if (name !== '@tide3d/three') return next(name, context);
      return { url: new URL(sdk + 'index.js', import.meta.url).href, shortCircuit: true };
    },
  });
  const { Game } = await import('./index.js').finally(() => hooks.deregister());
  globalThis.__tideAgent = true;
  globalThis.__tideHost = { createSimulation: () => new Simulation() };
  let playing = true;
  const game = new Game({ scene: new Scene(), camera: new PerspectiveCamera() }).start();
  let hero;
  game.levels.add('dock', (level) => {
    hero = level.rpg('hero', campaignOptions(), { enabled: () => playing });
    assert.throws(() => level.rpg('hero', campaignOptions()), /Duplicate persistent ID/);
  });
  game.levels.add('inn', () => {});
  game.levels.go('dock');
  hero.buy('spear');
  hero.equip('spear');
  hero.cast('wave');
  hero.advance('signal', 2);
  game.step();
  assert.equal(hero.cooldown('wave'), 14);
  playing = false;
  game.step();
  assert.equal(hero.cooldown('wave'), 14);
  const save = game.save();
  const previous = hero;
  playing = true;
  game.levels.go('inn');
  game.step();
  game.levels.go('dock');
  assert.notEqual(hero, previous);
  assert.deepEqual(hero.snapshot(), previous.snapshot());
  game.step();
  assert.equal(previous.cooldown('wave'), 14);
  assert.equal(hero.cooldown('wave'), 13);
  hero.advance('rescue');
  game.load(save);
  game.levels.go('dock');
  assert.deepEqual(hero.snapshot(), previous.snapshot());
  assert.equal(hero.advance('signal'), false);
  assert.equal(hero.count('potion'), 2);
  game.levels.clear();
  game.step();
  assert.equal(hero.cooldown('wave'), 14);

  save.levels.dock['rpg:hero'].items = {};
  game.load(save);
  assert.throws(() => game.levels.go('dock'), { code: 'TIDE_RPG_SAVE' });
  assert.equal(game.levels.current, undefined);
});
