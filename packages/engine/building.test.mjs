import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import test from 'node:test';
import * as T from '../../target/tide3d-three/index.js';
import { initSync, Simulation } from '../../target/tide3d-three/backend.js';

initSync({
  module: readFileSync(new URL('../../target/tide3d-three/backend_bg.wasm', import.meta.url)),
});
const hook = registerHooks({
  resolve(name, ctx, next) {
    return name === '@tide3d/three'
      ? {
          url: new URL('../../target/tide3d-three/index.js', import.meta.url).href,
          shortCircuit: true,
        }
      : next(name, ctx);
  },
});
const { Game, levels: levelsSystem, physics: physicsSystem, models: modelsSystem, AssetStream, NavGrid } = await import('./index.js');
const { addBuildSite } = await import('./kits.js');
hook.deregister();
globalThis.__tideAgent = true;
globalThis.__tideHost = { createSimulation: () => new Simulation() };
const setup = () => new Game({ systems: [levelsSystem, physicsSystem, modelsSystem], scene: new T.Scene(), camera: new T.PerspectiveCamera() });
const model = new T.Mesh(new T.BoxGeometry(3, 2, 1));
model.position.y = 1;
const options = {
  pieces: { wall: { model, size: [3, 2, 1], tags: ['barrier'], cost: { wood: 2 } } },
  inventory: { wood: 4 },
  blocked: ({ x }) => x > 4,
  persist: true,
};
const hit = (g, x = 0, z = 0) => g.physics.overlapSphere([x, 1, z], 0.1).length;
test('one definition snaps, previews, checks and builds, sharing geometry with material isolation', () => {
  const g = setup();
  let site;
  g.levels
    .add('a', (l) => {
      site = addBuildSite(l, 'camp', options);
    })
    .go('a');
  g.start();
  const before = g.scene.getObjectByName('a').children.length;
  assert.equal(site.preview('wall', [0.2, 0], 1).ok, true);
  assert.equal(site.preview('wall', [7, 0]).reason, 'blocked');
  assert.equal(hit(g), 0);
  const wall = site.place('wall', new T.Vector3(0.2, 0, 0.3), 1);
  assert.equal(wall.x, 0);
  assert.equal(wall.depth, 3);
  assert.equal(g.find(wall.id).children[0].geometry, model.geometry);
  assert.equal(g.find(wall.id).children[0].material, model.material);
  assert.equal(site.check('wall', [0, 1]).reason, 'occupied');
  assert.equal(site.place('wall', [0, 1]), undefined);
  assert.equal(site.inventory.count('wood'), 2);
  assert.ok(site.place('wall', [2, 0]));
  assert.equal(site.check('wall', [-3, 0]).reason, 'resources');
  g.step();
  assert.equal(hit(g, 0, 1), 1);
  assert.equal(hit(g, 0, 2), 0);
  assert.ok(site.remove(wall.id, { refund: true }));
  assert.equal(site.remove(wall.id, { refund: true }), false);
  assert.equal(site.inventory.count('wood'), 2);
  assert.equal(g.find(wall.id), undefined);
  assert.equal(g.query('barrier').length, 1);
  site.setActive(false);
  g.step();
  assert.equal(hit(g, 0, 1), 0);
  assert.equal(g.scene.getObjectByName('a').children.length, before);
  assert.equal(site.check('wall', [0, 0]).reason, 'inactive');
});
test('successful and blocked previews are directly inspectable JSON values', () => {
  const g = setup();
  let preview;
  g.levels
    .add('a', (l) => {
      const site = addBuildSite(l, 'room', options);
      l.inspect('build', () => ({ preview }));
      preview = site.preview('wall', [0, 0]);
      l.onInput('reject', () => {
        preview = site.preview('wall', [7, 0]);
      });
    })
    .go('a');
  g.start();
  assert.deepEqual(g.levels.gameplay().components.build.preview, preview);
  assert.equal(preview.ok, true);
  g.step([{ action: 'reject', pressed: true }]);
  assert.equal(g.levels.gameplay().components.build.preview.reason, 'blocked');
});
test('failed ID registration rolls back cost, clone, collider and tags', () => {
  const g = setup();
  g.levels
    .add('a', (l) => {
      const site = addBuildSite(l, 'camp', options);
      l.register('camp/1', new T.Group());
      assert.throws(() => site.place('wall', [0, 0]), /Duplicate/);
      assert.equal(site.inventory.count('wood'), 4);
      assert.equal(l.root.children.length, 0);
      assert.deepEqual(site.buildings, []);
    })
    .go('a');
  g.start();
  assert.equal(hit(g), 0);
});
test('streaming releases the live scope and restores one set of shapes without charging again', () => {
  const g = setup();
  let site;
  g.levels
    .add('a', (l) => {
      site = addBuildSite(l, 'camp', options);
    })
    .go('a');
  const wall = site.place('wall', [0, 0]);
  g.start();
  for (let i = 0; i < 20; i++) {
    site.setActive(false);
    g.step();
    assert.equal(hit(g), 0);
    assert.equal(g.query('barrier').length, 0);
    site.setActive(true);
    g.step();
    assert.equal(hit(g), 1);
  }
  site.setActive(false);
  const checkpoint = g.save({ hp: 5 });
  site.remove(wall.id, { refund: true });
  assert.equal(g.load(checkpoint).hp, 5);
  g.levels.go('a');
  g.step();
  assert.equal(site.inventory.count('wood'), 2);
  assert.equal(site.buildings[0].id, wall.id);
  assert.equal(hit(g), 1);
  assert.ok(site.place('wall', [3, 0]));
  assert.equal(site.buildings[1].id, 'camp/2');
  g.levels.clear();
  g.step();
  assert.equal(hit(g), 0);
  assert.throws(() => site.place('wall', [0, 0]), /disposed/);
});
test('first physics result works on tick zero and is cancelled if the level departs', () => {
  const g = setup(),
    calls = [];
  g.levels
    .add('a', (l) => {
      const site = addBuildSite(l, 'camp', { ...options, persist: false });
      site.place('wall', [0, 0]);
      l.onReady(() => calls.push([g.tick, hit(g)]));
      l.onReady(() => calls.push('cancelled'))();
    })
    .go('a');
  g.start();
  g.step();
  g.levels.go('a');
  g.levels.go('a');
  g.step();
  g.step();
  assert.deepEqual(calls, [
    [0, 1],
    [2, 1],
  ]);
});
test('one state per ID survives dormancy and checkpoints with optional state fields', () => {
  const game = setup();
  let site;
  const state = { hp: 6, title: 'red', locked: false };
  const onSync = (clone, values, item) => {
    assert.equal(values, item.state);
    clone.scale.y = values.hp / 6;
    if (values.hp < 0) throw Error('Invalid health');
  };
  game.levels
    .add('a', (level) => {
      site = addBuildSite(level, 'camp', {
        pieces: { wall: { model, size: [3, 2, 1], state, onSync } },
        persist: true,
      });
    })
    .go('a');
  game.start();
  const a = site.place('wall', [0, 0]);
  const b = site.place('wall', [4, 0]);
  const scale = () => game.find(a.id).children[0].scale.y;
  const old = game.save({});
  delete old.levels.a['build:camp'].buildings[0].state;
  assert.throws(() => {
    a.state.hp = 0;
  }, TypeError);
  for (const patch of [
    { hp: Infinity },
    { hp: '3' },
    { extra: true },
    { hp: null },
    { hp: undefined },
    [],
    null,
  ])
    assert.throws(() => site.setState(a.id, patch), TypeError);
  assert.throws(() => site.setState(a.id, { hp: -1 }), /Invalid health/);
  assert.equal(scale(), 1);
  assert.ok(site.setState(a.id, { hp: 3, locked: true }));
  assert.equal(scale(), 0.5);
  assert.equal(model.scale.y, 1);
  assert.equal(b.state.hp, 6);
  const saved = game.save({});
  site.setActive(false);
  assert.equal(site.mounted.length, 0);
  assert.equal(site.buildings.length, 2);
  assert.equal(game.find(a.id), undefined);
  site.setState(a.id, { hp: 2 });
  site.setActive(true);
  assert.equal(scale(), 1 / 3);
  assert.equal(a.state.hp, 2);
  game.load(saved);
  game.levels.go('a');
  assert.equal(scale(), 0.5);
  assert.equal(site.mounted[0].state.locked, true);
  site.setActive(false);
  assert.ok(site.remove(a.id));
  assert.equal(site.setState(a.id, { hp: 1 }), false);
  assert.equal(game.save().levels.a['build:camp'].buildings.length, 1);
  game.load(old);
  game.levels.go('a');
  assert.equal(scale(), 1);
  assert.equal(site.mounted[0].state.locked, false);
  game.levels.clear();
});

