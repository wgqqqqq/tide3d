import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { resolve } from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';

const core = pathToFileURL(
  resolve(process.env.THREE_DIR || '../three.js', 'build/three.core.js'),
).href;
const effects = new URL('../../../packages/engine/effects.js', import.meta.url).href;
registerHooks({
  resolve(name, context, next) {
    if (name === '@tide3d/three') return { shortCircuit: true, url: core };
    if (name === '@tide3d/engine') return { shortCircuit: true, url: effects };
    return next(name, context);
  },
});
const T = await import(core);
const { Freighters } = await import('../../../examples/nightport/freighters.ts');
const { HarborPass } = await import('../../../examples/nightport/tide.ts');

function frustum(camera) {
  camera.updateMatrixWorld();
  return new T.Frustum().setFromProjectionMatrix(
    new T.Matrix4().multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse),
  );
}

// Capture the real reflection camera, without starting any GPU work.
function mirrored(scene, camera) {
  const pass = new HarborPass(scene, { value: 0 }, new T.Group());
  let view;
  const renderer = {
    getRenderTarget() {},
    setRenderTarget() {},
    render(_, reflected) {
      view = reflected;
      throw Error('reflection captured');
    },
  };
  assert.throws(() => pass.render(renderer, scene, camera), /reflection captured/);
  pass.dispose();
  return frustum(view);
}

test('freighters pack the union of main and reflected views, including diagonal overview', () => {
  const scene = new T.Scene();
  const n = 900;
  const fleet = new Freighters(scene, n);
  const [hull, lights] = scene.children;
  const camera = new T.PerspectiveCamera(54, 1.6, .12, 500);
  camera.position.set(24, 36, 26);
  camera.lookAt(0, 0, -43);
  const main = frustum(camera), reflection = mirrored(scene, camera);
  const poses = new Float32Array(16 * n);
  const visible = [];
  let mainCount = 0, reflectedCount = 0;
  for (let i = 0; i < n; i++) {
    const x = 37 * i % 137 - 68, z = 89 * i % 101 - 74;
    new T.Matrix4().makeRotationY(i).setPosition(x, 0, z).toArray(poses, i * 16);
    const sphere = new T.Sphere(new T.Vector3(x, .575, z), 1.5);
    const above = main.intersectsSphere(sphere);
    const below = reflection.intersectsSphere(sphere);
    if (above) mainCount++;
    if (below) reflectedCount++;
    if (above || below) visible.push(i);
  }
  assert(visible.length > Math.max(mainCount, reflectedCount) && visible.length < n);
  assert.equal(fleet.update(poses, camera), mainCount);
  assert.equal(fleet.reflected, reflectedCount);
  assert.equal(fleet.submitted, visible.length);
  assert.equal(hull.count, visible.length);
  assert.equal(lights.count, hull.count);
  assert.equal(lights.instanceMatrix, hull.instanceMatrix);
  const packed = hull.instanceMatrix.array;
  for (const [slot, id] of visible.entries()) {
    assert.deepEqual(packed.subarray(16 * slot, 16 * (slot + 1)), poses.subarray(16 * id, 16 * (id + 1)));
  }
  assert.equal(fleet.update(new Float32Array(0), camera), 0);
  assert.equal(hull.visible, false);
  assert.equal(lights.visible, false);
  assert.equal(fleet.update(poses, camera), mainCount);
  assert.equal(hull.visible, true);
  assert.equal(lights.visible, true);
  assert.equal(hull.instanceMatrix.array, packed);
  assert.throws(() => fleet.update(poses.subarray(1), camera), RangeError);
  assert.throws(() => fleet.update(new Float32Array(16 * (n + 1)), camera), RangeError);
  fleet.dispose();
  assert(!scene.children.includes(hull) && !scene.children.includes(lights));
});

test('all vertices of both ship batches fit their visibility sphere', () => {
  const scene = new T.Scene();
  const fleet = new Freighters(scene, 1);
  assert.equal(scene.children.length, 2);
  const point = new T.Vector3(), center = new T.Vector3(0, .575, 0);
  for (const mesh of scene.children) {
    const position = mesh.geometry.getAttribute('position');
    for (let i = 0; i < position.count; i++) {
      point.fromBufferAttribute(position, i);
      assert(point.distanceTo(center) <= 1.5);
    }
  }
  fleet.dispose();
  assert.equal(scene.children.length, 0);
});
