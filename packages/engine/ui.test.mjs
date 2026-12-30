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

test('anchored panels preserve aspect and draw exactly where the last overlay accepts input', () => {
  const scene = new THREE.Scene(),
    ui = new GameUI();
  const panel = new GamePanel(200, 100).button('pulse', 0, 0, 200, 100);
  const margin = { bottom: 0.05, right: 0.1 };
  const remove = ui.mount(panel, { anchor: 'bottom-right', width: 0.25, margin });
  margin.right = 0;
  assert.equal(ui.bounds(panel), undefined);
  assert.equal(ui.hit(0.9, 0.9), null);
  for (const aspect of [1.6, 0.5, 3.2]) {
    // Native hosts can temporarily adjust the projection to fill the surface.
    const camera = new THREE.OrthographicCamera(-aspect, aspect, 1, -1, 0.1, 100);
    const detach = ui.overlay(scene, camera);
    const { x, y, width, height } = ui.bounds(panel);
    assert.equal(width, 0.25);
    assert.ok(Math.abs((width * aspect) / height - 2) < 1e-9);
    assert.ok(Math.abs(1 - x - width - 0.1 * Math.min(1, 1 / aspect)) < 1e-9);
    assert.ok(Math.abs(1 - y - height - 0.05 * Math.min(1, aspect)) < 1e-9);
    scene.updateMatrixWorld();
    const origin = new THREE.Vector3(-0.5, 0.5, 0)
      .applyMatrix4(scene.children[0].matrixWorld)
      .project(camera);
    assert.ok(Math.abs(origin.x - (2 * x - 1)) < 1e-9);
    assert.ok(Math.abs(origin.y - (1 - 2 * y)) < 1e-9);
    detach();
    ui.bounds(panel).x = 0;
    assert.equal(ui.hit(x + 0.001, y + 0.001), 'pulse');
    assert.equal(ui.hit(x + width - 0.001, y + height - 0.001), 'pulse');
    assert.equal(ui.hit(x - 0.001, y), null);
    assert.equal(ui.hit(x, y + height + 0.001), null);
  }
  remove();
  assert.equal(ui.bounds(panel), undefined);
  panel.dispose();
});

test('anchored panels fit tall art, reject invalid placements and coexist with fixed rectangles', () => {
  const panel = new GamePanel(100, 200).button('one', 0, 0, 100, 200);
  const ui = new GameUI();
  const placement = { anchor: 'center', width: 1, margin: 0.125 };
  for (const bad of [
    { anchor: 'toString' },
    { x: 0 },
    { height: 1 },
    { width: 0 },
    { width: 2 },
    { margin: -1 },
    { margin: 0.5 },
    { margin: { left: Infinity } },
    { margin: { left: 0.3, right: 0.7 } },
    { margin: '0.1' },
  ])
    assert.throws(() => ui.mount(panel, { ...placement, ...bad }), /panel/i);
  ui.mount(panel, placement);
  const scene = new THREE.Scene();
  ui.overlay(scene, new THREE.PerspectiveCamera(60, 2, 0.1, 30))();
  const b = ui.bounds(panel);
  assert.ok(Math.abs(b.width - 0.1875) < 1e-9);
  assert.ok(Math.abs(b.height - 0.75) < 1e-9);
  assert.ok(Math.abs(b.x + b.width / 2 - 0.5) < 1e-9);
  assert.equal(ui.hit(0.5, 0.5), 'one');
  const other = new GamePanel(1, 1).button('two', 0, 0, 1, 1);
  const remove = ui.mount(other);
  assert.equal(ui.hit(0.5, 0.5), 'two');
  remove();
  assert.equal(ui.hit(0.5, 0.5), 'one');
  ui.clear();
  panel.dispose();
  other.dispose();
});

test('identical panel repaints reuse pixels, not buttons or later content', () => {
  const panel = new GamePanel(32, 12);
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(60, 1.6, 0.5, 500);
  const frame = () => {
    const detach = panel.overlay(scene, camera);
    const map = scene.children[0].material.map;
    detach();
    return map.version;
  };
  const repaint = () => panel.clear().rect(0, 0, 32, 12, 0x123456).text('A', 2, 1, { scale: 1 });
  repaint().button('old', 0, 0, 1, 1);
  const first = frame();
  repaint().button('new', 0, 0, 1, 1);
  assert.equal(frame(), first);
  assert.equal(panel.hit(0, 0), 'new');
  const pixel = { data: new Uint8Array([18, 52, 86, 127]), width: 1, height: 1 };
  panel.image(pixel, 31, 11);
  assert.equal(frame(), first + 1);
  panel.image(pixel, 31, 11);
  assert.equal(frame(), first + 1);
  repaint();
  assert.equal(frame(), first + 2);
  panel.rect(0, 0, 1, 1, 0);
  assert.equal(frame(), first + 3);
  panel.dispose();
});

