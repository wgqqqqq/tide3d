// Exercise SDK ownership, sparse transfers and three.js fallback without a GPU.
// The corresponding real host packet test is tree::quickjs_sparse_updates.
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
const core = pathToFileURL(
  resolve(process.env.THREE_DIR || '../three.js', 'build/three.core.js'),
).href;
registerHooks({
  resolve(name, context, next) {
    if (name === './three.core.js') return { shortCircuit: true, url: core };
    return next(name, context);
  },
});
const T = await import(core);
const { TransformSync } = await import('../../packages/three/tree.js');
const backend = {
  createTransformTree() {
    const rows = [];
    return {
      update(n, input) {
        rows.length = n;
        const output = [],
          dirty = new Set();
        for (let i = 0; i < input.length; i += 12) {
          const [slot, parent, x, y, z, qx, qy, qz, qw, sx, sy, sz] = input.subarray(i, i + 12);
          const local = new T.Matrix4().compose(
            new T.Vector3(x, y, z),
            new T.Quaternion(qx, qy, qz, qw),
            new T.Vector3(sx, sy, sz),
          );
          rows[slot] = { parent, local };
          dirty.add(slot);
        }
        rows.forEach((row, i) => {
          if (!dirty.has(i) && !dirty.has(row.parent)) return;
          dirty.add(i);
          row.world =
            row.parent === -1
              ? row.local
              : new T.Matrix4().multiplyMatrices(rows[row.parent].world, row.local);
          output.push(i, ...row.local.elements, ...row.world.elements);
        });
        return Float64Array.from(output);
      },
    };
  },
};
const sync = new TransformSync();
const scene = new T.Scene(),
  ui = new T.Scene(),
  group = new T.Group(),
  item = new T.Object3D(),
  camera = new T.PerspectiveCamera(),
  skin = new T.SkinnedMesh();
scene.add(group, camera, skin);
group.add(item);
group.visible = false;
group.rotation.set(0.1, 0.8, 0.4);
group.scale.set(2, 4, -1);
item.position.x = 5;
const elements = item.matrixWorld.elements;
const snapshot = () => {
  const a = [];
  scene.traverse((o) =>
    a.push(...o.matrix.elements, ...o.matrixWorld.elements, o.matrixWorldNeedsUpdate),
  );
  return [...a, ...camera.matrixWorldInverse.elements, ...skin.bindMatrixInverse.elements];
};
function check(expected) {
  const stats = sync.update(backend, scene);
  for (const key in expected) assert.equal(stats[key], expected[key], key);
  const computed = snapshot();
  scene.updateMatrixWorld();
  assert.deepEqual(computed, snapshot());
  assert.equal(item.matrixWorld.elements, elements);
}
check({ matrixPath: 'rust', matrixUpdates: 3, matrixFallbacks: 2 });
assert.equal(sync.update(backend, ui).matrixUpdates, 1);
elements.fill(28);
check({ matrixCalls: 0, matrixBytes: 0, matrixNativeScan: false, matrixWrites: 96 });
group.position.z = 2;
check({ matrixUpdates: 2, matrixBytes: 96 + 2 * 264 });
scene.add(item);
check({ matrixUpdates: 1 });
scene.remove(item);
check({ matrixUpdates: 0, matrixCalls: 1 });
scene.add(item);
check({ matrixUpdates: 1 });
item.matrixAutoUpdate = false;
check({ matrixFallbacks: 3 });
item.matrixAutoUpdate = true;
let called = 0;
item.updateMatrixWorld = function (force) {
  called++;
  T.Object3D.prototype.updateMatrixWorld.call(this, force);
};
check({ matrixPath: 'js' });
assert.equal(called, 2);
skin.add(item);
check({ matrixPath: 'js' });
delete item.updateMatrixWorld;
check({ matrixPath: 'rust' });
scene.matrixWorldAutoUpdate = false;
const manual = sync.update(backend, scene);
assert.equal(manual.matrixPath, 'manual');
assert.equal(manual.matrixNativeScan, false);
assert.equal(manual.matrixWrites, 0);
scene.matrixWorldAutoUpdate = true;
assert.equal(sync.update({}, scene).matrixPath, 'js');

// Target passes often alternate an overlay with the main world every frame.
const { TargetPasses } = await import('../../packages/three/targets.js');
const passes = new TargetPasses({
  ...backend,
  adapter: () => 'test',
  target_draw: () => true,
  target_buffer() {},
});
const hud = new T.Scene();
hud.position.y = -2;
const info = { render: { frame: 0 } };
for (const root of [ui, hud, ui, hud]) {
  passes.draw(null, root, camera, { width: 1, height: 1 }, new T.Color(), info);
  const initial = info.render.frame <= 2;
  assert.equal(info.tide.matrixPath, 'rust');
  assert.equal(info.tide.matrixCalls, initial ? 1 : 0);
  assert.equal(info.tide.transferCalls, initial ? 2 : 1);
  assert.equal(info.tide.transferBytes, initial ? 376 : 16);
}
passes.dispose();
console.log('Scene transforms, sparse updates, independent passes and fallback passed.');
