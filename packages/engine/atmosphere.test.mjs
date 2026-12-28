import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import * as T from '../../target/tide3d-three/index.js';

const sdk = new URL('../../target/tide3d-three/', import.meta.url);
const hook = registerHooks({
  resolve(name, context, next) {
    if (name !== '@tide3d/three') return next(name, context);
    return { url: new URL('index.js', sdk).href, shortCircuit: true };
  },
});
const { Atmosphere } = await import('./atmosphere.js');
const { Levels } = await import('./levels.js');
hook.deregister();

test('noon, dusk, dawn, moonlight and wrapped world hours use the supplied clock', () => {
  const root = new T.Group();
  const rig = new Atmosphere(root, { rain: 0 });
  const [sky, sun] = root.children;
  assert.equal(root.children.length, 2);
  assert.equal(sky.color.getHex(), 0xfff7ee);
  assert.equal(sun.color.getHex(), 0xffebcc);
  assert.equal(rig.snapshot().daylight, 1);
  const noon = sun.intensity;
  const dusk = rig.update(5, 18).snapshot();
  assert.equal(dusk.dusk, 1);
  assert.ok(sun.color.r > sun.color.b * 2);
  assert.equal(rig.update(6, 6).snapshot().dusk, 1);
  assert.equal(rig.update(12, -24).snapshot().hour, 0);
  assert.equal(rig.snapshot().daylight, 0);
  assert.ok(sun.color.b > sun.color.r && sun.intensity < noon);
  rig.update(12, 36, 'storm');
  assert.equal(rig.snapshot().particles, 0);
  assert.equal(rig.snapshot().hour, 12);
  assert.ok(sun.intensity < noon);
  rig.dispose();
});

test('streaks share an instance buffer and seeking a storm exactly reproduces it', () => {
  const root = new T.Group();
  const options = { rain: 24, center: [4, -3, 2], size: [30, 5, 28], seed: 52 };
  const rig = new Atmosphere(root, options);
  const rain = root.children.find((c) => c.isInstancedMesh);
  assert.ok(!rain.visible);
  assert.deepEqual(rain.position.toArray(), [4, -3, 2]);
  const buffer = rain.instanceMatrix.array;
  rig.update(4, 14, 'storm');
  assert.equal(rig.snapshot().particles, 24);
  assert.equal(rain.count, 24);
  assert.ok(rain.visible);
  const original = buffer.slice();
  rig.update(4.1, 14, 'storm');
  assert.notDeepEqual(buffer, original);
  rig.update(4, 9, 'clear');
  const version = rain.instanceMatrix.version;
  rig.update(7, 14, 'clear');
  assert.equal(rain.instanceMatrix.version, version);
  assert.ok(!rain.visible);
  assert.equal(rig.snapshot().particles, 0);
  rig.update(4, 14, 'storm');
  assert.equal(buffer, rain.instanceMatrix.array);
  assert.deepEqual(buffer, original);
  for (let i = 13; i < buffer.length; i += 16) assert.ok(buffer[i] >= 0 && buffer[i] <= 5);
  rig.dispose();
});

test('bad configuration and unsupported weather fail before mutating the scene', () => {
  const root = new T.Group();
  for (const options of [
    { rain: -1 },
    { rain: 1.5 },
    { size: [24, 0, 20] },
    { center: [0, undefined, 0] },
    { seed: NaN },
  ])
    assert.throws(() => new Atmosphere(root, options), RangeError);
  assert.equal(root.children.length, 0);
  const rig = new Atmosphere(root);
  const before = rig.snapshot();
  assert.throws(() => rig.update(1, 17, 'fog'), RangeError);
  assert.throws(() => rig.update(NaN, 12), RangeError);
  assert.throws(() => rig.update(1, Infinity), RangeError);
  assert.deepEqual(before, rig.snapshot());
  rig.dispose();
});

