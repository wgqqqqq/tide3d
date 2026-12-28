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
    { version: 3 },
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

function journey() {
  return new RPG({
    levels: [100, 250, 400],
    items: {
      ring: { slot: 'finger', price: 10, power: 2 },
      salve: {},
      sword: { slot: 'hand' },
      shield: { slot: 'hand' },
    },
    drops: {
      shore: { items: { ring: 1 }, xp: 100 },
      fort: { items: { ring: 1, salve: 1 }, coins: 3 },
    },
    skills: {
      surge: { power: 10, prerequisite: 'tide', requires: 'ring', cooldown: 0.5 },
      tide: { power: 5, prerequisite: 'wave', cost: 1 },
      wave: { power: 1 },
      ward: { power: 6, cost: 2 },
    },
    quests: [
      { id: 'port' },
      {
        id: 'east',
        target: 2,
        reward: { coins: 5, xp: 50, items: { salve: 1 } },
        choices: {
          fight: { reward: { xp: 100, items: { sword: 1 } } },
          rescue: { reward: { xp: 100, items: { shield: 1, salve: 1 } } },
        },
      },
      { id: 'tower' },
    ],
  });
}

test('XP, points, prerequisites and equipment each gate different actions', () => {
  const r = journey();
  assert.equal(r.level, 1);
  assert.equal(r.points, 0);
  assert.ok(r.learned('wave'));
  assert.equal(r.learn('wave'), false);
  assert.equal(r.learn('tide'), false);
  assert.equal(r.cast('tide'), 0);
  assert.equal(r.gainXP(99), 0);
  assert.equal(r.gainXP(1), 1);
  assert.equal(r.points, 1);
  assert.equal(r.learn('surge'), false);
  assert.equal(r.learn('ward'), false);
  assert.ok(r.learn('tide'));
  assert.equal(r.learn('tide'), false);
  assert.equal(r.cast('tide'), 5);
  assert.equal(r.points, 0);
  assert.equal(r.gainXP(330), 2);
  assert.equal(r.level, 4);
  assert.equal(r.points, 2);
  assert.ok(r.learn('surge'));
  assert.equal(r.cast('surge'), 0);
  assert.ok(r.loot('shore'));
  assert.ok(r.equip('ring'));
  assert.equal(r.cast('surge'), 12);
  assert.equal(r.cast('surge'), 0);
  const restored = journey();
  restored.restore(JSON.parse(JSON.stringify(r.snapshot())));
  assert.deepEqual(restored.snapshot(), r.snapshot());
  assert.equal(restored.cooldown('surge'), 30);
  assert.equal(restored.xp, 530);
  assert.equal(restored.points, 1);
  assert.equal(restored.learn('ward'), false);
});

test('one-shot sources persist independently of selling, replacing or already having gear', () => {
  const r = journey();
  assert.equal(r.looted('shore'), false);
  assert.ok(r.loot('shore'));
  assert.ok(r.looted('shore'));
  assert.equal(r.loot('shore'), false);
  assert.equal(r.xp, 100);
  assert.ok(r.sell('ring'));
  const restored = journey();
  restored.restore(r.snapshot());
  assert.equal(restored.loot('shore'), false);
  assert.equal(restored.count('ring'), 0);
  assert.ok(restored.give('ring'));
  assert.ok(restored.equip('ring'));
  assert.ok(restored.loot('fort'));
  assert.equal(restored.count('ring'), 1);
  assert.equal(restored.count('salve'), 1);
  assert.equal(restored.coins, 8);
  assert.equal(restored.loot('fort'), false);
});

test('player chooses once, reloads mid-quest, earns one path reward then rejoins the chain', () => {
  for (const route of ['fight', 'rescue']) {
    const r = journey();
    assert.ok(r.loot('shore'));
    assert.equal(r.choose('east', route), false);
    assert.ok(r.advance('port'));
    assert.equal(r.advance('east'), false);
    assert.equal(r.choice('east'), null);
    assert.ok(r.choose('east', route));
    assert.equal(r.choose('east', route), false);
    assert.ok(r.advance('east'));
    assert.equal(r.xp, 100);
    const resumed = journey();
    const save = r.snapshot();
    resumed.restore(save);
    save.choices.east = 'invalid';
    save.looted.length = 0;
    assert.equal(resumed.choice('east'), route);
    assert.equal(resumed.choose('east', route === 'fight' ? 'rescue' : 'fight'), false);
    assert.ok(resumed.advance('east'));
    assert.equal(resumed.current, 'tower');
    assert.equal(resumed.advance('east'), false);
    assert.equal(resumed.loot('shore'), false);
    assert.equal(resumed.coins, 5);
    assert.equal(resumed.level, 3);
    assert.equal(resumed.xp, 250);
    assert.equal(resumed.count('sword'), route === 'fight' ? 1 : 0);
    assert.equal(resumed.count('shield'), route === 'fight' ? 0 : 1);
    assert.equal(resumed.count('salve'), route === 'fight' ? 1 : 2);
    assert.ok(resumed.advance('tower'));
    assert.equal(resumed.current, null);
  }
});

