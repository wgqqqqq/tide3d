// Run the native r188 constructor hooks without creating a host or a window.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { resolve } from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import { nativeTreeCore } from '../../tools/three/native/tree-core.mjs';

const file = resolve(process.env.THREE_DIR || '../three.js', 'build/three.core.js');
const core = pathToFileURL(file).href;
registerHooks({
  resolve(name, context, next) {
    return name === './three.core.js' ? { shortCircuit: true, url: core } : next(name, context);
  },
  load(url, context, next) {
    if (url !== core) return next(url, context);
    return { format: 'module', shortCircuit: true, source: nativeTreeCore(readFileSync(file, 'utf8')) };
  },
});
globalThis.__native = { createTransformTree: true };
const T = await import(core);
const { TargetPasses } = await import('./targets.js');

function fixture() {
  const packets = [], immediate = [];
  const backend = {
    adapter: () => 'mock',
    target_buffer() {},
    target_program() {},
    target_image() {},
    target_release() {},
    target_draw: () => true,
    target_draw_compact: (_id, count, changes, data) => {
      packets.push({ count, changes, data: data.slice() });
      return true;
    },
    target_draw_batch(_id, count, changes, data, rows) {
      assert.equal(rows.length, count);
      packets.push({ count, changes, data: data.slice(), rows });
      return !this.reject;
    },
    target_matrices(view, model, mv, n) {
      immediate.push(model[12]);
      const result = new T.Matrix4().fromArray(view).multiply(new T.Matrix4().fromArray(model));
      result.toArray(mv);
      new T.Matrix3().getNormalMatrix(result).toArray(n);
      return Float32Array.from([...model, ...mv, ...n]);
    },
  };
  const passes = new TargetPasses(backend);
  const camera = new T.OrthographicCamera(-1, 1, 1, -1, 0.1, 10);
  const scene = new T.Scene();
  const geometry = new T.PlaneGeometry();
  const add = (x, material = new T.MeshBasicMaterial({ transparent: true })) => {
    const mesh = new T.Mesh(geometry, material);
    mesh.position.x = x;
    mesh.frustumCulled = false;
    scene.add(mesh);
    return mesh;
  };
  const draw = () => {
    const info = { render: { frame: 0 } };
    passes.draw(null, scene, camera, { width: 32, height: 32 }, new T.Color(), info);
    return info.tide;
  };
  return { backend, packets, immediate, camera, add, draw };
}

test('one compact submission captures unseen draws, including repeated and rejected frames', () => {
  const { add, draw, camera, immediate, packets, backend } = fixture();
  const panels = Array.from({ length: 6 }, (_, i) => add(i));
  panels[0].scale.set(2, 0, 3);
  panels[1].scale.set(2, 4, 5);
  panels[1].position.x = 1.0000000001;
  camera.position.x = 0.5;
  const first = draw();
  assert.equal(first.passNativeMatrices, 6);
  assert.deepEqual(immediate, []);
  assert.equal(packets.length, 1);
  assert.deepEqual(packets[0].rows.map((row) => row[28]), [0, 1.0000000001, 2, 3, 4, 5]);
  assert.equal(packets[0].data.length, 40 + 6 * 8);
  assert.equal(first.passBytes, packets[0].changes.byteLength + packets[0].data.byteLength + 6 * 256);
  backend.reject = true;
  panels[1].position.x += 7;
  assert.equal(draw(), undefined);
  panels[1].matrixWorld.makeTranslation(20, 0, 0);
  assert.equal(packets[0].rows[1][28], 1.0000000001);
  assert.deepEqual(panels[0].normalMatrix.elements, Array(9).fill(0));
  assert.equal(panels[1].modelViewMatrix.elements[12], 7.5000000001);
  assert.equal(panels[1].normalMatrix.elements[4], 0.25);
  backend.reject = false;
  const retry = draw();
  assert.equal(retry.passEdits, 6);
  assert.equal(retry.passNativeMatrices, 6);
  assert.deepEqual(immediate, [0, 8.0000000001]);
  assert.deepEqual(packets.at(-1).rows.slice(0, 2), [null, null]);
});

