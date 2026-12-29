// Run after node tools/three/build.mjs so module packaging is checked too.
import test from 'node:test';
import assert from 'node:assert/strict';
import { skyMesh } from '../../target/tide3d-three/sky.js';
import * as T from '../../target/tide3d-three/three.core.js';

function panorama() {
  const scene = new T.Scene(),
    camera = new T.PerspectiveCamera(60, 1.6, 0.1, 500);
  const data = Uint16Array.from(
    [0.01, 0.05, 0.2, 1, 0.5, 0.5, 0.5, 1, 0, 0, 0, 1, 2, 3, 4, 1],
    T.DataUtils.toHalfFloat,
  );
  const map = new T.DataTexture(data, 2, 2, T.RGBAFormat, T.HalfFloatType);
  map.colorSpace = T.LinearSRGBColorSpace;
  map.mapping = T.EquirectangularReflectionMapping;
  map.flipY = true;
  scene.background = map;
  return { scene, camera, map };
}

test('HDR panorama keeps the linear source and caches a separate sRGB sky', () => {
  const { scene, camera, map } = panorama();
  const source = map.image.data.slice();
  const mesh = skyMesh(scene, camera, 1);
  const texture = mesh.material.map;
  assert.equal(texture.flipY, true);
  assert.equal(texture.colorSpace, T.SRGBColorSpace);
  assert.deepEqual([...texture.image.data.slice(4, 8)], [197, 197, 197, 255]);
  const version = texture.version;
  assert.equal(skyMesh(scene, camera, 1), mesh);
  assert.equal(texture.version, version);
  assert.equal(mesh.material.toneMapped, false);
  assert.equal(mesh.material.side, T.BackSide);
  assert.equal(mesh.material.fog, false);
  assert.equal(mesh.material.depthWrite, false);
  assert.equal(scene.children.length, 0);
  skyMesh(scene, camera, null);
  assert.ok(texture.version > version);
  assert.deepEqual([...texture.image.data.slice(4, 8)], [188, 188, 188, 255]);
  assert.deepEqual(map.image.data, source);
  map.flipY = false;
  skyMesh(scene, camera, null);
  assert.equal(texture.flipY, false);
  map.image.data.fill(0, 4, 7);
  map.needsUpdate = true;
  skyMesh(scene, camera, null);
  assert.deepEqual([...texture.image.data.slice(4, 8)], [0, 0, 0, 255]);
});

test('sky sampling matches equirectUv, translated cameras and scene rotation', () => {
  const { scene, camera } = panorama();
  const mesh = skyMesh(scene, camera, null);
  const { position: pos, uv } = mesh.geometry.attributes;
  for (let k = 0; k < pos.count; k++) {
    const x = pos.getX(k),
      z = pos.getZ(k),
      y = pos.getY(k);
    if (Math.abs(y) > 0.999) continue;
    const delta = Math.atan2(z, x) / (2 * Math.PI) + 0.5 - uv.getX(k);
    assert.ok(Math.abs(delta - Math.round(delta)) < 1e-5);
    assert.ok(Math.abs(Math.asin(y) / Math.PI + 0.5 - uv.getY(k)) < 1e-5);
  }
  const parent = new T.Group();
  parent.add(camera);
  parent.position.x = 3;
  camera.position.set(1, 2, 3);
  parent.updateMatrixWorld();
  scene.backgroundRotation.y = 1;
  skyMesh(scene, camera, null);
  assert.deepEqual(mesh.position.toArray(), [4, 2, 3]);
  assert.equal(mesh.rotation.y, 1);
});

test('sRGB byte backgrounds bypass ACES and update with intensity', () => {
  const { scene, camera } = panorama();
  const map = new T.DataTexture(new Uint8Array([8, 150, 231, 255]), 1, 1);
  map.mapping = T.EquirectangularReflectionMapping;
  map.colorSpace = T.SRGBColorSpace;
  scene.background = map;
  const sky = skyMesh(scene, camera, 1);
  assert.deepEqual([...sky.material.map.image.data], [8, 150, 231, 255]);
  scene.backgroundIntensity = 0;
  skyMesh(scene, camera, 1);
  assert.deepEqual([...sky.material.map.image.data], [0, 0, 0, 255]);
});

test('unsupported sky configurations fail explicitly', () => {
  const { scene, camera, map } = panorama();
  const rejected = /TIDE_SKY_UNSUPPORTED/;
  assert.throws(() => skyMesh(scene, camera, -1), rejected);
  assert.throws(() => skyMesh(scene, new T.OrthographicCamera(), null), rejected);
  scene.backgroundBlurriness = 0.2;
  assert.throws(() => skyMesh(scene, camera, null), rejected);
  scene.backgroundBlurriness = 0;
  map.image.data[0] = 0x7c00;
  assert.throws(() => skyMesh(scene, camera, null), rejected);
  scene.background = new T.CubeTexture();
  assert.throws(() => skyMesh(scene, camera, null), rejected);
  scene.background = new T.Color('black');
  assert.equal(skyMesh(scene, camera, null), null);
  scene.background = null;
  assert.equal(skyMesh(scene, camera, null), null);
});
