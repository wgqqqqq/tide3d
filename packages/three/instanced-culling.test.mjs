import { registerHooks } from 'node:module';
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';
import assert from 'node:assert/strict';
import test from 'node:test';

const core = pathToFileURL(
  resolve(process.env.THREE_DIR || '../three.js', 'build/three.core.js'),
).href;
registerHooks({
  resolve(name, ctx, next) {
    return name === './three.core.js' ? { shortCircuit: true, url: core } : next(name, ctx);
  },
});
const T = await import(core);
const { Visibility, canCullObject } = await import('./visibility.js');
const { instanceSource } = await import('./instances.js');
const { sceneGuard } = await import('./scene-guard.js');

function makeCamera() {
  const camera = new T.PerspectiveCamera(60, 1.5, 0.5, 100);
  camera.position.set(0, 0, 10);
  camera.lookAt(0, 0, 0);
  camera.updateMatrixWorld(true);
  camera.updateProjectionMatrix();
  const frustum = new T.Frustum();
  const proj = new T.Matrix4().multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
  frustum.setFromProjectionMatrix(proj);
  return { camera, frustum };
}

function makeInstanced(x, y, z, { computeBounds = true, count = 2, castShadow = false } = {}) {
  const geo = new T.BoxGeometry(1, 1, 1);
  const mat = new T.MeshStandardMaterial({ color: 0x88aacc });
  const mesh = new T.InstancedMesh(geo, mat, count);
  const m = new T.Matrix4();
  for (let i = 0; i < count; i++) {
    m.makeTranslation(x + i * 0.2, y, z);
    mesh.setMatrixAt(i, m);
  }
  mesh.instanceMatrix.needsUpdate = true;
  mesh.castShadow = castShadow;
  if (computeBounds) mesh.computeBoundingSphere();
  mesh.updateMatrixWorld(true);
  return mesh;
}

test('canCullObject admits bounded unbound InstancedMesh and skips null-bounds or bound streams', () => {
  const bounded = makeInstanced(0, 0, 0, { computeBounds: true });
  const unbounded = makeInstanced(0, 0, 0, { computeBounds: false });
  const empty = makeInstanced(0, 0, 0, { computeBounds: true });
  empty.count = 0;
  const disabled = makeInstanced(0, 0, 0, { computeBounds: true });
  disabled.frustumCulled = false;
  const boundStream = makeInstanced(0, 0, 0, { computeBounds: true });
  boundStream[instanceSource] = { count: 2 };

  assert.equal(canCullObject(bounded), true);
  assert.equal(canCullObject(unbounded), false);
  assert.equal(unbounded.boundingSphere, null, 'must not mutate boundingSphere');
  assert.equal(canCullObject(empty), false);
  assert.equal(canCullObject(disabled), false);
  assert.equal(canCullObject(boundStream), false);
});

test('Visibility natively culls off-screen bounded InstancedMesh while keeping null-bounds & shadow casters', () => {
  const { frustum } = makeCamera();
  const shadowFrustum = new T.Frustum();
  const shadowCam = new T.OrthographicCamera(-20, 20, 20, -20, 1, 60);
  shadowCam.position.set(0, 0, 30);
  shadowCam.lookAt(0, 0, 20);
  shadowCam.updateMatrixWorld(true);
  shadowCam.updateProjectionMatrix();
  shadowFrustum.setFromProjectionMatrix(
    new T.Matrix4().multiplyMatrices(shadowCam.projectionMatrix, shadowCam.matrixWorldInverse),
  );

  // Build >= 16 InstancedMeshes to trigger native batched culling:
  // 0..7: visible in front of camera (z = 0)
  // 8..15: behind camera (z = 25), non-shadow casters -> MUST be culled (state === 2)
  // 16: behind camera (z = 25) WITH castShadow = true inside shadowFrustum -> MUST be kept (state === 1)
  // 17: behind camera (z = 25) with boundingSphere === null -> MUST NOT be culled (state === 0)
  const objects = [];
  for (let i = 0; i < 8; i++) objects.push(makeInstanced(i - 4, 0, 0, { computeBounds: true }));
  for (let i = 0; i < 8; i++) objects.push(makeInstanced(i - 4, 0, 25, { computeBounds: true }));
  objects.push(makeInstanced(0, 0, 25, { computeBounds: true, castShadow: true }));
  objects.push(makeInstanced(0, 0, 25, { computeBounds: false }));

  // Minimal cullSpheres stub implementing exact plane-sphere test like src/visibility.rs
  const backend = {
    cullSpheres(planes, rows) {
      const hasShadow = planes.length === 48;
      const n = rows.length / 21;
      const out = new Uint8Array(n);
      const testPlanes = (offset, cx, cy, cz, r) => {
        for (let p = 0; p < 6; p++) {
          const a = planes[offset + p * 4];
          const b = planes[offset + p * 4 + 1];
          const c = planes[offset + p * 4 + 2];
          const d = planes[offset + p * 4 + 3];
          if (a * cx + b * cy + c * cz + d < -r) return false;
        }
        return true;
      };
      for (let i = 0; i < n; i++) {
        const j = i * 21;
        const cx = rows[j] + rows[j + 17];
        const cy = rows[j + 1] + rows[j + 18];
        const cz = rows[j + 2] + rows[j + 19];
        const r = rows[j + 3];
        const casts = rows[j + 4] !== 0;
        const vis = testPlanes(0, cx, cy, cz, r) || (casts && hasShadow && testPlanes(24, cx, cy, cz, r));
        out[i] = vis ? 1 : 0;
      }
      return out;
    },
  };

  const counters = {
    nativeCullTests: 0,
    nativeCullBytes: 0,
    transferBytes: 0,
    transferCalls: 0,
  };
  const vis = new Visibility();
  const mask = vis.test(backend, objects, frustum, shadowFrustum, counters, null);
  assert.ok(mask, 'expected batched native cull mask');
  assert.equal(counters.nativeCullTests, 17, '17 bounded instanced meshes tested, 1 null-bounds skipped');
  for (let i = 0; i < 8; i++) assert.equal(mask[i], 1, `visible instanced ${i} kept`);
  for (let i = 8; i < 16; i++) assert.equal(mask[i], 2, `off-camera instanced ${i} culled`);
  assert.equal(mask[16], 1, 'off-camera shadow caster preserved');
  assert.equal(mask[17], 0, 'null-bounds instanced mesh left unculled');
  assert.equal(objects[17].boundingSphere, null, 'null-bounds never mutated');
});

test('sceneGuard invalidates when a bounded InstancedMesh mutates its boundingSphere', () => {
  const scene = new T.Scene();
  const mesh = makeInstanced(0, 0, 0, { computeBounds: true });
  scene.add(mesh);

  const guard = sceneGuard(scene, null, []);
  assert.ok(guard, 'expected guarded scene');
  assert.equal(guard.valid(), true);

  mesh.boundingSphere.center.x += 12;
  assert.equal(guard.valid(), false, 'in-place center mutation must invalidate guard');
  guard.release();

  const guard2 = sceneGuard(scene, null, []);
  assert.equal(guard2.valid(), true);
  mesh.boundingSphere = null;
  assert.equal(guard2.valid(), false, 'clearing boundingSphere must invalidate guard');
  guard2.release();
});
