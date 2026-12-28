import assert from 'node:assert/strict';
import test from 'node:test';
import * as T from '../../target/tide3d-three/index.js';
import { SceneSync } from '../../target/tide3d-three/scene.js';
import { DetailLevels } from './detail.js';

const small = () => new T.IcosahedronGeometry(1, 0);
const full = () => new T.IcosahedronGeometry(1, 1);
const top = () => new T.OrthographicCamera(-5, 5, 5, -5, 0.1, 100);
const zoom = (camera, value) => {
  camera.zoom = value;
  camera.updateProjectionMatrix();
  return camera;
};

test('orthographic selection uses zoom and two-way hysteresis, independently of distance', () => {
  const camera = top();
  const coarse = small();
  const original = full();
  const mesh = new T.Mesh(original);
  const detail = new DetailLevels({ hysteresis: 0.1 }).add(mesh, coarse, { size: 2, below: 0.2 });
  detail.update(camera);
  assert.equal(mesh.geometry, original);
  camera.position.z = 50;
  detail.update(zoom(camera, 0.95));
  assert.equal(mesh.geometry, original);
  detail.update(zoom(camera, 0.88));
  assert.equal(mesh.geometry, coarse);
  detail.update(zoom(camera, 1.05));
  assert.deepEqual(detail.snapshot(), {
    objects: 1,
    high: 0,
    low: 1,
    switches: 1,
    fullTriangles: 80,
    selectedTriangles: 20,
  });
  detail.update(zoom(camera, 1.12));
  assert.equal(mesh.geometry, original);
  assert.equal(detail.snapshot().switches, 2);
  detail.dispose();
});

test('perspective uses camera depth, nested transforms and the largest absolute scale', () => {
  const camera = new T.PerspectiveCamera(90, 1, 0.1, 100);
  const rig = new T.Group().add(camera);
  rig.rotation.y = Math.PI / 2;
  const mesh = new T.Mesh(full());
  const parent = new T.Group().add(mesh);
  parent.position.set(-9, 0, -9);
  const detail = new DetailLevels().add(mesh, small(), { size: 2 });
  detail.update(camera);
  // Depth 9 gives ~11% coverage, though Euclidean distance exceeds 12.
  assert.equal(detail.snapshot().high, 1);
  rig.position.x = 4;
  detail.update(camera);
  assert.equal(detail.snapshot().low, 1);
  parent.scale.set(-2, 1, 1);
  detail.update(camera);
  assert.equal(detail.snapshot().high, 1);
  detail.update(zoom(camera, 0.4));
  assert.equal(detail.snapshot().low, 1);
  rig.position.x = -8;
  detail.update(camera);
  assert.equal(detail.snapshot().high, 1);
  detail.dispose();
});

test('a static prefab retains identity, material and shared resources across selection and disposal', () => {
  const camera = top();
  const coarse = small(),
    original = full();
  let disposals = 0;
  for (const shape of [coarse, original]) shape.addEventListener('dispose', () => disposals++);
  const material = new T.MeshStandardMaterial();
  const first = new T.Mesh(original, material);
  const second = first.clone();
  const trunk = new T.Mesh(new T.BoxGeometry());
  const tree = new T.Group().add(first, second, trunk);
  const sibling = tree.clone();
  const map = new Map([[original, coarse]]);
  const detail = new DetailLevels().add(tree, map, { size: 3, below: 0.12 });
  tree.scale.setScalar(0.7);
  tree.visible = false;
  detail.update(zoom(camera, 0.46));
  assert.equal(tree.visible, false);
  assert.equal(tree.children[0], first);
  assert.equal(first.material, material);
  assert.equal(first.geometry, coarse);
  assert.equal(second.geometry, coarse);
  assert.equal(sibling.children[0].geometry, original);
  assert.equal(trunk.geometry, sibling.children[2].geometry);
  assert.equal(detail.snapshot().selectedTriangles, 40);
  const edited = new T.SphereGeometry();
  first.geometry = edited;
  detail.update(zoom(camera, 1));
  assert.equal(first.geometry, edited);
  assert.equal(second.geometry, original);
  assert.equal(detail.snapshot().objects, 0);
  const newDetail = new DetailLevels().add(second, coarse, { size: 1 });
  newDetail.update(zoom(camera, 0.4));
  assert.equal(second.geometry, coarse);
  newDetail.dispose();
  newDetail.dispose();
  assert.equal(second.geometry, original);
  assert.equal(disposals, 0);
  assert.throws(() => newDetail.update(camera), /disposed/);
});

test('static detail rejects ambiguous writers and invalid geometry without partially claiming a tree', () => {
  const hi = full(),
    lo = small();
  const a = new T.Mesh(hi),
    b = new T.Mesh(hi);
  const group = new T.Group().add(a, b);
  const map = new Map([[hi, lo]]);
  const detail = new DetailLevels();
  const options = { size: 1 };
  assert.throws(() => new DetailLevels({ hysteresis: 1 }), RangeError);
  assert.throws(() => detail.add(a, lo, { size: 0 }), RangeError);
  assert.throws(() => detail.add(a, hi, options), RangeError);
  assert.throws(() => detail.add(new T.SkinnedMesh(hi), lo, options), /static/);
  assert.throws(() => detail.add(new T.InstancedMesh(hi, a.material, 2), lo, options), /static/);
  detail.add(b, lo, options);
  assert.throws(() => new DetailLevels().add(group, map, options), /already/);
  detail.add(a, lo, options);
  assert.equal(detail.remove(a), true);
  assert.equal(detail.remove(a), false);
  detail.dispose();
  const replacement = new DetailLevels().add(group, map, options);
  assert.equal(replacement.snapshot().objects, 1);
  replacement.dispose();
});

