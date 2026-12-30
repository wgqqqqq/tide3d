import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test from 'node:test';
import { AssetStream } from './stream.js';
const core = new URL('../../target/tide3d-three/three.core.js', import.meta.url).href;
const hooks = registerHooks({
  resolve(name, c, next) {
    if (name === '@tide3d/three') return { url: core, shortCircuit: true };
    return next(name, c);
  },
});
const T = await import(core);
const { loadScene } = await import('./scene-asset.js');
const { Levels } = await import('./levels.js');
hooks.deregister();

function testKit() {
  let loads = 0,
    drops = 0;
  const models = {
    async load(bytes) {
      loads++;
      if (!bytes.length) throw Error('bad GLB');
      const mesh = new T.Mesh(new T.BoxGeometry(), new T.MeshBasicMaterial());
      mesh.name = 'Bridge';
      mesh.position.x = 2;
      return {
        scene: new T.Group().add(mesh),
        dispose() {
          drops++;
          mesh.geometry.dispose();
          mesh.material.dispose();
        },
      };
    },
  };
  const nodes = ['a', 'b'].map((id, i) => ({
    id,
    at: [0, i, 0],
    asset: 'yard',
    node: 'Bridge',
    tags: ['platform'],
  }));
  const files = { yard: new Uint8Array([1]) };
  const levels = new Levels({ scene: new T.Scene() });
  return { nodes, files, models, levels, stats: () => [loads, drops] };
}
test('a scene parses once and shares mesh resources across a restart until final retirement', async () => {
  const { nodes, files, models, levels, stats } = testKit();
  const asset = await loadScene(models, { version: 1, nodes }, files);
  nodes[1].at[1] = 100;
  let placed;
  levels.add('yard', (level) => {
    placed = asset.spawn(level);
  });
  levels.go('yard');
  const original = placed;
  assert.equal(asset.active, 1);
  assert.equal(placed.get('b').position.y, 1);
  assert.equal(levels.query('platform').length, 2);
  const a = placed.get('a').children[0],
    b = placed.get('b').children[0];
  assert.equal(a.position.x, 2);
  assert.notEqual(a, b);
  assert.equal(a.geometry, b.geometry);
  assert.equal(a.material, b.material);
  levels.go('yard');
  assert.throws(() => original.get('b'), /inactive/);
  assert.equal(asset.active, 1);
  assert.equal(placed.get('b').children[0].geometry, b.geometry);
  asset.dispose();
  asset.dispose();
  assert.deepEqual(stats(), [1, 0]);
  assert.throws(() => levels.go('yard'), /disposed/);
  assert.equal(levels.find('a'), placed.get('a'));
  levels.clear();
  assert.deepEqual(stats(), [1, 1]);
  assert.equal(asset.active, 0);
  assert.equal(asset.assetCount, 0);
});

test('layout errors name their node and reject before any load', async () => {
  const { nodes, files, models, stats } = testKit();
  for (const broken of [
    { id: 'a' },
    { id: 'c', at: [0, 0, NaN] },
    { id: 'd', asset: 'toString' },
    { id: 'e', body: { type: 'kinematic', collider: 'ramp', size: [2, 1, 3], uphill: '+z' } },
    { id: 'f', body: { type: 'static', size: [1, 0, 1] } },
    { id: 'g', node: 'Bridge' },
  ]) {
    await assert.rejects(
      loadScene(models, { version: 1, nodes: [...nodes, broken] }, files),
      new RegExp('TIDE_SCENE_ASSET ' + broken.id),
    );
  }
  assert.deepEqual(stats(), [0, 0]);
});
test('unresolved names or broken dependencies retire imports already decoded', async () => {
  const { nodes, files, models, stats } = testKit();
  await assert.rejects(
    loadScene(
      models,
      { version: 1, nodes: [...nodes, { id: 'last', asset: 'yard', node: 'Pier' }] },
      files,
    ),
    /last.*Pier/,
  );
  await assert.rejects(
    loadScene(
      models,
      { version: 1, nodes: [...nodes, { id: 'last', asset: 'bad' }] },
      { ...files, bad: new Uint8Array() },
    ),
    /bad GLB/,
  );
  assert.deepEqual(stats(), [3, 2]);
});
test('a scene arriving after a level exit cannot spawn into another level', async () => {
  const { nodes, files, models, levels } = testKit();
  const ready = loadScene(models, { version: 1, nodes }, files);
  let receipt;
  levels.add('old', (l) => {
    receipt = l.whenReady(ready, (asset) => asset.spawn(l));
  });
  levels.add('new', () => {});
  levels.go('old');
  levels.go('new');
  assert.equal(await receipt, false);
  const asset = await ready;
  assert.equal(asset.active, 0);
  asset.dispose();
  assert.equal(levels.find('a'), undefined);
});