test('100 rotated builds release state, tags, nav and physical footprints without clearing terrain', () => {
  const game = setup();
  let site, grid;
  game.levels
    .add('a', (level) => {
      grid = level.own(new NavGrid(7, 7));
      grid.setBlocked(3, 4);
      site = addBuildSite(level, 'camp', {
        ...options,
        navigation: { grid, origin: [-3, -3] },
        pieces: { wall: { ...options.pieces.wall, state: { hp: 3 } } },
      });
    })
    .go('a');
  game.start();
  for (let i = 0; i < 100; i++) {
    const b = site.place('wall', [0, 0], 1);
    assert.equal(site.inventory.count('wood'), 2);
    site.setState(b.id, { hp: 1 });
    game.step();
    assert.ok(grid.isBlocked(3, 2));
    assert.ok(grid.isBlocked(3, 3));
    assert.equal(grid.isBlocked(4, 3), false);
    assert.equal(hit(game, 0, -1), 1);
    if (!i) {
      site.setActive(false);
      game.step();
      assert.equal(grid.isBlocked(3, 2), false);
      assert.equal(hit(game), 0);
      site.setActive(true);
      assert.equal(site.mounted[0].state.hp, 1);
    }
    site.remove(b.id, { refund: true });
    game.step();
    assert.equal(site.inventory.count('wood'), 4);
    assert.equal(grid.isBlocked(3, 2), false);
    assert.equal(grid.isBlocked(3, 4), true);
    assert.equal(hit(game), 0);
    assert.equal(game.query('barrier').length, 0);
    assert.deepEqual(game.save().levels.a['build:camp'].buildings, []);
  }
  game.levels.clear();
});

