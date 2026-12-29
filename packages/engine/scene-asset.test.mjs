import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test from 'node:test';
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
    byObject,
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
