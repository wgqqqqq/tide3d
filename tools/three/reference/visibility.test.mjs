import { test } from 'node:test';
import { registerHooks } from 'node:module';
import assert from 'node:assert/strict';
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
const { SceneSync } = await import('../../../packages/three/scene.js');

// Decode the native input in three.js itself and compare resulting submissions
// with the unmodified Frustum.intersectsObject path. Rust tests cover the kernel.
function reference(planes, records) {
  const volumes = [];
  for (let start = 0; start < planes.length; start += 24) {
    const f = new T.Frustum();
    for (let j = 0; j < 6; j++)
      f.planes[j].setComponents(...planes.subarray(start + j * 4, start + j * 4 + 4));
    volumes.push(f);
  }
  const mask = new Uint8Array(records.length / 21);
  for (let j = 0; j < mask.length; j++) {
    const k = j * 21;
    const sphere = new T.Sphere(new T.Vector3().fromArray(records, k), records[k + 3]);
    sphere.applyMatrix4(new T.Matrix4().fromArray(records, k + 5));
    mask[j] =
      volumes[0].intersectsSphere(sphere) ||
      (records[k + 4] && volumes[1]?.intersectsSphere(sphere))
        ? 1
        : 0;
  }
  return mask;
}

function renderer(scene, camera, cullSpheres) {
  const sync = new SceneSync();
  const submissions = new Map();
  const backend = {
    cullSpheres,
    upload() {},
    sync(id, slot, world, matrices, colors) {
      submissions.set(id, [slot, ...world, ...matrices, ...colors]);
      return 0;
    },
    remove(id) {
      submissions.delete(id);
    },
    render: () => true,
    path: () => 'Direct',
    draws: () => 1,
    instances: () => 1,
    dispatches: () => 0,
    adapter: () => 'Mock',
  };
  const info = { render: { frame: 0 } };
  return (enabled) => {
    sync.draw(backend, scene, camera, 640, 400, 0, info, { enabled });
    return { stats: info.tide, submissions, triangles: info.render.triangles };
  };
}

test('native mask keeps off-camera casters and original batch ordering across edits', () => {
  const scene = new T.Scene();
  const camera = new T.PerspectiveCamera(35, 1.6, 0.01, 100);
  camera.position.z = 4;
  const geometry = new T.BoxGeometry(0.5, 0.5, 0.5);
  const material = new T.MeshBasicMaterial();
  for (let i = 0; i < 24; i++) {
    const mesh = new T.Mesh(geometry, material);
    mesh.rotation.z = i * 0.07;
    mesh.scale.y = Math.max(1, i % 4);
    mesh.position.x = i % 2 ? 4 : 0;
    mesh.castShadow = i % 4 === 1;
    scene.add(mesh);
  }
  const sun = new T.DirectionalLight();
  sun.position.set(0, 0, 4);
  sun.castShadow = true;
  scene.add(sun);
  const always = new T.Mesh(geometry, material);
  always.frustumCulled = false;
  always.position.x = 40;
  scene.add(always);
  const hidden = new T.Mesh(geometry, material);
  hidden.visible = false;
  scene.add(hidden);
  const forced = new T.Mesh(geometry, material);
  forced.position.x = 50;
  forced.boundingSphere = new T.Sphere(new T.Vector3(-50, 0, 0), 1);
  scene.add(forced);
  const custom = new T.Mesh(geometry, material);
  custom.boundingSphere = null;
  custom.computeBoundingSphere = () => {
    custom.boundingSphere = new T.Sphere(new T.Vector3(), 1);
  };
  scene.add(custom);
  const instanced = new T.InstancedMesh(geometry, material, 1);
  scene.add(instanced);
  const native = renderer(scene, camera, reference),
    js = renderer(scene, camera);
  function check(shadows, tests) {
    const a = native(shadows),
      b = js(shadows);
    assert.deepEqual(a.submissions, b.submissions);
    assert.equal(a.triangles, b.triangles);
    assert.equal(a.stats.culled, b.stats.culled);
    assert.equal(a.stats.nativeCulled, b.stats.culled);
    assert.equal(a.stats.nativeCullTests, tests);
    assert.equal(a.stats.nativeCullBytes, (shadows ? 384 : 192) + tests * 169);
    assert.equal(b.stats.nativeCullBytes, 0);
    return a.stats.culled;
  }
  assert.equal(check(true, 25), 6);
  assert.equal(check(false, 26), 12);
  camera.position.x = 4;
  scene.children[0].position.x = 4;
  scene.children[1].visible = false;
  forced.boundingSphere.center.x = -46;
  check(false, 25);
  scene.remove(...scene.children.slice(0, 20));
  const a = native(false),
    b = js(false);
  assert.equal(a.stats.nativeCullTests, 0);
  assert.equal(a.stats.culled, b.stats.culled);
  assert.deepEqual(a.submissions, b.submissions);
});