test('a failed appearance callback cannot spend resources or leave live bindings', () => {
  const game = setup();
  let site, grid;
  game.levels
    .add('a', (level) => {
      grid = level.own(new NavGrid(5, 5));
      site = addBuildSite(level, 'camp', {
        ...options,
        navigation: { grid },
        pieces: {
          wall: {
            ...options.pieces.wall,
            onSync() {
              throw Error('paint failed');
            },
          },
        },
      });
    })
    .go('a');
  game.start();
  assert.throws(() => site.place('wall', [1, 1]), /paint failed/);
  game.step();
  assert.equal(grid.revision, 0);
  assert.equal(hit(game, 1, 1), 0);
  assert.equal(site.inventory.count('wood'), 4);
  assert.equal(site.snapshot().next, 1);
  game.levels.clear();
});

const flush = () => new Promise((r) => setImmediate(r));
function streaming() {
  const g = setup();
  let bank, area, level;
  g.levels
    .add('a', (l) => {
      level = l;
      bank = l.own(new AssetStream({ budgetBytes: 8 }));
      area = bank.regions(l, { radius: 3, retain: 4, preload: 8, concurrency: 1 });
    })
    .go('a');
  g.start();
  const scene = (id) =>
    g.loadScene({
      version: 1,
      nodes: [{ id, at: [0, 1, 0], body: { type: 'static', size: [1, 1, 1] } }],
    });
  return { g, bank, area, scene, level };
}
test('closest cell wins, shell preloads without a body, hysteresis prevents flapping', async () => {
  const { g, bank, area, scene } = streaming();
  const loads = [];
  for (const [key, x] of [
    ['far', 7],
    ['near', 0],
  ])
    area.add(
      bank.define(
        key,
        () => {
          loads.push(key);
          return scene(key);
        },
        { bytes: 2 },
      ),
      [x, 0],
    );
  area.update([0, 0]);
  assert.equal(area.stats.queued, 1);
  await flush();
  g.step();
  assert.deepEqual(loads, ['near', 'far']);
  assert.equal(hit(g), 1);
  area.update([3.6, 0]);
  await flush();
  assert.deepEqual(area.stats.active, ['near']);
  area.update([7, 0]);
  await flush();
  g.step();
  assert.deepEqual(area.stats.active, ['far']);
  assert.equal(g.find('near'), undefined);
  assert.equal(hit(g), 1);
  assert.equal(loads.length, 2);
  g.levels.clear();
  g.step();
  assert.equal(bank.stats.ready, 0);
  assert.equal(hit(g), 0);
});
test('late cell cannot attach after teleport, rejections stay observable until explicit retry', async () => {
  const { g, bank, area, scene } = streaming();
  let finish,
    fail = true;
  area.add(
    bank.define(
      'lag',
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    ),
    [0, 0],
  );
  area.add(
    bank.define('isle', () => {
      if (fail) throw Error('bad tile');
      return scene('isle');
    }),
    [20, 0],
  );
  area.update([0, 0]);
  await flush();
  area.update([20, 0]);
  finish(await scene('lag'));
  await flush();
  assert.equal(g.find('lag'), undefined);
  assert.match(area.stats.failures[0].error, /bad tile/);
  fail = false;
  area.update([20, 0]);
  await flush();
  assert.equal(g.find('isle'), undefined);
  assert.ok(area.retry('isle'));
  await flush();
  assert.ok(g.find('isle'));
  assert.equal(area.stats.running, 0);
});