test('uniform reads materialize only the current draw and keep later camera and model edits live', () => {
  const { add, draw, camera, immediate, packets } = fixture();
  let live = false, fail = false;
  const effect = add(3, new T.ShaderMaterial({
    uniforms: {
      gain: {
        get value() {
          if (!live) return 0;
          const x = effect.modelViewMatrix.elements[12];
          if (fail) throw Error('stop');
          assert.equal(future.modelViewMatrix.elements[12], 0);
          camera.matrixWorldInverse.elements[12] = 2;
          panel.matrixWorld.elements[12] = 7;
          panel.material.opacity = 0.375;
          effect.modelViewMatrix.elements[12] = 99;
          return x;
        },
      },
    },
    fragmentShader: 'uniform float gain; void main(){gl_FragColor=vec4(gain);}',
  }));
  // A cold shader program probes every uniform for samplers before drawing.
  draw();
  packets.length = 0;
  live = true;
  const panel = add(4), future = add(5);
  draw();
  const [{ rows, data }] = packets;
  assert.equal(rows[0][28], 3);
  assert.equal(rows[0][12], 0);
  assert.equal(rows[1][12], 2);
  assert.equal(rows[1][28], 7);
  assert.equal(rows[2], null);
  assert.deepEqual(immediate, [5]);
  assert.equal(data[40], 3);
  assert.equal(data[48], 0.375);
  assert.equal(panel.modelViewMatrix.elements[12], 9);
  assert.equal(future.modelViewMatrix.elements[12], 7);
  assert.equal(effect.modelViewMatrix.elements[12], 99);
  fail = true;
  effect.position.x = 11;
  assert.throws(draw, /stop/);
  assert.equal(packets.length, 1);
  assert.equal(effect.modelViewMatrix.elements[12], 11);
  assert.equal(panel.modelViewMatrix.elements[12], 9);
});

test('first access preserves captured methods, while prototype and instance overrides stay live', () => {
  const { add, draw, packets } = fixture();
  const a = add(1), b = add(2);
  b.normalMatrix.getNormalMatrix = function () { return this.identity(); };
  draw();
  assert.equal(packets[0].rows[1], null);
  const original = T.Matrix3.prototype.invert;
  let calls = 0;
  try {
    T.Matrix3.prototype.invert = function () {
      calls++;
      return this.identity();
    };
    const c = add(3);
    assert.equal(a.normalMatrix.elements[0], 1);
    assert.equal(calls, 0);
    draw();
    assert.equal(calls, 2);
    assert.equal(packets[1].rows, undefined);
    assert.equal(c.modelViewMatrix.elements[12], 3);
  } finally {
    T.Matrix3.prototype.invert = original;
  }
});

test('input element getters exposing either output are read once at the original draw position', () => {
  const { add, draw, packets, camera, immediate } = fixture();
  let panel, viewReads = 0, modelReads = 0, mv, normal;
  add(0, new T.ShaderMaterial({
    uniforms: {
      gain: {
        get value() {
          if (panel) {
            Object.defineProperty(camera.matrixWorldInverse.elements, 12, {
              configurable: true,
              get() { normal = panel.normalMatrix; return ++viewReads; },
            });
            Object.defineProperty(panel.matrixWorld.elements, 12, {
              configurable: true,
              get() { mv = panel.modelViewMatrix; return ++modelReads; },
            });
          }
          return 1;
        },
      },
    },
    fragmentShader: 'uniform float gain; void main(){gl_FragColor=vec4(gain);}',
  }));
  draw();
  panel = add(0);
  panel.scale.y = 2;
  draw();
  assert.deepEqual([viewReads, modelReads], [1, 1]);
  assert.deepEqual(immediate, []);
  assert.equal(mv.elements[12], 2);
  assert.equal(normal.elements[4], 0.5);
  assert.equal(packets.at(-1).rows[1][28], 1);
});

test('transparent proxy and its target observe the same handles before and after batching', () => {
  const { add, draw, packets } = fixture();
  const a = add(3), b = add(4);
  const first = new Proxy(a, {}), second = new Proxy(b, {});
  const parent = b.parent;
  parent.remove(b).add(second);
  draw();
  assert.equal(packets[0].rows.length, 2);
  assert.equal(first.normalMatrix.elements[4], 1);
  assert.equal(b.modelViewMatrix.elements[12], 4);
  assert.equal(first.modelViewMatrix.elements[12], 3);
  assert.equal(a.modelViewMatrix, first.modelViewMatrix);
  assert.equal(second.normalMatrix, b.normalMatrix);
  a.position.x = 9;
  b.position.x = 10;
  draw();
  assert.equal(packets[1].rows, undefined);
  assert.equal(first.modelViewMatrix.elements[12], 9);
  assert.equal(b.modelViewMatrix.elements[12], 10);
});