test('few eligible meshes skip the native call even in a large scene', () => {
  const scene = new T.Scene(),
    camera = new T.PerspectiveCamera();
  camera.position.z = 5;
  const geometry = new T.BoxGeometry(),
    material = new T.MeshBasicMaterial();
  for (let i = 0; i < 30; i++) {
    const mesh = new T.Mesh(geometry, material);
    mesh.frustumCulled = i < 5;
    scene.add(mesh);
  }
  const stats = renderer(scene, camera, () => assert.fail('unexpected native call'))(false).stats;
  assert.equal(stats.nativeCullTests, 0);
});

test('retained views only submit edited candidates and recover after an interrupted delta', async () => {
  const { Visibility } = await import('../../../packages/three/visibility.js');
  const visibility = new Visibility();
  const objects = Array.from({ length: 17 }, () => new T.Mesh(new T.BoxGeometry()));
  let corrupt = false;
  const makeTree = () => ({
    cull(planes, count, rows) {
      assert.equal(planes.length, 24);
      assert.equal(count, objects.length);
      this.delta = [...rows];
      const mask = new Uint8Array(corrupt ? 0 : count).fill(1);
      if (!corrupt) {
        mask[0] = 0; // unresolved slots must go back to the JS frustum
        mask[1] = 2;
      }
      return { mask, transformed: count - 1, unresolved: 1 };
    },
  });
  const first = makeTree(),
    second = makeTree();
  function draw(tree, edits, target = 0) {
    const c = { transferBytes: 0, transferCalls: 0 };
    const mask = visibility.test({}, objects, new T.Frustum(), null, c, tree, target);
    assert.deepEqual([...mask.slice(0, 3)], [0, 2, 1]);
    assert.equal(c.nativeCullTests, objects.length - 1);
    assert.equal(c.renderWorldFallbacks, 1);
    assert.equal(c.renderWorldEdits, edits);
    assert.equal(tree.delta.length, edits * 7);
    assert.equal(c.transferBytes, edits * 56 + 192 + objects.length);
    assert.equal(c.transferCalls, 1);
  }
  draw(first, 17);
  draw(second, 17);
  draw(first, 17, 1);
  draw(first, 0, 1);
  draw(first, 17, 5);
  draw(first, 17, 1);
  draw(first, 0);
  objects[3].position.x = 9;
  objects[3].updateMatrixWorld();
  draw(first, 0);
  objects[4].castShadow = true;
  objects[4].geometry.boundingSphere.center.y = 6;
  draw(first, 1);
  assert.deepEqual(first.delta.slice(0, 5), [4, objects[4].id, 0, 6, 0]);
  assert.equal(first.delta.at(-1), 1);
  draw(second, 1);
  const tail = objects.pop();
  draw(first, 0);
  objects.push(tail);
  draw(first, 1);
  objects.reverse();
  draw(first, 16);
  corrupt = true;
  assert.throws(() => draw(first, 0), /invalid render world mask/);
  corrupt = false;
  draw(first, 17);
});