test('platform and ramp handles roll back on a failed level build', async () => {
  const { models } = testKit();
  const byObject = new Map();
  const physics = {
    get: (object) => byObject.get(object)?.body,
    attach(object, options) {
      const body = {
        object,
        ...options,
        destroy() {
          assert.equal(byObject.delete(object), true);
        },
      };
      byObject.set(object, { body });
      return body;
    },
  };
  const levels = new Levels({ scene: new T.Scene(), physics });
  const yard = await loadScene(models, {
    version: 1,
    nodes: [
      { id: 'dock', body: { type: 'static', collider: 'ramp', uphill: '-x', size: [6, 1, 4] } },
      { id: 'lift', at: [1, 2, 3], body: { type: 'kinematic', size: [3, 1, 4] } },
    ],
  });
  let current;
  levels.add('yard', (l) => {
    current = yard.spawn(l);
  });
  levels.add('broken', (l) => yard.spawn(l).kinematic('dock'));
  levels.go('yard');
  assert.equal(current.body('dock').uphill, '-x');
  assert.deepEqual(current.kinematic('lift').object.position.toArray(), [1, 2, 3]);
  current.size('lift')[0] = 100;
  assert.equal(current.size('lift')[0], 3);
  assert.throws(() => levels.go('broken'), /dock.*kinematic/);
  assert.equal(yard.active, 1);
  assert.equal(byObject.size, 2);
  assert.equal(levels.find('dock'), current.get('dock'));
  current.body('dock').destroy();
  levels.clear();
  assert.equal(byObject.size, 0);
  assert.equal(yard.active, 0);
  assert.throws(() => current.body('lift'), /inactive level/);
  yard.dispose();
});

test('unloading and respawning in one level keeps the shared GLB, removes only owned tags', async () => {
  const { models, files, levels, stats, nodes } = testKit();
  const asset = await loadScene(models, { version: 1, nodes }, files);
  let current;
  levels.add('yard', (l) => {
    current = l;
  });
  levels.go('yard');
  const other = current.register('visitor', new T.Group(), ['platform']);
  const first = asset.spawn(current);
  const mesh = first.get('a').children[0];
  const alias = current.register('alias', first.get('b'), ['platform', 'visitor']);
  first.dispose();
  assert.equal(mesh.parent, null);
  assert.deepEqual(current.query('platform'), [other, alias]);
  assert.deepEqual(current.objectIndex().get(alias), {
    gameIds: ['alias'],
    tags: ['platform', 'visitor'],
  });
  for (let i = 0; i < 100; i++) {
    const next = asset.spawn(current);
    assert.equal(next.get('a').children[0].geometry, mesh.geometry);
    assert.equal(next.disposed, false);
    assert.equal(asset.active, 1);
    first.dispose();
    assert.equal(current.find('a'), next.get('a'));
    next.dispose();
    next.dispose();
    assert.equal(asset.active, 0);
    assert.equal(next.disposed, true);
    assert.equal(current.root.children.length, 0);
    assert.equal(current.find('a'), undefined);
    assert.equal(current.query('platform').length, 2);
    assert.throws(() => next.get('a'), /inactive/);
  }
  assert.deepEqual(stats(), [1, 0]);
  asset.dispose();
  levels.clear();
  assert.deepEqual(stats(), [1, 1]);
});

