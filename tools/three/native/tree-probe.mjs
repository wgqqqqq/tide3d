// CPU-only QuickJS regression. Use cargo test -p tide3d-js --lib --release
// tree::tree_sdk -- --ignored --nocapture for comparative timing.
import { build } from 'esbuild';
import { resolve } from 'node:path';

function probe(T, TransformSync) {
  const packet = {
    createTransformTree() {
      const { update } = __native.createTransformTree();
      return { update };
    },
  };
  const oldSync = new TransformSync(),
    sync = new TransformSync();
  const scene = new T.Scene(),
    items = [];
  for (let i = 0; i < 6509; i++) {
    const item = new T.Object3D();
    item.rotation.set(i / 7, 0.3, 0.9);
    item.position.set(i, -i, i % 8);
    item.scale.set(1, 2, -1);
    items.push(item);
    (i % 16 ? items[i - (i % 16)] : scene).add(item);
  }
  for (let i = 0; i < 364; i++) {
    const item = new T.Object3D();
    item.matrixAutoUpdate = false;
    scene.add(item);
  }
  scene.updateMatrixWorld();
  const expected = items.map((x) => x.matrixWorld.clone());
  const elements = items[1].matrixWorld.elements;
  elements.fill(999);
  sync.update(__native, scene);
  let same =
    elements === items[1].matrixWorld.elements &&
    expected.every((m, i) => m.equals(items[i].matrixWorld));
  oldSync.update(packet, scene);
  function run(native) {
    const start = __native.clock();
    let stats;
    for (let f = 0; f < 12; f++) {
      for (let i = 0; i < 148; i++) items[i * 16 + 1].position.x = f;
      stats = native ? sync.update(__native, scene) : oldSync.update(packet, scene);
    }
    const meanMs = (__native.clock() - start) / 12;
    for (let i = 0; i < items.length; i++) expected[i].copy(items[i].matrixWorld);
    scene.updateMatrixWorld();
    same &&= expected.every((m, i) => m.equals(items[i].matrixWorld));
    return { meanMs, stats };
  }
  const cases = [run(false), run(true), run(true), run(false)];
  const overlay = new T.Scene(),
    camera = new T.PerspectiveCamera(),
    label = new T.Object3D();
  overlay.add(camera);
  camera.add(label);
  let calls = 0;
  label.updateMatrixWorld = function (force) {
    calls++;
    T.Object3D.prototype.updateMatrixWorld.call(this, force);
  };
  const custom = sync.update(__native, overlay);
  delete label.updateMatrixWorld;
  overlay.position.z = 3;
  const resumed = sync.update(__native, overlay);
  same &&=
    calls === 1 &&
    custom.matrixPath === 'js' &&
    resumed.matrixNativeScan &&
    resumed.matrixFallbacks === 1 &&
    camera.matrixWorldInverse.elements[14] === -3;
  // Reparent a retained object and verify the new parent propagates before returning.
  overlay.add(items[1]);
  const moved = sync.update(__native, overlay);
  same &&=
    moved.matrixUpdates === 1 &&
    elements === items[1].matrixWorld.elements &&
    elements[14] === items[1].position.z + 3;
  const actor = new T.SkinnedMesh(),
    bone = new T.Bone(),
    held = new T.Mesh();
  const skeletonScene = new T.Scene();
  skeletonScene.add(actor);
  actor.add(bone);
  bone.add(held);
  actor.rotation.set(0.4, 1, 0.7);
  actor.scale.set(0.5, -2, 1.5);
  bone.position.set(3, 4, -5);
  actor.bindMatrix.makeTranslation(0, 5, 6);
  const inverse = actor.bindMatrixInverse.elements;
  for (const mode of [T.AttachedBindMode, T.DetachedBindMode]) {
    actor.bindMode = mode;
    held.position.x += 2;
    bone.matrixWorld.elements.fill(0);
    const pass = sync.update(__native, skeletonScene);
    const snapshot = [actor.bindMatrixInverse, held.matrixWorld, bone.matrixWorld].map((m) =>
      m.clone(),
    );
    skeletonScene.updateMatrixWorld();
    same &&=
      pass.matrixNativeScan &&
      pass.matrixSkins === 1 &&
      pass.matrixNodes === 4 &&
      pass.matrixFallbacks === 0 &&
      inverse === actor.bindMatrixInverse.elements &&
      snapshot[0].equals(actor.bindMatrixInverse) &&
      snapshot[1].equals(held.matrixWorld) &&
      snapshot[2].equals(bone.matrixWorld);
  }
  bone.updateMatrixWorld = function (force) {
    T.Object3D.prototype.updateMatrixWorld.call(this, force);
  };
  same &&= sync.update(__native, skeletonScene).matrixPath === 'js';
  globalThis.__tideReplayProbe = { same, cases };
}

const core = process.env.THREE_DIR
  ? resolve(process.env.THREE_DIR, 'build/three.core.js')
  : resolve('target/tide3d-three/three.core.js');
const result = await build({
  stdin: {
    resolveDir: resolve('packages/three'),
    contents: `
  import * as T from './three.core.js';
  import { TransformSync } from './tree.js';
  (${probe})(T,TransformSync);`,
  },
  plugins: [
    {
      name: 'three-core',
      setup(api) {
        api.onResolve({ filter: /^\.\/three\.core\.js$/ }, () => ({ path: core }));
      },
    },
  ],
  bundle: true,
  write: false,
  format: 'iife',
});
process.stdout.write(result.outputFiles[0].contents);