test('v1 saves retain the inventory and skip inserted branches only after downstream progress', () => {
  for (const tower of [0, 1]) {
    const r = journey();
    r.restore({
      version: 1,
      coins: 8,
      items: { ring: 1 },
      equipment: { finger: 'ring' },
      cooldowns: {},
      lastTrade: 9,
      quests: { port: 1, tower },
    });
    assert.equal(r.current, tower ? null : 'east');
    assert.equal(r.equipped('finger'), 'ring');
    assert.equal(r.choice('east'), null);
    assert.equal(r.complete('east'), !!tower);
    assert.deepEqual(r.snapshot().skipped, tower ? ['east'] : []);
    assert.equal(r.coins, 8);
    assert.equal(r.xp, 0);
    assert.equal(r.points, 0);
    assert.equal(r.count('sword') + r.count('shield'), 0);
    const newer = journey();
    newer.restore(r.snapshot());
    assert.deepEqual(newer.snapshot(), r.snapshot());
    assert.equal(newer.choose('east', 'rescue'), !tower);
  }
});

test('cycles, invalid thresholds, foreign sources and malformed rewards fail before play', () => {
  for (const options of [
    { levels: [0] },
    { levels: [5, 5] },
    { levels: [9, 3] },
    { levels: [1.5] },
    { skills: { bad: { power: 1, prerequisite: 'missing' } } },
    { skills: { a: { power: 1, prerequisite: 'a' } } },
    { skills: { a: { power: 1, prerequisite: 'b' }, b: { power: 2, prerequisite: 'a' } } },
    { skills: { a: { power: 1 }, b: { power: 2, prerequisite: 'a', cost: 0 } } },
    { drops: { shore: { items: { sword: 1 } } } },
    { drops: { shore: { xp: -1 } } },
    { quests: [{ id: 'a', choices: {} }] },
    { quests: [{ id: 'a', choices: { bad: { reward: { items: { key: 3 } } } } }] },
  ])
    assert.throws(() => new RPG(options));
  const r = journey();
  assert.throws(() => r.loot('missing'));
  assert.throws(() => r.learn('missing'));
  assert.throws(() => r.choose('east', 'missing'));
  assert.throws(() => r.gainXP(-1));
});

test('malformed progression saves cannot grant points, break dependencies, or preselect paths', () => {
  const r = journey();
  r.loot('shore');
  r.advance('port');
  r.choose('east', 'rescue');
  r.advance('east');
  const s = r.snapshot();
  for (const patch of [
    { version: 1 },
    { xp: -1 },
    { level: 4 },
    { points: 2 },
    { learned: ['wave'] },
    { learned: ['tide', 'tide'] },
    { learned: ['tide'], points: 1 },
    { learned: ['ward'], points: -1 },
    { learned: ['surge'], points: 0 },
    { cooldowns: { surge: 5 } },
    { looted: ['shore', 'shore'] },
    { looted: ['bad'] },
    { choices: {} },
    { choices: { east: 'bad' } },
    { choices: { tower: 'unknown' } },
    { quests: { port: 0, east: 0, tower: 0 } },
    { skipped: ['east'] },
    { skipped: ['tower'] },
    { skipped: ['east'], choices: {}, quests: { port: 1, east: 2, tower: 0 } },
  ]) {
    assert.throws(() => r.restore({ ...s, coins: 777, ...patch }));
    assert.deepEqual(r.snapshot(), s);
  }
});

test('overflow rolls back the common reward, branch and drop claim together with XP', () => {
  const r = journey();
  r.advance('port');
  r.choose('east', 'rescue');
  r.give('salve', Number.MAX_SAFE_INTEGER - 1);
  const before = r.snapshot();
  assert.throws(() => r.advance('east', 2));
  assert.deepEqual(r.snapshot(), before);
  r.gainXP(Number.MAX_SAFE_INTEGER - 50);
  const full = r.snapshot();
  assert.throws(() => r.loot('shore'));
  assert.throws(() => r.gainXP(51));
  assert.deepEqual(r.snapshot(), full);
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

test('buyback can be configured independently for shop stock, loot and bound items', () => {
  const shop = new RPG({
    coins: 20,
    items: {
      fuel: { price: 8, sellPrice: 3 },
      key: { price: 2, sellPrice: 0 },
      relic: { sellPrice: 17 },
    },
  });
  assert.ok(shop.buy('fuel'));
  assert.ok(shop.sell('fuel'));
  assert.equal(shop.coins, 15);
  assert.ok(shop.buy('key'));
  assert.equal(shop.sell('key'), false);
  assert.equal(shop.count('key'), 1);
  assert.equal(shop.buy('relic'), false);
  shop.give('relic');
  assert.ok(shop.sell('relic'));
  assert.equal(shop.coins, 30);
  assert.throws(() => new RPG({ items: { key: { sellPrice: -1 } } }));
});
