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

function fixture(reject = false) {
  const scene = new T.Scene(),
    camera = new T.PerspectiveCamera();
  camera.position.z = 5;
  const image = new T.DataTexture(new Uint8Array([255, 0, 0, 255]), 1, 1);
  const factor = { value: 0.25 };
  const mat = new T.ShaderMaterial({
    uniforms: { image: { value: image }, factor },
    vertexShader:
      'varying vec2 t; void main(){ t=uv; gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.); }',
    fragmentShader:
      'varying vec2 t; uniform sampler2D image; uniform float factor; void main(){gl_FragColor=vec4(texture2D(image,t).rgb*factor,1.);}',
  });
  scene.add(new T.Mesh(new T.PlaneGeometry(), mat));
  const sync = new SceneSync(),
    info = { render: { frame: 0 } },
    calls = [];
  const backend = {
    upload(id, data) {
      this.data = data.slice();
    },
    shade(id, code, rest, params, pixels) {
      calls.push({ id, code, rest, params, pixels });
      if (reject) throw Error('Unsupported shader compute layout');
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
  return { draw, backend, calls, image, factor, mat };
}
test('a moving shader changes only the parameter block until its sampler changes', () => {
  const { draw, calls, factor, image } = fixture();
  assert.equal(draw().gpuShaderBatches, 1);
  assert.match(calls[0].code, /@compute/);
  assert.equal(calls[0].rest.length, 4 * 12);
  assert.equal(calls[0].pixels.length, 4);
  assert.equal(draw().gpuShaderUpdates, 0);
  factor.value = 0.75;
  const stats = draw();
  assert.equal(stats.gpuShaderUpdates, 1);
  assert.equal(stats.geometryBytes, 0);
  assert.equal(calls[1].code, '');
  assert.deepEqual([...calls[1].params], [0.75]);
  assert.equal(calls[1].rest.length + calls[1].pixels.length, 0);
  image.image.data[0] = 32;
  image.needsUpdate = true;
  assert.equal(draw().gpuShaderUpdates, 1);
  assert.equal(calls[2].pixels[0], 32);
});
test('a backend that rejects the layout gets the CPU colors immediately', () => {
  const { draw, backend, calls } = fixture(true);
  assert.equal(draw().gpuShaderBatches, 0);
  assert.equal(backend.data[6], 4096);
  assert.equal(draw().bakedShaders, 1);
  assert.equal(calls.length, 1);
});