test('panel patches cover changed RGBA rows and retain an immutable adjacent revision', () => {
  const panel = new GamePanel(8, 5);
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera();
  const frame = () => {
    const detach = panel.overlay(scene, camera);
    const map = scene.children[0].material.map;
    detach();
    return map;
  };
  const key = Symbol.for('tide3d.rgbaPatch');
  const map = frame();
  assert.equal(map[key], null);
  panel.rect(4, 1, 1, 1, 0xabcdef).rect(2, 3, 1, 1, 0x331122);
  const patch = frame()[key];
  assert.deepEqual([patch.x, patch.y, patch.width, patch.pixels.length], [2, 1, 3, 9]);
  assert.equal(patch.image, map.image);
  assert.equal(patch.version, map.source.version);
  const snapshot = patch.pixels.slice();
  const words = new Uint32Array(map.image.data.buffer);
  assert.deepEqual([...snapshot], [words[10], words[11], words[12], 0, 0, 0, words[26], 0, 0]);
  panel.image({ data: new Uint8Array([171, 205, 239, 42]), width: 1, height: 1 }, 4, 1);
  const alpha = frame()[key];
  assert.deepEqual([alpha.x, alpha.y, alpha.width, alpha.pixels.length], [4, 1, 1, 1]);
  assert.equal(alpha.version, patch.version + 1);
  panel.rect(0, 0, 8, 5, 0xff0000);
  assert.equal(frame()[key], null);
  assert.deepEqual(patch.pixels, snapshot);
  panel.dispose();
});

test('panels share a viewport only within the current overlay draw', () => {
  const ui = new GameUI();
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(60, 1.6, 0.5, 500);
  let updates = 0;
  const update = camera.updateWorldMatrix;
  camera.updateWorldMatrix = function (...args) {
    updates++;
    return update.apply(this, args);
  };
  ui.mount(new GamePanel(64, 32));
  ui.mount(new GamePanel(16, 16));
  const detach = ui.overlay(scene, camera);
  assert.equal(updates, 1);
  const x = scene.children[1].matrix.elements[12];
  detach();
  camera.position.x += 3;
  const remove = ui.overlay(scene, camera);
  assert.equal(updates, 2);
  assert.equal(scene.children[1].matrix.elements[12], x + 3);
  remove();
  ui.dispose();
});

test('HUD placement keeps a single camera snapshot through mount callbacks and updates in place', () => {
  const ui = new GameUI(), scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(48, 1.4, 0.4, 20);
  camera.position.set(3, 4, 9);
  camera.rotation.set(-0.2, 0.5, 0.1);
  const bounds = { x: 0.1, y: 0.2, width: 0.3, height: 0.4 };
  ui.mount(new GamePanel(50, 40), bounds);
  ui.mount(new GamePanel(50, 40), bounds);
  scene.addEventListener('childadded', () => {
    camera.position.x += 2;
    camera.updateMatrixWorld();
  });
  let handle;
  for (const rotated of [false, true]) {
    if (rotated) {
      scene.rotation.y = 0.35;
      scene.scale.set(2, 1.5, 1);
    }
    scene.updateMatrixWorld();
    camera.updateMatrixWorld();
    const a = new THREE.Vector3(-1, 1, -0.98).applyMatrix4(camera.projectionMatrixInverse);
    const b = new THREE.Vector3(1, -1, -0.98).applyMatrix4(camera.projectionMatrixInverse);
    const expected = new THREE.Matrix4().copy(scene.matrixWorld).invert().multiply(camera.matrixWorld);
    expected.multiply(new THREE.Matrix4()
      .makeScale(bounds.width * (b.x - a.x), bounds.height * (a.y - b.y), 1)
      .setPosition(a.x + 0.25 * (b.x - a.x), a.y - 0.4 * (a.y - b.y), a.z));
    const detach = ui.overlay(scene, camera);
    assert.equal(scene.children.length, 2);
    handle ??= scene.children[0].matrix;
    assert.equal(scene.children[0].matrix, handle);
    for (const panel of scene.children) assert.ok(panel.matrix.equals(expected));
    detach();
  }
  ui.dispose();
});