test('level shutdown removes lights and retires all rain resources once', () => {
  const levels = new Levels({ scene: new T.Scene() });
  let rig, root;
  let disposals = 0;
  levels.add('shore', (level) => {
    root = level.root;
    rig = level.own(new Atmosphere(root));
    rig.update(0, 7, 'storm');
    const rain = root.children.find((child) => child.isInstancedMesh);
    for (const obj of [rain, rain.geometry, rain.material])
      obj.addEventListener('dispose', () => disposals++);
  });
  levels.go('shore');
  levels.clear();
  rig.dispose();
  assert.equal(root.children.length, 0);
  assert.equal(disposals, 3);
  assert.equal(rig.snapshot().particles, 0);
  assert.throws(() => rig.update(1), /disposed/);
});

if (process.env.TIDE_ATMOSPHERE_GPU === '1')
  test('WebGPU readback distinguishes dusk, night and moving rain, then returns to noon', async () => {
    const { launch } = await import('../../tools/compare/browser.mjs');
    const { serve } = await import('../../tools/three/serve.mjs');
    const browser = await launch();
    const host = await serve(fileURLToPath(sdk));
    try {
      const page = await browser.newPage();
      await page.route(host.url, (route) =>
        route.fulfill({
          contentType: 'text/html',
          body: '<script type="importmap">{"imports":{"@tide3d/three":"/index.js"}}</script>',
        }),
      );
      await page.route(host.url + 'atmosphere.js', (route) =>
        route.fulfill({
          path: fileURLToPath(new URL('./atmosphere.js', import.meta.url)),
          contentType: 'text/javascript',
        }),
      );
      await page.goto(host.url);
      const differences = await page.evaluate(async () => {
        const T = await import('@tide3d/three');
        const { Atmosphere } = await import('/atmosphere.js');
        const renderer = new T.WebGLRenderer();
        renderer.setSize(320, 180);
        await renderer.ready;
        const scene = new T.Scene();
        const camera = new T.OrthographicCamera(-8, 8, 4.5, -4.5, 0.1, 100);
        camera.position.set(0, 8, 6);
        camera.lookAt(0, 0, 0);
        const rig = new Atmosphere(scene, { size: [16, 4, 16], rain: 144 });
        const floor = new T.Mesh(
          new T.BoxGeometry(20, 0.2, 20),
          new T.MeshStandardMaterial({ color: 0xcccccc }),
        );
        scene.add(floor);
        const copy = document.createElement('canvas');
        copy.width = 320;
        copy.height = 180;
        const ctx = copy.getContext('2d');
        function take(t, h, w) {
          rig.update(t, h, w);
          renderer.render(scene, camera);
          ctx.drawImage(renderer.domElement, 0, 0);
          return ctx.getImageData(0, 0, 320, 180).data;
        }
        const noon = take(0, 12),
          dusk = take(1, 18),
          night = take(2, 23);
        const wet = take(3, 12, 'storm'),
          next = take(3.1, 12, 'storm'),
          restored = take(4, 12);
        const diff = (a, b) => a.reduce((n, x, i) => n + (Math.abs(x - b[i]) > 5), 0);
        rig.dispose();
        renderer.dispose();
        return [
          diff(noon, dusk),
          diff(dusk, night),
          diff(noon, wet),
          diff(wet, next),
          diff(noon, restored),
        ];
      });
      const [dusk, night, storm, particles, restore] = differences;
      assert.ok(dusk > 10000 && night > 10000 && storm > 10000, JSON.stringify(differences));
      assert.ok(particles > 100, JSON.stringify(differences));
      assert.equal(restore, 0);
    } finally {
      host.close();
      await browser.close();
    }
  });

test('directional shadows cover the requested center and the rig owns its target', () => {
  const root = new T.Group();
  assert.throws(() => new Atmosphere(root, { shadows: 1 }), TypeError);
  const rig = new Atmosphere(root, { shadows: true, center: [120, 0, -5], size: [4, 4, 4] });
  const sun = root.children.find((light) => light.isDirectionalLight);
  assert.equal(sun.castShadow, true);
  assert.equal(sun.target.parent, root);
  assert.deepEqual(sun.target.position.toArray(), [120, 0, -5]);
  assert.ok(sun.shadow.camera.right >= Math.sqrt(12));
  rig.update(10, 21);
  assert.ok(sun.position.distanceTo(sun.target.position) < sun.shadow.camera.far);
  rig.dispose();
  assert.equal(root.children.length, 0);
});
