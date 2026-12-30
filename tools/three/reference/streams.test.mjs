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

function fixture(mesh) {
  const scene = new T.Scene(),
    camera = new T.PerspectiveCamera();
  camera.position.z = 5;
  scene.add(mesh);
  const sync = new SceneSync();
  const info = { render: { frame: 0 } };
  const backend = {
    pose(id, rest, palette) {
      this.rest = rest.slice();
      this.matrices = palette.slice();
    },
    update_indices(id, indices) {
      this.indices = indices.slice();
    },
    upload(id, data, indices) {
      this.data = data.slice();
      this.indices = indices.slice();
    },
    sync: () => 0,
    render: () => true,
    path: () => 'Direct',
    draws: () => 1,
    instances: () => 1,
    dispatches: () => 0,
    adapter: () => 'Mock',
  };
  function draw() {
    sync.draw(backend, scene, camera, 640, 400, 0, info);
    return info.tide;
  }
  return { draw, backend, camera, info };
}

test('one draw snapshot per accepted view, independent of timing collection', () => {
  const { draw, backend, info } = fixture(new T.Mesh(new T.BoxGeometry(), new T.MeshBasicMaterial()));
  const native = globalThis.__native;
  let reads = 0, clocks = 0;
  globalThis.__native = { clock: () => ++clocks };
  backend.draws = backend.instances = backend.path = backend.dispatches = assert.fail;
  backend.draw_stats = () => [++reads, 'Direct', reads + 20, reads + 30];
  try {
    const first = draw();
    assert.equal(clocks, 0);
    assert.equal(info.render.calls, 1);
    assert.deepEqual([first.path, first.instances, first.visibilityDispatches], ['Direct', 21, 31]);
    info.measureTimings = true;
    const next = draw();
    assert.ok(clocks > 0);
    assert.equal(info.render.calls, 2);
    for (const key of ['matrixMs', 'batchMs', 'syncMs', 'submitMs']) {
      assert.equal(first[key], null);
      assert.ok(next[key] > 0);
    }
    assert.equal(next.instances, 22);
    backend.render = () => false;
    draw();
    assert.equal(reads, 2);
    assert.equal(info.tide, next);
  } finally {
    if (native === undefined) delete globalThis.__native;
    else globalThis.__native = native;
  }
});

test('only the palette crosses the boundary for a moving bone, including a retry', () => {
  const geo = new T.PlaneGeometry();
  const joints = new T.Uint16BufferAttribute(new Uint16Array(16), 4);
  const weights = new T.Float32BufferAttribute(new Float32Array(16), 4);
  for (let i = 0; i < 4; i++) {
    joints.setY(i, 1);
    weights.setXY(i, 0.25, 0.75);
  }
  geo.setAttribute('skinIndex', joints);
  geo.setAttribute('skinWeight', weights);
  const mesh = new T.SkinnedMesh(geo, new T.MeshStandardMaterial());
  const a = new T.Bone(),
    b = new T.Bone();
  mesh.add(a);
  a.add(b);
  mesh.position.x = 0.275;
  mesh.bind(new T.Skeleton([a, b]));
  const { draw, backend, camera } = fixture(mesh);
  const initial = draw();
  assert.equal(initial.gpuSkins, 1);
  assert.equal(backend.rest.length, 16 * 4);
  assert.equal(backend.rest[9], 1);
  assert.equal(backend.rest[13], 0.75);
  camera.position.z += 1;
  assert.equal(draw().poseUpdates, 0);
  b.rotation.z = 0.8;
  b.position.y = 0.1;
  const changed = draw();
  assert.equal(changed.geometryBytes, 0);
  assert.equal(changed.poseBytes, 2 * 64);
  assert.equal(backend.rest.length, 0);
  const p = new T.Vector3().fromBufferAttribute(geo.attributes.position, 0);
  const actual = new T.Vector3();
  for (const [i, w] of [
    [0, 0.25],
    [1, 0.75],
  ]) {
    const m = new T.Matrix4().fromArray(backend.matrices, i * 16);
    actual.addScaledVector(p.clone().applyMatrix4(m), w);
  }
  assert(actual.distanceTo(mesh.getVertexPosition(0, new T.Vector3())) < 1e-5);
  const pose = backend.pose;
  backend.pose = () => {
    throw Error('submission unavailable');
  };
  b.rotation.x += 0.7;
  assert.throws(draw, /unavailable/);
  backend.pose = pose;
  assert.equal(draw().geometryUploads, 1);
  assert.equal(draw().poseUpdates, 0);
  weights.setX(0, 0.1);
  weights.needsUpdate = true;
  assert.equal(draw().gpuSkins, 0, 'non-unit weights use the CPU reference');
  weights.setX(0, 0.25);
  weights.needsUpdate = true;
  assert.equal(draw().poseUpdates, 1);
});

test('changes to dynamic ranges reuse vertex buffers and invalidate on a position edit', () => {
  const geo = new T.PlaneGeometry();
  geo.index.setUsage(T.DynamicDrawUsage);
  geo.setDrawRange(0, 3);
  const { draw, backend } = fixture(new T.Mesh(geo, new T.MeshBasicMaterial()));
  assert.equal(draw().geometryUploads, 1);
  assert.equal(backend.data.length, 4 * 8);
  geo.setDrawRange(3, 3);
  const next = draw();
  assert.equal(next.indexBytes, 12);
  assert.equal(next.geometryUploads, 0);
  assert.deepEqual([...backend.indices], [...geo.index.array.slice(3)]);
  geo.index.setX(3, 0);
  geo.index.needsUpdate = true;
  assert.equal(draw().indexUpdates, 1);
  assert.equal(backend.indices[0], 0);
  assert.equal(draw().geometryBytes, 0);
  geo.attributes.position.needsUpdate = true;
  assert.equal(draw().geometryUploads, 1);
  geo.index.setUsage(T.StaticDrawUsage);
  assert.equal(draw().geometryUploads, 1);
  assert.equal(backend.data.length, 3 * 8);
});
