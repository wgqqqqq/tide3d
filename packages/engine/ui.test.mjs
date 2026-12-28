import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test from 'node:test';
import * as THREE from '../../target/tide3d-three/index.js';

const hooks = registerHooks({
  resolve(name, ctx, next) {
    if (name !== '@tide3d/three') return next(name, ctx);
    return {
      url: new URL('../../target/tide3d-three/index.js', import.meta.url).href,
      shortCircuit: true,
    };
  },
});
const { GamePanel } = await import('./ui.js');
const { createRaceUI } = await import('../../tools/three/reference/race-ui.js');
hooks.deregister();

test('panel uses a clipped RGBA texture and the topmost local hit region', () => {
  assert.throws(() => new GamePanel(0, 3), RangeError);
  assert.throws(() => new GamePanel(4, 4097), RangeError);
  const panel = new GamePanel(3, 2);
  panel.rect(-1, -1, 3, 2, 0x123456).rect(2, 1, 2, 2, 0xdeadab);
  panel.button('main', 0, 0, 3, 2).button('top', 1, 0, 1, 1);
  assert.equal(panel.hit(1, 0), 'top');
  assert.equal(panel.hit(2, 0), 'main');
  assert.equal(panel.hit(3, 0), null);
  assert.equal(panel.hit(1, 2), null);
  assert.equal(panel.hit(-0.1, 0.9), null);
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(60, 1.6, 0.5, 500);
  const remove = panel.overlay(scene, camera);
  const map = scene.children[0].material.map;
  assert.deepEqual(
    [...map.image.data],
    [18, 52, 86, 255, 18, 52, 86, 255, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 222, 173, 171, 255],
  );
  const version = map.version;
  remove();
  panel.overlay(scene, camera)();
  assert.equal(map.version, version);
  panel.clear();
  assert.equal(panel.hit(0, 0), null);
  assert.ok(map.image.data.every((x) => x === 0));
  panel.overlay(scene, camera);
  assert.equal(map, scene.children[0].material.map);
  assert.equal(map.version, version + 1);
  assert.throws(() => panel.rect(0, 0, 2, 2, -1), RangeError);
  assert.throws(() => panel.text('test', 0, 0, { scale: 0 }), RangeError);
  assert.throws(() => panel.button('bad', 0, 0, NaN, 1), TypeError);
  panel.dispose();
  panel.dispose();
  assert.equal(scene.children.length, 0);
  assert.throws(() => panel.overlay(scene, camera), /disposed/);
});

test('viewport and normalized hit targets agree with camera projection under transformed parents', () => {
  const panel = new GamePanel(200, 100);
  const scene = new THREE.Scene();
  scene.position.y = 11;
  scene.rotation.z = 1;
  for (const camera of [
    new THREE.PerspectiveCamera(60, 1.6, 0.5, 2000),
    new THREE.OrthographicCamera(-6, 6, 4, -4, 0.1, 90),
  ]) {
    camera.position.set(-12, 18, 625);
    camera.rotation.x = 2;
    const detach = panel.overlay(scene, camera, { x: 0.2, y: 0.1, width: 0.3, height: 0.25 });
    const mesh = scene.children[0];
    scene.updateMatrixWorld();
    const p = new THREE.Vector3(-0.5, 0.5, 0).applyMatrix4(mesh.matrixWorld).project(camera);
    assert.ok(Math.abs(p.x + 0.6) < 1e-9);
    assert.ok(Math.abs(p.y - 0.8) < 1e-9);
    assert.ok(p.z > -1 && p.z < 1);
    detach();
    assert.equal(scene.children.length, 0);
  }
  panel.dispose();
});

test('race presentation tracks phase, hit regions and instrument invalidation without DOM', () => {
  const scene = new THREE.Scene(),
    camera = new THREE.PerspectiveCamera(60, 1.6, 0.5, 2000);
  const ui = createRaceUI();
  const route = Array.from({ length: 201 }, (_, s) => ({ x: Math.cos(s / 10) * 10, z: s, s }));
  const display = (phase, extra = {}) => {
    ui.update({ phase, stage: 'Test track', car: 'Car', route, ...extra });
    const detach = ui.attach(scene, camera);
    const textures = scene.children.map((m) => m.material.map);
    assert.ok(textures.every((map) => map.image.data.some((v) => v !== 0)));
    detach();
    assert.equal(scene.children.length, 0);
    return textures;
  };
  const overview = display('loading', { progress: 0.6 });
  assert.equal(overview.length, 3);
  const roadMap = overview.at(-1);
  const mapVersion = roadMap.version;
  assert.equal(display('loading', { progress: 0.8 }).at(-1), roadMap);
  assert.equal(roadMap.version, mapVersion);
  display('error');
  const primary = () => ui.hit(0.2, 0.64);
  assert.equal(primary(), null);
  display('menu');
  assert.equal(primary(), 'start');
  assert.equal(ui.hit(0.877, 0.08), 'mute');
  assert.equal(ui.hit(0.947, 0.08), null);
  const count = display('countdown', { countdown: 3 });
  assert.equal(primary(), null);
  assert.equal(count.length, 6);
  const panels = display('racing');
  assert.equal(panels.length, 5);
  assert.equal(ui.hit(0.947, 0.08), 'pause');
  const versions = panels.map((p) => p.version);
  display('racing', { speed: 105, gear: 2, rpm: 7500, time: 60.9998 });
  assert.deepEqual(
    panels.map((p, i) => p.version - versions[i]),
    [0, 1, 0, 1, 0],
  );
  const map = panels.at(-1);
  const before = map.image.data.slice();
  assert.equal(display('racing', { progress: 0.7 }).at(-1), map);
  assert.notDeepEqual(map.image.data, before);
  display('paused');
  assert.equal(primary(), 'resume');
  assert.equal(ui.hit(0.096, 0.743), 'restart');
  assert.equal(ui.hit(0.279, 0.743), 'menu');
  display('finished', { time: 117.3, best: 112.1, penalty: 2 });
  assert.equal(primary(), 'restart');
  assert.equal(ui.hit(0.2, 0.743), 'menu');
  display('menu');
  assert.equal(primary(), 'start');
  assert.equal(ui.hit(0.2, 0.743), null);
  ui.dispose();
  assert.equal(primary(), null);
});
