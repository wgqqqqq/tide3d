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
const { Game, NavGrid } = await import('./index.js');
hook.deregister();
globalThis.__tideAgent = true;
globalThis.__tideHost = { createSimulation: () => new Simulation() };

const createGame = () => new Game({ scene: new Scene(), camera: new PerspectiveCamera() }).start();

function harbour({ data, enabled = () => true, combat = {}, persist = true } = {}) {
  const game = createGame();
  if (data) game.load(data);
  const events = [];
  let guard, enemy, hero, grid;
  game.levels.add('dock', (level) => {
    grid = level.own(new NavGrid(7, 3));
    enemy = new Group();
    enemy.position.set(5, 0, 1);
    hero = new Group();
    hero.position.set(1, 0, 0);
    const model = new Group();
    model.position.set(1, 0, 1);
    level.add(hero, enemy);
    guard = level.npc('guard', model, {
      name: 'Iris',
      grid,
      patrol: [
        [2, 1],
        [1, 1],
      ],
      speed: 6,
      dialogue: ['Hello', 'Help me'],
      quest: { title: 'Defend', enemy, reward: 'Badge' },
      enabled,
      persist,
      combat: {
        range: 1,
        hp: 6,
        damage: 2,
        enemyHp: 8,
        enemyDamage: 1,
        cooldown: 0.25,
        enemyCooldown: 0.25,
        assistRange: 3,
        assistDamage: 4,
        ...combat,
      },
      onEvent: (e) => events.push(e),
    });
  });
  game.levels.go('dock');
  const tick = (n = 1) => {
    for (let i = 0; i < n; i++) game.step();
  };
  const accept = () => {
    for (let i = 0; i < 3; i++) assert.ok(guard.talk(hero));
  };
  return { game, guard, hero, enemy, grid, events, tick, accept };
}

test('one declaration patrols, talks, waits at a closed gate, fights and awards exactly once', () => {
  const s = harbour();
  const { game, guard, hero, enemy, grid, events, tick, accept } = s;
  assert.equal(game.npc('guard'), guard);
  assert.deepEqual(game.query('npc'), [guard.object]);
  tick(5);
  assert.ok(guard.object.position.x > 1.4);
  hero.position.x = 6;
  assert.equal(guard.talk(hero), false);
  hero.position.x = 1;
  guard.talk(hero);
  const x = guard.object.position.x;
  tick(20);
  assert.equal(guard.line, 'Hello');
  assert.equal(guard.object.position.x, x);
  guard.cancel();
  grid.setBlockedCells([
    [3, 0],
    [3, 1],
    [3, 2],
  ]);
  accept();
  tick(90);
  assert.equal(guard.state, 'blocked');
  assert.equal(guard.enemyHp, 8);
  grid.setBlocked(3, 1, false);
  tick(31);
  assert.equal(guard.state, 'fighting');
  assert.equal(guard.hp, 5);
  assert.equal(guard.enemyHp, 6);
  assert.equal(guard.assist(hero), false);
  hero.position.x = 4;
  assert.ok(guard.assist(hero));
  tick();
  assert.equal(guard.enemyHp, 2);
  guard.assist(hero);
  tick();
  assert.equal(guard.enemyHp, 2);
  tick(70);
  assert.equal(guard.quest, 'ready');
  assert.equal(enemy.visible, false);
  hero.position.x = 1;
  assert.equal(guard.talk(hero), true);
  assert.equal(guard.reward, 'Badge');
  assert.equal(guard.talk(hero), false);
  assert.equal(events.filter((e) => e.type === 'reward').length, 1);
  const row = game.snapshot().scene.find((s) => s.npc);
  assert.deepEqual(row.npc, guard.snapshot());
  const restored = harbour({ data: game.save() });
  assert.equal(restored.guard.reward, 'Badge');
  assert.equal(restored.enemy.visible, false);
  assert.equal(restored.guard.talk(restored.hero), false);
  game.levels.clear();
  assert.equal(game.npc('guard'), undefined);
  assert.equal(guard.talk(hero), false);
});

test('combat checkpoint restores HP and cooldowns without replaying an attack', () => {
  let playing = true;
  const a = harbour({ enabled: () => playing });
  a.accept();
  a.tick(35);
  assert.equal(a.guard.state, 'fighting');
  const save = a.game.save();
  playing = false;
  a.tick(90);
  assert.deepEqual(a.game.save(), save);
  const b = harbour({ data: save });
  assert.deepEqual(b.guard.snapshot(), a.guard.snapshot());
  assert.equal(b.events.length, 0);
  playing = true;
  for (let i = 0; i < 85; i++) {
    a.tick();
    b.tick();
    assert.deepEqual(b.game.save(), a.game.save());
  }
  assert.equal(a.guard.quest, 'ready');
});

test('failed combat can be retried, and a wall prevents strikes and interactions', () => {
  const { grid, guard, hero, accept, tick, events } = harbour({
    combat: { hp: 1, range: 6, enemyDamage: 1 },
  });
  grid.setBlocked(3, 1);
  hero.position.set(3, 0, 1);
  assert.equal(guard.talk(hero), false);
  hero.position.set(1, 0, 0);
  accept();
  tick(2);
  assert.equal(guard.enemyHp, 8);
  grid.setBlocked(3, 1, false);
  tick(1);
  assert.equal(guard.quest, 'failed');
  assert.equal(guard.hp, 0);
  assert.ok(guard.talk(hero));
  assert.equal(guard.hp, 1);
  assert.equal(guard.enemyHp, 8);
  assert.equal(events.at(-1).type, 'retry');
});

test('dialogue resumes, malformed NPC states abort construction, persistence is optional', () => {
  const a = harbour();
  a.guard.talk(a.hero);
  const snapshot = a.game.save();
  const b = harbour({ data: snapshot });
  assert.equal(b.guard.line, 'Hello');
  b.guard.talk(b.hero);
  assert.equal(b.guard.line, 'Help me');
  snapshot.levels.dock['npc:guard'].position = [-8, 0];
  assert.throws(() => harbour({ data: snapshot }), /guard/);
  const e = harbour({ persist: false });
  assert.equal(e.game.save().levels, undefined);
});

test('a plain patrol NPC needs no combat data and can talk repeatedly', () => {
  const game = createGame();
  game.levels.add('road', (level) => {
    const grid = level.own(new NavGrid(3, 3));
    level.npc('farmer', new Group(), { grid, dialogue: ['Morning!'] });
    level.add(level.register('hero', new Group()));
  });
  game.levels.go('road');
  const farmer = game.npc('farmer');
  for (let i = 0; i < 3; i++) {
    farmer.talk(game.find('hero'));
    assert.equal(farmer.line, 'Morning!');
    farmer.talk(game.find('hero'));
    assert.equal(farmer.line, null);
  }
  assert.equal(farmer.quest, 'none');
  assert.equal(farmer.hp, null);
});
