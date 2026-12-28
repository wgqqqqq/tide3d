// Inspect SceneSync's frame data using the shared Three.js core without a GPU.
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const checkout = resolve(process.env.THREE_DIR || '../three.js');
const url = pathToFileURL(resolve(checkout, 'build/three.core.js')).href;
registerHooks({
  resolve(name, context, next) {
    if (name === './three.core.js') return { shortCircuit: true, url };
    return next(name, context);
  },
});
const T = await import(url);
const { SceneSync } = await import('../../packages/three/scene.js');
const scene = new T.Scene();
const sync = new SceneSync();
const point = new T.PointLight(0xf0c080, 2, 30);
point.position.set(4, 5, 6);
scene.add(point);
let frame;
const backend = {
  render(width, height, view) {
    frame = view;
    return false;
  },
};
for (const camera of [new T.PerspectiveCamera(), new T.OrthographicCamera()]) {
  const draw = () => {
    sync.draw(backend, scene, camera, 64, 48, 0);
    assert.deepEqual(frame.slice(56), [0xf0c080, 2, 4, 5, 6, 30]);
    assert.deepEqual(frame.slice(53, 56), [0, 0, camera.isOrthographicCamera ? 1 : 0]);
    return frame.slice(30, 33);
  };
  scene.fog = new T.FogExp2(0x87abdd, 0.125);
  assert.deepEqual(draw(), [0x87abdd, 0.125, -1]);
  scene.fog.density = 0;
  assert.deepEqual(draw(), [0x87abdd, 0, -1]);
  for (const invalid of [NaN, -1, Infinity]) {
    scene.fog.density = invalid;
    assert.throws(draw, /FogExp2 density/);
  }
  scene.fog = new T.Fog(0xffaa44, 1, 20);
  assert.deepEqual(draw(), [0xffaa44, 1, 20]);
  scene.fog = null;
  assert.deepEqual(draw(), [0, 0, 0]);
}
console.log('FogExp2, linear Fog and disabled fog preserved camera and point light offsets.');
