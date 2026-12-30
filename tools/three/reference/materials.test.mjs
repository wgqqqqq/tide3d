import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { resolve } from 'node:path';
import { test } from 'node:test';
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

function fixture() {
  const scene = new T.Scene();
  const camera = new T.PerspectiveCamera();
  camera.position.z = 5;
  const info = { render: { frame: 0 } };
  const sync = new SceneSync();
  const backend = {
    upload() {},
    sync: () => 0,
    remove() {},
    draws: () => 1,
    instances: () => 1,
    dispatches: () => 0,
    path: () => 'Direct',
    adapter: () => 'Test',
    render(w, h, view, palette) {
      this.full = true;
      this.data = Float32Array.from(palette);
      return true;
    },
    render_materials(view, count, edits) {
      this.full = false;
      const data = new Float32Array(count * 8);
      data.set(this.data.subarray(0, count * 8));
      for (let i = 0; i < edits.length; i += 9)
        data.set(edits.subarray(i + 1, i + 9), 8 * edits[i]);
      this.data = data;
      return true;
    },
  };
  const draw = (exposure = null, target = 0) => {
    sync.draw(
      backend,
      scene,
      camera,
      200,
      200,
      0,
      info,
      { enabled: true },
      false,
      exposure,
      target,
    );
    return info.tide;
  };
  const m = new T.MeshStandardMaterial();
  const mesh = new T.Mesh(new T.BoxGeometry(), m);
  scene.add(mesh);
  return { scene, mesh, m, backend, draw };
}

test('per-mesh flags, texture wrapping and unversioned changes invalidate matching rows', () => {
  const { scene, mesh, m, backend, draw } = fixture();
  const copy = mesh.clone();
  copy.receiveShadow = true;
  scene.add(copy, mesh.clone());
  assert.equal(draw().materialSlots, 2);
  assert.equal(backend.data[11], 3 | 8);
  assert.equal(draw().materialReused, 2);
  assert.equal(draw().materialBytes, 0);
  const initial = m.version;
  m.roughness = 0.25;
  m.emissive.g = 1;
  m.opacity = 0.5;
  assert.equal(m.version, initial);
  assert.equal(draw().materialEdits, 2);
  assert.equal(backend.data[3], (127 << 8) | 3);
  assert.equal(backend.data[5], 0.25);
  assert.equal(backend.data[14], 0x00ff00);
  m.map = new T.DataTexture(new Uint8Array([255, 0, 0, 255]), 1, 1);
  assert.equal(draw().materialBytes, 72);
  // The packed texture flags also retain the default FrontSide bit.
  const front = 1 << 11;
  assert.equal(backend.data[4], front | 32 | 64);
  m.map.wrapT = T.RepeatWrapping;
  m.toneMapped = false;
  draw(2);
  assert.equal(backend.data[4], front | 32 | 256);
  draw();
  assert.equal(backend.data[4], front | 32);
  copy.receiveShadow = false;
  assert.equal(draw().materialSlots, 1);
  assert.equal(backend.data.length, 8);
  m.normalMap = m.map;
  assert.throws(draw, /unsupported material/);
});

test('a rejected or thrown submission forces a full retry, including empty scene changes', () => {
  const { scene, m, mesh, draw, backend } = fixture();
  draw();
  const submit = backend.render_materials;
  for (const throws of [false, true]) {
    backend.render_materials = () => {
      if (throws) throw Error('rejected');
      return false;
    };
    m.emissiveIntensity++;
    if (throws) assert.throws(draw, /rejected/);
    else draw();
    backend.render_materials = submit;
    assert.equal(draw().materialBytes, 32);
    assert.ok(backend.full);
    assert.equal(backend.data[7], m.emissiveIntensity);
    assert.equal(draw().materialEdits, 0);
  }
  scene.clear();
  assert.equal(draw().materialSlots, 0);
  assert.equal(backend.data.length, 0);
  scene.add(mesh);
  assert.equal(draw().materialBytes, 36);
});

test('a secondary camera can hide main geometry without evicting its buffers', () => {
  const { mesh, backend, draw } = fixture();
  const count = [],
    removed = [];
  backend.sync = (id, slot, parent, matrices) => {
    count.push(matrices.length / 16);
    return 0;
  };
  backend.remove = (id) => removed.push(id);
  backend.target_scene = (id, view, palette) => {
    assert.equal(id, 42);
    return true;
  };
  assert.equal(draw().geometryUploads, 1);
  mesh.visible = false;
  assert.equal(draw(null, 42).cameraTarget, 42);
  assert.deepEqual(count, [1, 0]);
  mesh.visible = true;
  assert.equal(draw().geometryUploads, 0);
  assert.equal(backend.full, true);
  assert.deepEqual(count, [1, 0, 1]);
  assert.equal(removed.length, 0);
  mesh.visible = false;
  draw();
  assert.equal(removed.length, 1);
  mesh.visible = true;
  draw(null, 42);
  mesh.visible = false;
  for (let i = 0; i < 5; i++) draw();
  assert.equal(removed.length, 2);
  assert.deepEqual(count, [1, 0, 1, 1, 0]);
});
