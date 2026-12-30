import assert from 'node:assert/strict';
import test from 'node:test';
import * as T from '../../target/tide3d-three/index.js';
import { Sky } from '../../target/tide3d-three/daylight.js';
import { skyMesh } from '../../target/tide3d-three/sky.js';
import { SceneSync } from '../../target/tide3d-three/scene.js';

test('animated sky updates the camera without uploading pixels or changing a PMREM snapshot', () => {
  const scene = new T.Scene(),
    camera = new T.PerspectiveCamera(),
    sky = new Sky();
  scene.add(sky);
  const { sunPosition, cloudCoverage, rayleigh, time } = sky.material.uniforms;
  sunPosition.value.set(1, 0.5, -1);
  const generator = new T.PMREMGenerator({ info: { warnings: [] } });
  const first = generator.fromScene(sky, 0.01);
  assert.equal(first.texture.type, T.HalfFloatType);
  assert.equal(first.texture.mapping, T.EquirectangularReflectionMapping);
  assert.equal(first.texture.colorSpace, T.LinearSRGBColorSpace);
  scene.environment = first.texture;
  const sync = new SceneSync(),
    info = { render: { frame: 0 } },
    uploads = [],
    cleared = [];
  const backend = {
    upload() {},
    sync: () => 0,
    draws: () => 1,
    instances: () => 1,
    dispatches: () => 0,
    path: () => 'Direct',
    adapter: () => 'Test',
    remove() {},
    render: () => true,
    environment_sky(inputs, sigma) {
      uploads.push([inputs.slice(), sigma]);
    },
    environment_image(w) {
      cleared.push(w);
    },
    environment_light() {},
  };
  const draw = () => {
    sync.draw(
      backend,
      scene,
      camera,
      320,
      200,
      0,
      info,
      {},
      false,
      null,
      0,
      'error',
      null,
      null,
      undefined,
      1,
      false,
      null,
    );
    return info.tide;
  };
  const initial = draw();
  assert.equal(initial.environmentMap, 'sky-hdr');
  assert.equal(initial.environmentBakes, 1);
  assert.equal(uploads[0][0].byteLength, 112);
  assert.equal(uploads[0][1], 0.01);
  assert.equal(uploads[0][0][4], 1);
  const mesh = skyMesh(scene, camera, 1, sky);
  assert.equal(mesh.material.map, null);
  rayleigh.value = 2;
  time.value += 50;
  assert.equal(draw().environmentBakes, 0);
  assert.equal(uploads.length, 1);
  assert.equal(skyMesh(scene, camera, 1, sky), mesh);
  assert.equal(scene.background, null);
  assert.deepEqual(scene.children, [sky]);
  const next = generator.fromScene(sky);
  scene.environment = next.texture;
  assert.equal(draw().environmentBakes, 1);
  assert.equal(uploads[1][0][4], 2);
  assert.equal(uploads[1][0][21], Math.fround(0.001));
  first.dispose();
  assert.equal(draw().environmentBakes, 0);
  next.dispose();
  assert.deepEqual(cleared, [0]);
  cloudCoverage.value = -1;
  assert.throws(() => generator.fromScene(sky), /cloud parameters/);
  sunPosition.value.y = Infinity;
  assert.throws(() => sky.tideAtmosphere(), /finite sky parameters/);
  sky.dispose();
});

test('a live HDR CubeCamera can capture a sky alone, then return to ordinary geometry', async () => {
  const { panorama } = await import('../../target/tide3d-three/probes.js');
  const scene = new T.Scene(),
    sky = new Sky();
  scene.add(sky);
  const target = new T.WebGLCubeRenderTarget(256, { type: T.HalfFloatType });
  const camera = new T.CubeCamera(0.1, 200, target);
  const capture = () => {
    camera.update({}, scene);
    return panorama(target.texture);
  };
  const first = capture();
  assert.equal(first.image.atmosphere.byteLength, 112);
  assert.equal(capture(), first);
  sky.material.uniforms.time.value = 2;
  assert.notEqual(capture(), first);
  scene.remove(sky);
  assert.equal(capture().image.atmosphere, undefined);
  assert.equal(target.texture.images.length, 6);
  target.dispose();
  sky.dispose();
});
