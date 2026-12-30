// Exercise the public Game API with the Rust/Wasm simulation and no GPU.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import test from 'node:test';
import {
  Group,
  Scene,
  PerspectiveCamera,
  Mesh,
  IcosahedronGeometry,
} from '../../target/tide3d-three/index.js';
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
const { Game, physics: physicsSystem, levels: levelsSystem, ui: uiSystem, audio: audioSystem, models: modelsSystem } = await import('./index.js');
hook.deregister();
globalThis.__tideAgent = true;
globalThis.__tideHost = { createSimulation: () => new Simulation() };

const createGame = () => new Game({ systems: [physicsSystem, levelsSystem, uiSystem, audioSystem, modelsSystem], scene: new Scene(), camera: new PerspectiveCamera() }).start();
const patrol = { path: [[100, 0, 0]], speed: 1 };
function press(game, action) {
  game.step([
    { action, pressed: true },
    { action, pressed: false },
  ]);
}

test('100 room visits retire local patrols and inputs while the player keeps moving', () => {
  const game = createGame();
  const player = new Group();
  game.scene.add(player);
  game.actors.add(player, patrol);
  const residents = [];
  let taps = 0,
    globalTaps = 0;
  game.input.on('use', () => globalTaps++);
  game.levels.add('room', (level) => {
    const npc = level.register('vendor', new Group(), ['merchant']);
    const actor = level.actor(npc, patrol);
    assert.equal(actor.object, npc);
    assert.equal(npc.parent, level.root);
    residents.push(npc);
    level.onInput('use', () => taps++);
  });
  game.levels.add('road', () => {});
  for (let i = 0; i < 100; i++) {
    game.levels.go('room');
    assert.equal(game.find('vendor'), residents[i]);
    press(game, 'use');
    game.levels.go('road');
    assert.equal(game.find('vendor'), undefined);
    assert.deepEqual(game.query('merchant'), []);
    press(game, 'use');
  }
  assert.equal(taps, 100);
  assert.equal(globalTaps, 200);
  assert.ok(residents.every((npc) => npc.parent === null && npc.position.x === 1 / 60));
  const before = player.position.x;
  game.step();
  assert.ok(player.position.x > before);
  game.levels.clear();
  assert.deepEqual(game.scene.children, [player]);
});

test('IDs are local and independent of names, hierarchy, tag mutation and query results', () => {
  const game = createGame();
  const parent = new Group(),
    child = new Group(),
    second = new Group();
  parent.add(child);
  const tags = ['npc', 'npc', 'fast'];
  let retired;
  game.levels.add('harbor', (level) => {
    retired = level;
    level.add(parent);
    assert.equal(level.register('crew.bot', child, tags), child);
    level.actor(child);
    assert.equal(child.parent, parent);
    assert.throws(() => level.register('crew.bot', second), /crew.bot.*harbor/);
    assert.throws(() => level.register(' ', second), /object ID/);
    assert.throws(() => level.register('boat', second, ['bad', '']), /tag/);
    assert.throws(() => level.register('boat', {}), /Object3D/);
    level.register('boat', second, ['npc']);
  });
  game.levels.go('harbor');
  child.name = 'new display name';
  tags.push('bad');
  assert.equal(game.find('crew.bot'), child);
  assert.deepEqual(game.query('bad'), []);
  game.query('npc').reverse().pop();
  assert.deepEqual(game.query('npc'), [child, second]);
  assert.deepEqual(game.query('fast'), [child]);
  game.levels.clear();
  assert.equal(game.find('crew.bot'), undefined);
  assert.deepEqual(game.query('npc'), []);
  assert.throws(() => retired.register('orphan', new Group()), /Inactive/);
  assert.throws(() => retired.actor(new Group()), /Inactive/);
  assert.throws(() => retired.onInput('use', () => {}), /Inactive/);
});

test('failed builders leave committed lookups and shared listeners intact', () => {
  const game = createGame();
  const first = new Group(),
    aborted = new Group(),
    next = new Group();
  let taps = 0,
    ticks = 0,
    failedTaps = 0;
  const onTap = () => taps++;
  const onStep = () => ticks++;
  function build(level, obj) {
    level.register('vendor', obj, ['npc']);
    level.actor(obj, patrol);
    level.onInput('use', onTap);
    level.onTick(onStep);
  }
  game.levels.add('first', (l) => build(l, first));
  game.levels.add('broken', (level) => {
    build(level, aborted);
    level.onInput('use', () => failedTaps++);
    assert.equal(game.find('vendor'), first);
    assert.equal(level.find('vendor'), aborted);
    assert.deepEqual(level.query('npc'), [aborted]);
    assert.throws(() => level.actor(first), /different scene or level/);
    throw Error('missing depot');
  });
  game.levels.add('next', (l) => build(l, next));
  game.levels.go('first');
  assert.throws(() => game.levels.go('broken'), /missing depot/);
  assert.equal(game.find('vendor'), first);
  assert.equal(aborted.parent, null);
  press(game, 'use');
  assert.equal(aborted.position.x, 0);
  assert.equal(first.position.x, 1 / 60);
  assert.equal(failedTaps, 0);
  assert.equal(taps, 1);
  assert.equal(ticks, 1);
  game.levels.go('next');
  press(game, 'use');
  assert.equal(taps, 2);
  assert.equal(ticks, 2);
  assert.deepEqual(game.query('npc'), [next]);
});

