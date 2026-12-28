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
const { GamePanel, GameUI } = await import('./ui.js');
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

function pixels(panel) {
  const scene = new THREE.Scene();
  const remove = panel.overlay(scene, new THREE.PerspectiveCamera());
  const data = scene.children[0].material.map.image.data;
  remove();
  return [...data];
}

test('host type uses original Unicode, aligned top-left box and straight alpha', (t) => {
  const host = globalThis.__tideHost;
  t.after(() => {
    if (host) globalThis.__tideHost = host;
    else delete globalThis.__tideHost;
  });
  const calls = [];
  globalThis.__tideHost = {
    textMask(...args) {
      calls.push(args);
      const data = new Uint8Array(2 * 3 * 4);
      data[11] = 128;
      data[15] = 255;
      return { width: 2, height: 3, data };
    },
  };
  const panel = new GamePanel(4, 1);
  panel.text('图a', 2, 0, { color: 0x112233, size: 1, align: 'center', maxWidth: 3 });
  assert.deepEqual(calls, [['图a', 1, 3]]);
  assert.deepEqual(pixels(panel), [0, 0, 0, 0, 17, 34, 51, 128, 17, 34, 51, 255, 0, 0, 0, 0]);
  panel.rect(0, 0, 4, 1, 0x0000ff).text('Aa', 4, 0, { color: 0xff0000, size: 1, align: 'right' });
  assert.deepEqual(pixels(panel).slice(-8), [128, 0, 127, 255, 255, 0, 0, 255]);
  panel.text('A', -1, 0, { size: 1 });
  assert.deepEqual(pixels(panel).slice(0, 4), [255, 255, 255, 255]);
  assert.throws(() => panel.text('A', 0, 0, { size: 513 }), RangeError);
  assert.throws(() => panel.text('A', 0, 0, { align: 'start' }), RangeError);
  globalThis.__tideHost.textMask = () => null;
  assert.deepEqual(
    pixels(new GamePanel(20, 7).text('图', 0, 0, { size: 7 })),
    pixels(new GamePanel(20, 7).text('?', 0, 0, { scale: 1 })),
  );
});

test('image copies only intersecting RGBA rows without retaining the source', () => {
  const data = new Uint8ClampedArray(3 * 3 * 4).map((_, i) => i);
  const panel = new GamePanel(2, 2).image({ data, width: 3, height: 3 }, -1, -1);
  const expected = [...data.slice(16, 24), ...data.slice(28, 36)];
  data.fill(0);
  assert.deepEqual(pixels(panel), expected);
  panel.image({ data, width: 3, height: 3 }, 1, 1);
  assert.deepEqual(pixels(panel), [...expected.slice(0, 12), 0, 0, 0, 0]);
  assert.throws(() => panel.image({ data, width: 2, height: 3 }, 1, 1), TypeError);
});

test('a painted button is centered and receives normalized hits through its mounted bounds', () => {
  const panel = new GamePanel(15, 11).button('play', 0, 0, 15, 11, {
    label: 'A',
    background: 0x082238,
    scale: 1,
  });
  assert.deepEqual(
    pixels(panel),
    pixels(new GamePanel(15, 11).rect(0, 0, 15, 11, 0x082238).text('A', 5, 2, { scale: 1 })),
  );
  const bounds = { x: 0.25, y: 0.25, width: 0.5, height: 0.5 };
  assert.equal(panel.hitViewport(0.25, 0.25, bounds), 'play');
  assert.equal(panel.hitViewport(0.75, 0.25, bounds), null);
  assert.throws(() => panel.hitViewport(0.2, 0.1, { width: 0 }), RangeError);
  const ui = new GameUI();
  ui.mount(panel, bounds);
  assert.throws(() => ui.mount(panel), TypeError);
  const top = new GamePanel(1, 1).button('pause', 0, 0, 1, 1);
  const off = ui.mount(top);
  assert.equal(ui.hit(0.5, 0.5), 'pause');
  const scene = new THREE.Scene(),
    camera = new THREE.PerspectiveCamera();
  const detach = ui.overlay(scene, camera);
  assert.equal(scene.children.length, 2);
  detach();
  assert.equal(scene.children.length, 0);
  off();
  assert.equal(ui.hit(0.5, 0.5), 'play');
  ui.mount(top);
  off();
  assert.equal(ui.hit(0.5, 0.5), 'pause');
  top.dispose();
  assert.throws(() => ui.overlay(scene, camera), /disposed/);
  assert.equal(scene.children.length, 0);
  ui.clear();
  assert.equal(ui.hit(0.5, 0.5), null);
  assert.equal(panel.hit(0, 0), 'play');
});

test('panel fonts are registered once per byte view and failed attempts can retry', async () => {
  const previous = globalThis.__tideHost;
  const ui = new GameUI();
  const font = new Uint8Array([5, 6, 7]);
  let calls = 0;
  try {
    globalThis.__tideHost = {
      native: true,
      registerFont(bytes) {
        assert.equal(bytes, font);
        return ++calls > 1;
      },
    };
    await assert.rejects(ui.registerFont(new Uint8Array()), /TIDE_FONT/);
    await assert.rejects(ui.registerFont(font), /TIDE_FONT/);
    await Promise.all([ui.registerFont(font), ui.registerFont(font)]);
    assert.equal(calls, 2);
  } finally {
    globalThis.__tideHost = previous;
  }
});