test('level.loadScene retires exclusive imports on exit, even before parsing finishes', async () => {
  const { models, files, stats, nodes } = testKit();
  const layout = { version: 1, nodes };
  let old, yard;
  const levels = new Levels({
    scene: new T.Scene(),
    loadScene: (...args) => loadScene(models, ...args),
  });
  levels.add('load', (l) => {
    old = l.loadScene(layout, files);
  });
  levels.add('yard', (l) => {
    yard = l;
  });
  levels.go('load');
  levels.go('yard');
  const next = yard.loadScene(layout, files);
  assert.equal(await old, undefined);
  const stage = await next;
  assert.equal(yard.find('b'), stage.get('b'));
  assert.deepEqual(stats(), [2, 1]);
  await assert.rejects(yard.loadScene(layout, files), /already registered/);
  assert.deepEqual(stats(), [3, 2]);
  assert.equal(yard.find('b'), stage.get('b'));
  stage.dispose();
  assert.deepEqual(stats(), [3, 3]);
  await assert.rejects(yard.loadScene(layout, { yard: new Uint8Array() }), /bad GLB/);
  assert.equal(yard.find('a'), undefined);
  const retry = await yard.loadScene(layout, files);
  const pending = yard.loadScene(layout, { yard: new Uint8Array() });
  levels.clear();
  assert.equal(await pending, undefined);
  assert.equal(retry.disposed, true);
  assert.deepEqual(stats(), [6, 4]);
});

test('an async scene failure midway through binding rolls back only its own nodes and physics', async () => {
  const { models, files, stats, nodes } = testKit();
  const layout = {
    version: 1,
    nodes: nodes.map((n) => ({ ...n, body: { type: 'static', size: [2, 1, 3] } })),
  };
  const byObject = new Map();
  let fail = true;
  const physics = {
    get: (object) => byObject.get(object)?.body,
    attach(object) {
      if (fail && object.name === 'b') throw Error('body failed');
      const body = {
        destroy() {
          assert.equal(byObject.delete(object), true);
        },
      };
      byObject.set(object, { body });
      return body;
    },
  };
  const levels = new Levels({
    scene: new T.Scene(),
    physics,
    loadScene: (...args) => loadScene(models, ...args),
  });
  let yard;
  const player = new T.Group();
  levels.add('yard', (l) => {
    yard = l;
    l.add(player);
  });
  levels.go('yard');
  await assert.rejects(yard.loadScene(layout, files), /body failed/);
  assert.equal(byObject.size, 0);
  assert.deepEqual(yard.root.children, [player]);
  assert.deepEqual(yard.query('platform'), []);
  assert.deepEqual(stats(), [1, 1]);
  fail = false;
  const retry = await yard.loadScene(layout, files);
  assert.equal(byObject.size, 2);
  retry.body('b').destroy();
  retry.dispose();
  levels.clear();
  assert.equal(byObject.size, 0);
  assert.deepEqual(stats(), [2, 2]);
});

test('competing loadScene calls keep the first successful mount, independent of start order', async () => {
  const { models, files, nodes, stats } = testKit();
  const layout = { version: 1, nodes };
  let yard, resume;
  const delayed = new Promise((resolve) => {
    resume = resolve;
  });
  const levels = new Levels({
    scene: new T.Scene(),
    loadScene: (data, sources) =>
      loadScene(
        {
          async load(bytes) {
            if (bytes[0] === 2) await delayed;
            return models.load(bytes);
          },
        },
        data,
        sources,
      ),
  });
  levels.add('yard', (l) => {
    yard = l;
  });
  levels.go('yard');
  const pending = yard.loadScene(layout, { yard: new Uint8Array([2]) });
  const current = await yard.loadScene(layout, files);
  resume();
  await assert.rejects(pending, /already registered/);
  assert.equal(current.get('a'), levels.find('a'));
  assert.equal(levels.query('platform').length, 2);
  assert.deepEqual(stats(), [2, 1]);
  levels.clear();
  assert.deepEqual(stats(), [2, 2]);
});

