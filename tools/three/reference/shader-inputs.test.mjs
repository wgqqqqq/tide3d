// Check the actual buffers passed to Rust, including the native compact command variant.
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
const { TargetPasses } = await import('../../../packages/three/targets.js');
const fixture = (compact = false) => {
  const programs = [],
    buffers = new Map(),
    released = [],
    packets = [];
  const backend = {
    adapter: () => 'Test',
    target_image() {},
    target_release(id) {
      released.push(id);
    },
    target_program(vs, fs, params) {
      programs.push({ vs, fs, params: [...params] });
    },
    target_buffer(id, bytes) {
      buffers.set(id, new Float32Array(bytes.slice().buffer));
    },
    target_draw(id, w, h, words, values) {
      packets.push({ words: [...words], values: [...values] });
      return true;
    },
  };
  if (compact)
    backend.target_draw_compact = (id, n, words, values) => {
      packets.push({ words: [...words].slice(1), values: [...values] });
      return true;
    };
  const renderer = new TargetPasses(backend),
    scene = new T.Scene();
  const camera = new T.OrthographicCamera(-3, 3, 2, -2, 0.1, 30);
  camera.position.z = 4;
  const mat = new T.ShaderMaterial({
    vertexShader:
      'attribute vec3 tint; void main(){gl_Position=projectionMatrix*modelViewMatrix*instanceMatrix*vec4(position+tint,1.);}',
    fragmentShader: 'void main(){gl_FragColor=vec4(1.);}',
  });
  const geo = new T.PlaneGeometry(),
    mesh = new T.InstancedMesh(geo, mat, 3);
  mesh.setMatrixAt(1, new T.Matrix4().makeTranslation(1, 0, 0));
  mesh.frustumCulled = false;
  scene.add(mesh);
  const info = { render: { frame: 0 } };
  const target = new T.WebGLRenderTarget(64, 64);
  function draw() {
    renderer.draw(target, scene, camera, { width: 64, height: 64 }, new T.Color(), info);
    return packets.at(-1);
  }
  return { scene, mesh, geo, mat, programs, buffers, released, draw, info };
};
test('separate instance columns, divisors, resident geometry and live edits', () => {
  const { mesh, geo, programs, buffers, released, draw, info } = fixture(true);
  const tint = new T.InstancedBufferAttribute(new Uint8Array([255, 0, 0, 0, 255, 0]), 3, true, 2);
  geo.setAttribute('tint', tint);
  const { words } = draw();
  const stream = words[3];
  const inst = () => buffers.get(stream);
  assert.deepEqual(programs[0].params.slice(4), [3, 3, 2, 259]);
  assert.match(programs[0].vs, /#define USE_INSTANCING 1/);
  assert.equal(buffers.get(words[1]).length, geo.attributes.position.count * 8);
  assert.equal(inst().length, 3 * 19);
  assert.deepEqual([...inst().slice(16, 19)], [1, 0, 0]);
  assert.equal(inst()[19 + 12], 1);
  assert.deepEqual([...inst().slice(35, 38)], [1, 0, 0]);
  assert.deepEqual([...inst().slice(54, 57)], [0, 1, 0]);
  assert.equal(draw().words.length, 0);
  assert.equal(info.tide.geometryUploads, 0);
  assert.equal(info.tide.instanceBytes, 0);
  tint.setXYZ(1, 0, 0, 1);
  tint.needsUpdate = true;
  draw();
  assert.deepEqual([...inst().slice(54, 57)], [0, 0, 1]);
  assert.equal(info.tide.geometryUploads, 0);
  mesh.setMatrixAt(1, new T.Matrix4().makeTranslation(-3, 0, 0));
  mesh.instanceMatrix.needsUpdate = true;
  draw();
  assert.equal(inst()[19 + 12], -3);
  tint.meshPerAttribute = 1;
  assert.throws(draw, /short instance attribute tint/);
  tint.meshPerAttribute = 2;
  mesh.count = 4;
  assert.throws(draw, /invalid instance matrix/);
  mesh.count = 3;
  mesh.dispose();
  assert.ok(released.includes(stream));
});
test('same material gets the correct layout on a mesh, an instanced mesh, or changed geometry', () => {
  const { mesh, geo, programs, draw, scene } = fixture();
  const tint = new T.InstancedBufferAttribute(new Float32Array(9), 3);
  geo.setAttribute('tint', tint);
  const first = draw().words;
  geo.setAttribute('tint', new T.BufferAttribute(new Float32Array(12), 3));
  const second = draw().words;
  assert.notEqual(first[0], second[0]);
  assert.notEqual(first[3], second[3]);
  assert.equal(programs.at(-1).params.at(-1), 3);
  const regular = new T.Mesh(geo, mesh.material);
  scene.remove(mesh);
  scene.add(regular);
  draw();
  assert.doesNotMatch(programs.at(-1).vs, /#define USE_INSTANCING 1/);
  geo.setAttribute('tint', tint);
  assert.throws(draw, /requires instancing/);
  scene.remove(regular);
  scene.add(mesh);
  assert.deepEqual(draw().words, first);
  mesh.setColorAt(0, new T.Color(0xff0000));
  draw();
  assert.match(programs.at(-1).vs, /#define USE_INSTANCING_COLOR/);
  assert.deepEqual(programs.at(-1).params.slice(-2), [259, 259]);
});
test('InstancedBufferGeometry on ordinary Mesh derives a finite draw count from instance data', () => {
  const { mesh, geo, draw, scene, buffers, programs } = fixture();
  const g = new T.InstancedBufferGeometry().copy(geo);
  g.instanceCount = Infinity;
  g.setAttribute('tint', new T.InstancedBufferAttribute(new Float32Array([1, 0, 0, 0, 1, 0]), 3));
  scene.remove(mesh);
  mesh.material.vertexShader = mesh.material.vertexShader.replace('instanceMatrix*', '');
  scene.add(new T.Mesh(g, mesh.material));
  const { words } = draw();
  assert.equal(words[6], 2);
  assert.deepEqual([...buffers.get(words[3]).slice(-3)], [0, 1, 0]);
  assert.doesNotMatch(programs[0].vs, /#define USE_INSTANCING 1/);
  g.instanceCount = 1;
  assert.equal(draw().words[6], 1);
});
for (const compact of [true, false])
  test(
    'mat4 and indexed matrix arrays preserve column order and the following uniform, compact=' +
      compact,
    () => {
      const { mat, draw, programs } = fixture(compact);
      mat.vertexShader =
        'uniform mat4 local,bones[2]; uniform float strength; void main(){ gl_Position=projectionMatrix * local * bones[int(position.x)] * vec4(position,strength); }';
      const one = new T.Matrix4().makeTranslation(1, 2, 3);
      const two = new T.Matrix4().makeTranslation(4, 5, 6);
      mat.uniforms = {
        local: { value: one },
        bones: { value: [one, two] },
        strength: { value: 0.5 },
      };
      const start = compact ? 81 : 64 + 84;
      const { values } = draw();
      assert.deepEqual(values.slice(start), [
        ...one.elements,
        ...one.elements,
        ...two.elements,
        0.5,
        0,
        0,
        0,
      ]);
      assert.match(programs[0].vs, /tideMat4\(25\+4\*int\(int\(position\.x\)\)\)/);
      two.elements[14] = 17;
      assert.equal(draw().values[start + 46], 17);
      mat.uniforms.bones.value = Float32Array.from([...two.elements, ...one.elements]);
      assert.equal(draw().values[start + 30], 17);
      mat.uniforms.bones.value = [two];
      assert.throws(draw, /invalid mat4 uniform bones/);
      mat.uniforms.bones.value = [two, two];
      mat.fragmentShader = 'uniform mat4 bones[1]; void main(){gl_FragColor=vec4(1.);}';
      assert.throws(draw, /conflicting uniform bones/);
    },
  );

test('missing inputs are errors and dense vector arrays honor uniform padding', () => {
  const { draw, mat, geo } = fixture();
  assert.throws(draw, /missing or short vertex attribute tint/);
  geo.setAttribute('tint', new T.BufferAttribute(new Float32Array(12), 3));
  mat.fragmentShader = 'uniform vec3 rgb[2]; void main(){gl_FragColor=vec4(rgb[1],1.);}';
  assert.throws(draw, /invalid vec3 uniform rgb/);
  mat.uniforms.rgb = { value: new Float32Array([1, 2, 3, 4, 5, 6]) };
  assert.deepEqual(draw().values.slice(-8), [1, 2, 3, 0, 4, 5, 6, 0]);
  mat.uniforms.rgb.value = [new T.Vector3(), new T.Vector4()];
  assert.throws(draw, /invalid vec3 uniform rgb/);
});

test('inactive nested GLSL guards require neither a custom buffer nor a uniform', () => {
  const { mat, draw } = fixture();
  mat.vertexShader = [
    '#ifdef USE_INSTANCING',
    '#ifndef DISABLE',
    '#ifdef PATCH',
    'attribute vec3 aOffset;',
    'uniform vec3 extra;',
    '#else',
    'uniform vec3 active;',
    '#endif',
    '#endif',
    '#endif',
    'void main(){gl_Position=vec4(position,1.);}',
  ].join('\n');
  mat.uniforms.active = { value: new T.Vector3(2, 3, 4) };
  assert.deepEqual(draw().values.slice(-4), [2, 3, 4, 0]);
  mat.defines.PATCH = '';
  mat.needsUpdate = true;
  assert.throws(draw, /vertex attribute aOffset/);
});

test('depth comparisons change pipeline variants without invalidating geometry or shader source', () => {
  const { mat, programs, draw, info } = fixture(true);
  mat.vertexShader = 'void main(){gl_Position=vec4(position,1.);}';
  const comparisons = [
    T.NeverDepth,
    T.AlwaysDepth,
    T.LessDepth,
    T.LessEqualDepth,
    T.EqualDepth,
    T.GreaterEqualDepth,
    T.GreaterDepth,
    T.NotEqualDepth,
  ];
  for (const depthFunc of comparisons) {
    mat.depthFunc = depthFunc;
    draw();
    const flags = programs.at(-1).params[2];
    assert.equal(flags >> 11, depthFunc ^ T.LessEqualDepth);
    assert.equal(flags & 24, 24);
  }
  assert.equal(programs.length, 8);
  mat.depthFunc = T.AlwaysDepth;
  draw();
  assert.equal(programs.length, 8);
  assert.equal(info.tide.geometryUploads, 0);
  mat.depthFunc = -1;
  assert.throws(draw, /ShaderMaterial .*target .*invalid depthFunc/);
  mat.depthTest = false;
  draw();
  assert.equal(programs.at(-1).params[2] & 24, 0);
  mat.depthFunc = T.NeverDepth;
  draw();
  assert.equal(programs.length, 9);
});