test('a transition inside an action does not replay the same press in the incoming level', () => {
  const game = createGame();
  const seen = [];
  game.levels.add('west', (level) => {
    level.afterPhysics(() => assert.fail('retired by input'));
    const stop = level.onInput('enter', () => seen.push('cancelled'));
    stop();
    level.onInput('enter', (event) => {
      seen.push('west' + event.tick);
      game.levels.go('east');
    });
    level.onInput('enter', () => seen.push('stale'));
  });
  game.levels.add('east', (level) => {
    level.onInput('enter', (event) => seen.push('east' + event.tick));
    level.onTick(({ tick }) => seen.push('move' + tick));
    level.afterPhysics(({ tick }) => seen.push('after' + tick));
  });
  game.levels.go('west');
  press(game, 'enter');
  assert.deepEqual(seen, ['west1', 'move1', 'after1']);
  press(game, 'enter');
  assert.deepEqual(seen, ['west1', 'move1', 'after1', 'east2', 'move2', 'after2']);
});

test('a throwing asset disposer still detaches actors and the level root', () => {
  const game = createGame();
  const npc = new Group();
  game.levels.add('pier', (level) => {
    level.assets.prefab('roof', () => new Group(), {
      dispose() {
        throw Error('failed roof cleanup');
      },
    });
    level.actor(npc, patrol);
  });
  game.levels.go('pier');
  assert.throws(() => game.levels.clear(), AggregateError);
  game.step();
  assert.equal(npc.position.x, 0);
  assert.equal(npc.parent, null);
  assert.equal(game.scene.children.length, 0);
});

test('a tick that changes levels neither advances a new actor nor runs stale callbacks', () => {
  const game = createGame();
  const npc = new Group();
  game.levels.add('from', (level) => {
    level.onTick(() => game.levels.go('to'));
    level.onTick(() => assert.fail('unloaded callback'));
  });
  game.levels.add('to', (level) => {
    level.actor(npc, patrol);
  });
  game.levels.go('from');
  game.step();
  assert.equal(npc.position.x, 0);
  game.step();
  assert.equal(npc.position.x, 1 / 60);
});

test('afterPhysics skips retired levels and starts with the next eligible onTick', () => {
  const game = createGame();
  const seen = [];
  game.levels.add('start', (level) => {
    level.onTick(() => game.levels.go('plate'));
    level.afterPhysics(() => assert.fail('retired by onTick'));
  });
  game.levels.add('plate', (level) => {
    const plate = new Group();
    const crate = new Group();
    crate.position.x = 5;
    level.add(plate, crate);
    level.body(plate, {
      type: 'sensor',
      size: [2, 2, 2],
      onEnter: () => game.levels.go('lift'),
    });
    const body = level.body(crate, { type: 'dynamic', size: [1, 1, 1] });
    level.onTick(() => body.teleport(0, 0, 0));
    level.afterPhysics(() => assert.fail('retired by trigger'));
  });
  game.levels.add('lift', (level) => {
    level.afterPhysics(({ tick }) => {
      seen.push('lift' + tick);
      game.levels.go('roof');
    });
    level.afterPhysics(() => assert.fail('retired by afterPhysics'));
  });
  game.levels.add('roof', (level) => {
    level.onTick(({ tick }) => seen.push('move' + tick));
    level.afterPhysics(({ tick }) => seen.push('roof' + tick));
  });
  game.levels.go('start');
  game.afterPhysics(({ tick }) => seen.push('game' + tick));
  assert.equal(game.advance(4 / 60), 4);
  assert.deepEqual(seen, ['game1', 'game2', 'game3', 'lift3', 'move4', 'game4', 'roof4']);
});

test('afterPhysics subscriptions are independent across failed builds, re-entry and exit', () => {
  const game = createGame();
  const seen = [];
  let active;
  const shared = ({ tick }) => seen.push(tick);
  game.levels.add('tower', (level) => {
    active = level;
    assert.throws(() => level.afterPhysics(null), TypeError);
    level.afterPhysics(shared);
    level.afterPhysics(shared)();
  });
  game.levels.add('broken', (level) => {
    level.afterPhysics(shared);
    throw Error('broken builder');
  });
  game.levels.go('tower');
  assert.throws(() => game.levels.go('broken'), /broken builder/);
  game.step();
  game.levels.go('tower');
  game.step();
  game.levels.clear();
  assert.throws(() => active.afterPhysics(shared), /Inactive/);
  game.step();
  assert.deepEqual(seen, [1, 2]);
});