test('scene retirement deduplicates imported objects and continues after a failed disposer', async () => {
  const drops = [];
  const model = (id) => ({
    scene: new T.Group(),
    dispose() {
      drops.push(id);
      if (id === 'shared') throw Error('driver');
    },
  });
  const shared = model('shared');
  const models = { load: (file) => (file === 'shared' ? shared : model(file)) };
  const files = { a: 'shared', alias: 'shared', b: 'other' };
  const asset = await loadScene(
    models,
    {
      version: 1,
      nodes: Object.keys(files).map((id) => ({ id, asset: id })),
    },
    files,
  );
  const levels = new Levels({ scene: new T.Scene() });
  levels.add('stage', (level) => {
    asset.spawn(level);
  });
  levels.go('stage');
  asset.dispose();
  assert.equal(asset.active, 1);
  assert.deepEqual(drops, []);
  assert.throws(() => levels.clear(), AggregateError);
  assert.equal(asset.active, 0);
  assert.equal(asset.assetCount, 0);
  asset.dispose();
  assert.deepEqual(drops, ['shared', 'other']);
});

test('a level owns the lease while another caller can keep the shared value alive', async () => {
  const { levels } = testKit();
  const stream = new AssetStream({ budgetBytes: 0 });
  let room,
    drops = 0;
  levels.add('yard', (level) => {
    room = level;
  });
  levels.go('yard');
  const ref = stream.define(
    'mesh',
    () => ({
      dispose() {
        drops++;
      },
    }),
    { bytes: 1 },
  );
  const managed = await ref.acquire(room);
  const peer = await ref.acquire();
  assert.equal(managed.value, peer.value);
  assert.throws(() => room.own(peer.value), /already has an owner/);
  levels.clear();
  assert.throws(() => managed.value, /released/);
  assert.equal(drops, 0);
  peer.dispose();
  assert.equal(drops, 1);
  stream.dispose();
});

test('a late lease cannot attach to a closed level', async () => {
  const { levels } = testKit();
  const stream = new AssetStream({ budgetBytes: 0 });
  let room,
    resume,
    drops = 0;
  const barrier = new Promise((done) => {
    resume = done;
  });
  levels.add('yard', (level) => {
    room = level;
  });
  levels.go('yard');
  const ref = stream.define('mesh', () => barrier, { bytes: 1 });
  const pending = ref.acquire(room);
  levels.clear();
  resume({
    dispose() {
      drops++;
    },
  });
  await assert.rejects(pending, /Inactive level/);
  assert.equal(stream.stats.pinned, 0);
  assert.equal(drops, 1);
  stream.dispose();
});

test('disposing a mounted scene directly vacates the slot and releases its lease', async () => {
  const { levels, models, nodes, files, stats } = testKit();
  const stream = new AssetStream({ budgetBytes: 0 });
  const ref = stream.define('yard', () => loadScene(models, { version: 1, nodes }, files), {
    bytes: 4,
  });
  let slot;
  levels
    .add('yard', (level) => {
      slot = stream.slot(level);
    })
    .go('yard');
  const stage = await slot.show(ref);
  assert.equal(stream.stats.pinned, 1);
  stage.dispose();
  assert.equal(slot.current, undefined);
  assert.equal(slot.key, undefined);
  assert.equal(stream.stats.pinned, 0);
  assert.deepEqual(stats(), [1, 1]);
  const next = await slot.show(ref);
  stage.dispose();
  assert.equal(slot.current, next);
  levels.clear();
  assert.deepEqual(stats(), [2, 2]);
  stream.dispose();
});

test('async teardown is reported immediately and cannot race a new owner', async () => {
  const { levels } = testKit();
  let reject, room;
  const pending = new Promise((_, fail) => {
    reject = fail;
  });
  const value = { dispose: () => pending };
  levels
    .add('initial', (level) => {
      level.own(value);
    })
    .go('initial');
  assert.throws(
    () => levels.clear(),
    (e) => e instanceof AggregateError && /synchronous resource disposal/.test(e.errors[0].message),
  );
  levels
    .add('next', (level) => {
      room = level;
    })
    .go('next');
  assert.throws(() => room.own(value), /already has an owner/);
  reject(Error('late failure'));
  await new Promise((resolve) => setImmediate(resolve));
  value.dispose = () => {};
  room.own(value);
  levels.clear();
});
