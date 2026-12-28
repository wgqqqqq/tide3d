// Verify the command protocol without a GPU. post.mjs exercises the real
// compiler, shader execution, attachment resize and pixel readback.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { registerHooks } from 'node:module';
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';

const core = pathToFileURL(
  resolve(process.env.THREE_DIR || '../three.js', 'build/three.core.js'),
).href;
registerHooks({
  resolve(name, context, next) {
    if (name === './three.core.js') return { url: core, shortCircuit: true };
    return next(name, context);
  },
});
const T = await import(core);
const { TargetPasses, validateTarget } = await import('../../../packages/three/targets.js');
test('target pass retains resource and program handles, resizes and rejects feedback', () => {
  const draws = [],
    images = [],
    released = [];
  let programs = 0,
    buffers = 0;
  const backend = {
    adapter: () => 'Test',
    target_draw(id, w, h, commands, values) {
      assert.ok(values.length > 0);
      draws.push({ id, commands });
      return true;
    },
    target_program() {
      programs++;
    },
    target_buffer() {
      buffers++;
    },
    target_image(id, w, h) {
      images.push([id, w, h]);
    },
    target_release(id) {
      released.push(id);
    },
  };
  const passes = new TargetPasses(backend);
  const scene = new T.Scene(),
    camera = new T.PerspectiveCamera(60, 1, 0.1, 100);
  camera.position.z = 3;
  const mesh = new T.Mesh(new T.BoxGeometry(), new T.MeshBasicMaterial());
  scene.add(mesh);
  const target = new T.WebGLRenderTarget(32, 32, { type: T.HalfFloatType });
  const info = { render: { frame: 0 } };
  const draw = (t) => passes.draw(t, scene, camera, { width: 64, height: 64 }, new T.Color(), info);
  draw(target);
  const before = buffers;
  draw(target);
  assert.equal(programs, 1);
  assert.equal(images.length, 1);
  assert.equal(buffers, before);
  assert.equal(info.tide.geometryBytes, 0);
  mesh.material.map = target.texture;
  draw(null);
  assert.equal(draws.at(-1).commands[9], images[0][0]);
  assert.equal(draws.at(-1).id, 0);
  target.setSize(12, 24);
  assert.ok(released.includes(images[0][0]));
  assert.throws(() => draw(null), /sampled before rendering/);
  mesh.material.map = null;
  draw(target);
  assert.deepEqual(images[1].slice(1), [12, 24]);
  mesh.material.map = target.texture;
  assert.throws(() => draw(target), /feedback loop/);
  mesh.material.map = null;
  target.dispose();
  mesh.geometry.dispose();
  passes.dispose();
});
test('unknown target features cannot silently change the render path', () => {
  assert.throws(
    () => validateTarget(new T.WebGLRenderTarget(16, 16, { samples: 4 })),
    /single-sample/,
  );
  assert.throws(
    () =>
      validateTarget(new T.WebGLRenderTarget(16, 16, { depthTexture: new T.DepthTexture(16, 16) })),
    /single-sample/,
  );
  assert.throws(
    () => validateTarget(new T.WebGLRenderTarget(16, 16, { count: 2 })),
    /single-sample/,
  );
});

test('multipass uses retained visibility and resets reused uniform padding and counters', () => {
  const scene = new T.Scene(),
    camera = new T.PerspectiveCamera(45, 1, 0.1, 100);
  camera.position.z = 5;
  const geo = new T.BoxGeometry(),
    mat = new T.MeshBasicMaterial();
  for (let i = 0; i < 20; i++) scene.add(new T.Mesh(geo, mat));
  let changed = true;
  const passes = new TargetPasses({
    adapter: () => 'mock',
    createTransformTree: () => ({
      scan(root) {
        root.updateMatrixWorld();
        return { branches: [], nodes: 21, updates: 0, writes: 0 };
      },
      cull(_planes, count, edits) {
        assert.equal(count, 20);
        assert.equal(edits.length, changed ? 140 : 0);
        const mask = new Uint8Array(count).fill(1);
        mask[0] = 2;
        return { mask, transformed: changed ? count : 0, unresolved: 0 };
      },
    }),
    target_program() {},
    target_buffer() {},
    target_image() {},
    target_draw(_id, _w, _h, _commands, values) {
      assert.ok(values.length > 1024);
      assert.ok(values.slice(4, 64).every((x) => x === 0));
      assert.equal(values[64], 1);
      values[4] = 7;
      return true;
    },
  });
  const info = { render: { frame: 0 } };
  for (const edit of [true, false]) {
    changed = edit;
    passes.draw(null, scene, camera, { width: 64, height: 64 }, new T.Color(), info);
    assert.equal(info.render.calls, 19);
    assert.equal(info.tide.nativeCulled, 1);
    assert.equal(info.tide.renderWorldTests, 20);
    assert.equal(info.tide.renderWorldEdits, edit ? 20 : 0);
    assert.equal(info.tide.nativeCullBytes, 192 + 20 + (edit ? 1120 : 0));
    for (const k of ['batchMs', 'syncMs', 'submitMs']) assert.ok(Number.isFinite(info.tide[k]));
  }
});