test('inspection includes stable gameplay IDs even when a mesh is renamed', () => {
  const game = createGame();
  game.levels.add('port', (level) => {
    const node = level.register('courier', new Group(), ['npc']);
    level.register('friend', node, ['npc', 'quest']);
    node.name = 'new display name';
    level.add(node);
  });
  game.levels.go('port');
  const state = () => game.snapshot().scene.find((o) => o.gameIds?.includes('courier'));
  const row = state();
  assert.equal(row.name, 'new display name');
  assert.deepEqual(row.gameIds, ['courier', 'friend']);
  assert.deepEqual(row.tags, ['npc', 'quest']);
  row.tags.length = 0;
  assert.equal(state().tags.length, 2);
  game.levels.clear();
  assert.equal(state(), undefined);
});

test('the game selects level detail at render time without changing object identity', () => {
  const game = createGame();
  const fine = new IcosahedronGeometry(1, 1);
  const coarse = new IcosahedronGeometry(1, 0);
  const mesh = new Mesh(fine);
  game.levels.add('hill', (level) => {
    level.add(level.register('tree', mesh));
    level.detail.add(mesh, coarse, { size: 2 });
  });
  game.levels.go('hill');
  const draws = [];
  const renderer = {
    render() {
      draws.push(mesh.geometry);
    },
  };
  game.camera.position.z = 50;
  game.render(renderer);
  assert.equal(game.snapshot().detail.low, 1);
  game.camera.position.z = 3;
  game.render(renderer);
  assert.equal(game.find('tree'), mesh);
  assert.equal(draws[0], coarse);
  assert.equal(draws[1], fine);
  game.camera.position.z = 50;
  game.render(renderer);
  game.levels.clear();
  assert.equal(mesh.geometry, fine);
  assert.equal(game.levels.detail, undefined);
});

test('region hysteresis prevents repeated entry, supports pause and retires on exit', () => {
  const game = createGame();
  const player = new Group();
  let zone,
    enabled = true;
  const events = [];
  game.levels.add('lake', (level) => {
    level.add(player);
    const config = {
      center: [-3, 2],
      radius: 2,
      exitRadius: 3,
      enabled: () => enabled,
      onEnter: () => events.push('enter'),
      onExit: () => events.push('exit'),
    };
    zone = level.zone('dock', player, config);
    assert.throws(() => level.zone('dock', player, config), /Duplicate/);
    assert.throws(() => level.zone('bad', player, { ...config, exitRadius: 1 }), /radii/);
  });
  game.levels.go('lake');
  player.position.set(-1, 5, 2);
  game.step();
  assert.deepEqual(game.snapshot().zones, { dock: true });
  player.position.x = -0.2;
  game.step();
  assert.ok(zone.inside);
  enabled = false;
  player.position.x = 0.1;
  game.step();
  assert.ok(zone.inside);
  enabled = true;
  game.step();
  assert.ok(!zone.inside);
  player.position.x = -0.2;
  game.step();
  assert.ok(!zone.inside);
  player.position.x = -3;
  game.step();
  game.levels.clear();
  game.step();
  assert.ok(!zone.inside);
  assert.deepEqual(events, ['enter', 'exit', 'enter']);
  assert.equal(game.snapshot().zones, undefined);
});

test('retiring a patrol inside an interaction cannot remove a reused object in another level', () => {
  const game = createGame();
  const player = new Group();
  const resident = new Group();
  game.scene.add(player);
  const visited = [];
  game.levels.add('start', (level) => {
    level.actor(resident, {
      ...patrol,
      onInteract(_, actor) {
        visited.push('start');
        actor.remove();
        game.levels.clear();
        game.levels.go('next');
        actor.remove();
      },
    });
    level.onInput('use', () => game.actors.interact(player));
  });
  game.levels.add('next', (level) => {
    level.actor(resident, {
      ...patrol,
      onInteract(_, actor) {
        visited.push('next');
        game.levels.clear();
        actor.remove();
      },
    });
    level.onInput('use', () => game.actors.interact(player));
  });
  game.levels.go('start');
  game.step();
  assert.equal(resident.position.x, 1 / 60);
  press(game, 'use');
  assert.equal(resident.position.x, 2 / 60);
  press(game, 'use');
  game.step();
  assert.deepEqual(visited, ['start', 'next']);
  assert.equal(resident.position.x, 2 / 60);
  assert.equal(resident.parent, null);
  assert.equal(game.actors.interact(player), false);
});

test('a plain game and level do not create gameplay rules or save state for them', () => {
  const game = createGame();
  game.levels.add('blank', (level) => {
    for (const key of [
      'npc',
      'trade',
      'logistics',
      'settlement',
      'buildSite',
      'rpg',
      'party',
      'clock',
      'escort',
      'combat',
      'thirdPerson',
    ])
      assert.equal(key in level, false, key);
  });
  game.levels.go('blank');
  game.step();
  assert.deepEqual(game.save(), { version: 2, data: null });
  assert.equal('quests' in game, false);
  const scene = game.snapshot();
  assert.equal('progress' in scene, false);
  assert.equal('campaigns' in scene, false);
  game.levels.clear();
});