test('the renderer sees one shared mesh batch per tier with fewer triangles after zooming out', () => {
  const scene = new T.Scene();
  const camera = top();
  camera.position.z = 5;
  const detail = new DetailLevels();
  const template = new T.Mesh(full(), new T.MeshBasicMaterial());
  const simple = small();
  for (const x of [-2, 0, 2]) {
    const mesh = template.clone();
    mesh.position.x = x;
    scene.add(mesh);
    detail.add(mesh, simple, { size: 2, below: 0.15 });
  }
  const sync = new SceneSync(),
    batches = new Set();
  const backend = {
    upload: (id) => batches.add(id),
    remove: (id) => batches.delete(id),
    sync: (id, slot, world, transforms) => transforms.byteLength,
    instances: () => 0,
    draws: () => batches.size,
    dispatches: () => 0,
    path: () => 'Test',
    adapter: () => 'Test',
    render: () => true,
  };
  const info = { render: { frame: 0 } };
  for (const [factor, count] of [
    [1, 240],
    [0.46, 60],
    [0.46, 60],
    [1, 240],
  ]) {
    detail.update(zoom(camera, factor));
    sync.draw(backend, scene, camera, 800, 500, 0, info, { enabled: false });
    assert.equal(info.render.calls, 1);
    assert.equal(info.render.triangles, count);
    assert.equal(detail.snapshot().selectedTriangles, count);
  }
  assert.equal(detail.snapshot().switches, 6);
  detail.dispose();
});

// TIDE_DETAIL_GPU=1 node --test packages/engine/detail.test.mjs
// Check actual indexed calls and a readback, independently of snapshot().
if (process.env.TIDE_DETAIL_GPU === '1')
  test('WebGPU uses the selected triangles and keeps the shared instance batch', async () => {
    const { launch } = await import('../../tools/compare/browser.mjs');
    const { readFile, readdir } = await import('node:fs/promises');
    const sdk = new URL('../../target/tide3d-three/', import.meta.url);
    const files = new Map([
      ['/', '<!doctype html><body></body>'],
      ['/detail.js', await readFile(new URL('./detail.js', import.meta.url))],
    ]);
    for (const name of await readdir(sdk)) {
      if (name.endsWith('.js') || name.endsWith('.wasm'))
        files.set('/' + name, await readFile(new URL(name, sdk)));
    }
    const browser = await launch();
    try {
      const page = await browser.newPage({ viewport: { width: 800, height: 500 } });
      const base = 'http://127.0.0.1:8023';
      await page.route('**/*', (route) => {
        const { origin, pathname } = new URL(route.request().url());
        if (origin !== base || !files.has(pathname)) return route.abort();
        const script = pathname.endsWith('.wasm') ? 'application/wasm' : 'text/javascript';
        return route.fulfill({
          contentType: pathname === '/' ? 'text/html' : script,
          body: files.get(pathname),
        });
      });
      await page.goto(base);
      const captures = await page.evaluate(async () => {
        const T = await import('/index.js');
        const { DetailLevels } = await import('/detail.js');
        const renderer = new T.WebGLRenderer();
        renderer.setSize(800, 500);
        await renderer.ready;
        const camera = new T.OrthographicCamera(-8, 8, 5, -5, 0.1, 100);
        camera.position.z = 6;
        const scene = new T.Scene();
        const template = new T.Mesh(
          new T.IcosahedronGeometry(1, 1),
          new T.MeshBasicMaterial({ color: 0x75fc43 }),
        );
        const simple = new T.IcosahedronGeometry(1.1, 0);
        const detail = new DetailLevels();
        let draws = 0,
          triangles = 0;
        const prototype = GPURenderPassEncoder.prototype;
        const drawIndexed = prototype.drawIndexed;
        prototype.drawIndexed = function (...args) {
          draws++;
          triangles += (args[0] * (args[1] ?? 1)) / 3;
          return drawIndexed.apply(this, args);
        };
        for (const x of [-3, 0, 3]) {
          const mesh = template.clone();
          mesh.position.x = x;
          scene.add(mesh);
          detail.add(mesh, simple, { size: 2, below: 0.15 });
        }
        const copy = document.createElement('canvas');
        copy.width = 800;
        copy.height = 500;
        const ctx = copy.getContext('2d');
        const frames = [];
        for (const zoom of [1, 0.46, 0.46, 1]) {
          draws = triangles = 0;
          camera.zoom = zoom;
          camera.updateProjectionMatrix();
          detail.update(camera);
          renderer.render(scene, camera);
          ctx.drawImage(renderer.domElement, 0, 0);
          const rgb = ctx.getImageData(400, 250, 1, 1).data;
          frames.push([draws, triangles, rgb[1] > rgb[0] && rgb[1] > 150]);
        }
        detail.dispose();
        renderer.dispose();
        prototype.drawIndexed = drawIndexed;
        return frames;
      });
      assert.deepEqual(captures, [
        [1, 240, true],
        [1, 60, true],
        [1, 60, true],
        [1, 240, true],
      ]);
    } finally {
      await browser.close();
    }
  });
