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
const { Game, levels: levelsSystem, NavGrid, addNPC, getNPC } = await import('./index.js');
const { huntQuest } = await import('./kits.js');
hook.deregister();
globalThis.__tideAgent = true;
globalThis.__tideHost = { createSimulation: () => new Simulation() };

const createGame = () => new Game({ systems: [levelsSystem], scene: new Scene(), camera: new PerspectiveCamera() }).start();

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
    guard = addNPC(level, 'guard', model, {
      name: 'Iris',
      grid,
      patrol: [
        [2, 1],
        [1, 1],
      ],
      speed: 6,
      dialogue: ['Hello', 'Help me'],
      behavior: huntQuest({
        title: 'Defend',
        enemy,
        reward: 'Badge',
        onEvent: (e) => events.push(e),
        onDefeated: (dead) => {
          enemy.visible = !dead;
        },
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
      }),
      enabled,
      persist,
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
  assert.equal(getNPC(game.find('guard')), guard);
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
  assert.equal(guard.behavior.enemyHp, 8);
  grid.setBlocked(3, 1, false);
  tick(31);
  assert.equal(guard.state, 'fighting');
  assert.equal(guard.behavior.hp, 5);
  assert.equal(guard.behavior.enemyHp, 6);
  assert.equal(guard.behavior.assist(hero), false);
  hero.position.x = 4;
  assert.ok(guard.behavior.assist(hero));
  tick();
  assert.equal(guard.behavior.enemyHp, 2);
  guard.behavior.assist(hero);
  tick();
  assert.equal(guard.behavior.enemyHp, 2);
  tick(70);
  assert.equal(guard.behavior.quest, 'ready');
  assert.equal(enemy.visible, false);
  hero.position.x = 1;
  assert.equal(guard.talk(hero), true);
  assert.equal(guard.behavior.reward, 'Badge');
  assert.equal(guard.talk(hero), false);
  assert.equal(events.filter((e) => e.type === 'reward').length, 1);
  assert.deepEqual(game.snapshot().components['npc:guard'], guard.snapshot());
  const restored = harbour({ data: game.save() });
  assert.equal(restored.guard.behavior.reward, 'Badge');
  assert.equal(restored.enemy.visible, false);
  assert.equal(restored.guard.talk(restored.hero), false);
  game.levels.clear();
  assert.equal(getNPC(game.find('guard')), undefined);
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
  assert.equal(a.guard.behavior.quest, 'ready');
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
  assert.equal(guard.behavior.enemyHp, 8);
  grid.setBlocked(3, 1, false);
  tick(1);
  assert.equal(guard.behavior.quest, 'failed');
  assert.equal(guard.behavior.hp, 0);
  assert.ok(guard.talk(hero));
  assert.equal(guard.behavior.hp, 1);
  assert.equal(guard.behavior.enemyHp, 8);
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
    addNPC(level, 'farmer', new Group(), { grid, dialogue: ['Morning!'] });
    level.add(level.register('hero', new Group()));
  });
  game.levels.go('road');
  const farmer = getNPC(game.find('farmer'));
  for (let i = 0; i < 3; i++) {
    farmer.talk(game.find('hero'));
    assert.equal(farmer.line, 'Morning!');
    farmer.talk(game.find('hero'));
    assert.equal(farmer.line, null);
  }
  assert.equal(farmer.behavior, undefined);
  assert.equal(farmer.snapshot().behavior, null);
});

test('custom noncombat policy owns motion, state and release', () => {
  let disposed = 0;
  function robot(data, kind = 'inspection') {
    const game = createGame();
    if (data) game.load(data);
    let unit;
    game.levels.add('hangar', (level) => {
      const grid = level.own(new NavGrid(6, 2));
      unit = addNPC(level, 'unit', new Group(), {
        grid,
        speed: 6,
        patrol: [[0, 1]],
        behavior: (actor) => {
          let scanning = false;
          return {
            kind,
            get state() {
              return scanning ? 'scanning' : undefined;
            },
            interact() {
              scanning = true;
            },
            step(delta) {
              if (!scanning) return false;
              if (actor.move([4, 0], delta)) scanning = false;
              return false; // Movement already consumed this tick. No patrol write.
            },
            inspect: () => ({ scanning }),
            save: () => scanning,
            restore(value) {
              if (typeof value !== 'boolean') throw TypeError('invalid inspection phase');
              scanning = value;
            },
            dispose() {
              disposed++;
            },
          };
        },
      });
      level.add(level.register('driver', new Group()));
    });
    game.levels.go('hangar');
    return { game, unit };
  }
  const first = robot();
  assert.equal(first.unit.state, 'patrol');
  assert(first.unit.talk(first.game.find('driver')));
  first.game.step();
  assert.equal(first.unit.state, 'scanning');
  assert.equal(first.unit.object.position.z, 0);
  const save = first.game.save();
  const next = robot(save);
  assert.deepEqual(next.game.snapshot().components['npc:unit'].behavior, {
    kind: 'inspection',
    scanning: true,
  });
  for (let i = 0; i < 42; i++) {
    first.game.step();
    next.game.step();
    assert.deepEqual(next.game.save(), first.game.save());
  }
  assert.equal(next.unit.state, 'patrol');
  const model = next.unit.object;
  next.game.levels.clear();
  assert.equal(getNPC(model), undefined);
  assert.equal(disposed, 1);
  assert.throws(() => robot(save, 'different'), /Cannot restore NPC/);
  assert.equal(disposed, 2);
  save.levels.hangar['npc:unit'].behavior.data = 42;
  assert.throws(() => robot(save), /invalid inspection phase/);
});

test('presentation is owned by the game even after the combat policy finishes', () => {
  const game = createGame();
  let guide;
  const other = new Group();
  game.levels.add('arena', (level) => {
    const grid = level.own(new NavGrid(3, 3));
    level.add(other);
    guide = addNPC(level, 'trainer', new Group(), {
      grid,
      behavior: huntQuest({
        title: 'Practice',
        enemy: other,
        reward: 'Score',
        combat: { enemyHp: 1 },
      }),
    });
  });
  game.levels.go('arena');
  guide.talk(other);
  game.step();
  assert.equal(guide.behavior.quest, 'ready');
  assert.equal(other.visible, true);
});