test('zero cost stays numeric and a hit resolves the saved building identity', () => {
  const game = setup();
  game.levels
    .add('free', (level) => {
      const site = addBuildSite(level, 'park', {
        pieces: { marker: { model, size: [1, 2, 1], cost: { stone: 0 } } },
      });
      const row = site.place('marker', [0, 0]);
      assert.equal(site.inventory.count('stone'), 0);
      assert.deepEqual(site.snapshot().inventory.amounts, {});
      level.onReady(() => {
        const hit = game.physics.raycast([0, 1, 3], [0, 0, -1]);
        assert.equal(hit.body.object.userData.buildingId, row.id);
      });
    })
    .go('free');
  game.start();
});

test('two sites borrow one store, with no second spend in onSync or duplicate save data', () => {
  const game = setup();
  let a, b;
  let nested = true;
  game.levels
    .add('camp', (level) => {
      a = addBuildSite(level, 'a', options);
      b = addBuildSite(level, 'b', {
        inventory: a.inventory,
        persist: true,
        pieces: {
          post: {
            ...options.pieces.wall,
            cost: { wood: 2, stone: 1 },
            onSync() {
              if (nested) a.inventory.spend({ wood: 1 });
            },
          },
        },
      });
    })
    .go('camp');
  game.start();
  assert.equal(b.check('post', [0, 0]).reason, 'resources');
  a.inventory.grant({ stone: 1 });
  assert.throws(() => b.place('post', [0, 0]), /in use/);
  assert.deepEqual(a.inventory.snapshot().amounts, { wood: 4, stone: 1 });
  assert.equal(b.buildings.length, 0);
  assert.equal(game.find('b/1'), undefined);
  nested = false;
  assert.equal(b.place('post', [0, 0]).id, 'b/1');
  const checkpoint = game.save();
  assert.deepEqual(checkpoint.levels.camp['build:a'].inventory.amounts, { wood: 2 });
  assert.equal(checkpoint.levels.camp['build:b'].inventory, null);
  a.inventory.grant({ stone: Number.MAX_SAFE_INTEGER });
  assert.throws(() => b.remove('b/1', { refund: true }), /overflow/);
  assert.ok(game.find('b/1'));
  assert.equal(b.buildings.length, 1);
  assert.equal(a.inventory.count('wood'), 2);
  game.load(checkpoint);
  game.levels.go('camp');
  assert.equal(a.inventory, b.inventory);
  assert.deepEqual(a.inventory.snapshot().amounts, { wood: 2 });
  assert.ok(b.remove('b/1', { refund: true }));
  assert.deepEqual(a.inventory.snapshot().amounts, { wood: 4, stone: 1 });
  game.stop();
});
