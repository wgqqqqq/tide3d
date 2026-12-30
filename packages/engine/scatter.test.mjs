import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test from 'node:test';
import * as T from '../../target/tide3d-three/index.js';

const sdk = new URL('../../target/tide3d-three/', import.meta.url);
const hook = registerHooks({
  resolve(name, context, next) {
    if (name !== '@tide3d/three') return next(name, context);
    return { url: new URL('index.js', sdk).href, shortCircuit: true };
  },
});
const { StaticScatter } = await import('./scatter.js');
const { Levels } = await import('./levels.js');
hook.deregister();

test('shared geometry and material split by cell and render flags, retaining local matrices', () => {
  const root = new T.Group();
  root.position.set(40, 0, 14);
  root.rotation.z = 0.5;
  const template = new T.Mesh(new T.BoxGeometry(), new T.MeshStandardMaterial());
  const scatter = new StaticScatter(root, { cellSize: 10 });
  const objects = [-8, -7, 0, 2, 1, 3].map((x, i) => {
    const mesh = template.clone();
    scatter.add(mesh);
    mesh.position.set(x, i, -1);
    mesh.rotation.y = i * 0.45;
    mesh.scale.set(1, i + 1, 1);
    if (i > 3) {
      mesh.layers.set(1);
      mesh.castShadow = true;
      mesh.renderOrder = 5;
    }
    return mesh;
  });
  const otherGeometry = new T.Mesh(template.geometry.clone(), template.material);
  const otherMaterial = new T.Mesh(template.geometry, template.material.clone());
  scatter.add(otherGeometry, otherMaterial).build();
  assert.deepEqual(scatter.snapshot(), {
    objects: 8,
    cells: 2,
    batches: 3,
    instances: 6,
    singles: 2,
    drawables: 5,
  });
  assert.deepEqual(root.children.slice(3), [otherGeometry, otherMaterial]);
  const matrix = new T.Matrix4();
  objects.forEach((mesh, i) => {
    const batch = root.children[Math.floor(i / 2)];
    assert.ok(batch.isInstancedMesh);
    assert.equal(batch.count, 2);
    assert.equal(batch.castShadow, mesh.castShadow);
    assert.equal(batch.renderOrder, mesh.renderOrder);
    assert.equal(batch.layers.mask, mesh.layers.mask);
    assert.equal(batch.material, mesh.material);
    assert.equal(batch.geometry, mesh.geometry);
    batch.getMatrixAt(i % 2, matrix);
    assert.deepEqual(matrix.elements, mesh.matrix.elements.map(Math.fround));
    assert.ok(batch.boundingSphere.containsPoint(mesh.position));
    assert.equal(mesh.parent, null);
  });
  assert.throws(() => scatter.build(), /already/);
  assert.throws(() => scatter.add(template), /already/);
  scatter.dispose();
  assert.equal(root.children.length, 0);
});

test('unsafe decorations stay ordinary nodes even with matching geometry and material', () => {
  const root = new T.Group(),
    template = new T.Mesh(new T.BoxGeometry());
  const scatter = new StaticScatter(root);
  const originals = [];
  for (const edit of [
    (m) => (m.material = [m.material]),
    (m) => (m.material = new T.MeshBasicMaterial({ transparent: true })),
    (m) => (m.material.onBeforeCompile = () => {}),
    (m) => (m.material.onBeforeRender = () => {}),
    (m) => (m.onAfterRender = () => {}),
    (m) => (m.onBeforeShadow = () => {}),
    (m) => (m.visible = false),
    (m) => m.add(new T.Group()),
    (m) => (m.scale.z = -1),
    (m) => (m.matrixAutoUpdate = false),
    (m) => (m.geometry.morphAttributes.position = [m.geometry.attributes.position]),
  ]) {
    const pair = [0, 1].map(() => template.clone());
    pair[0].geometry = template.geometry.clone();
    pair[0].material = template.material.clone();
    edit(pair[0]);
    pair[1].geometry = pair[0].geometry;
    pair[1].material = pair[0].material;
    originals.push(...pair);
  }
  for (let i = 0; i < 2; i++) {
    originals.push(new T.SkinnedMesh(template.geometry, template.material));
    originals.push(new T.InstancedMesh(template.geometry, template.material, 2));
  }
  scatter.add(...originals).build();
  assert.equal(scatter.snapshot().singles, originals.length);
  assert.deepEqual(
    root.children.map((m) => m.id),
    originals.map((m) => m.id),
  );
  scatter.dispose();
});

test('reject invalid input before mounting or moving an existing object', () => {
  const group = new T.Group(),
    other = new T.Group(),
    mesh = new T.Mesh();
  assert.throws(() => new StaticScatter(group, { cellSize: 0 }), RangeError);
  const scatter = new StaticScatter(group);
  assert.throws(() => scatter.add(other), TypeError);
  const parent = new T.Mesh().add(group);
  assert.throws(() => scatter.add(parent), /ancestor/);
  scatter.add(mesh);
  other.add(mesh);
  assert.throws(() => scatter.build(), /unattached/);
  assert.equal(mesh.parent, other);
  assert.equal(group.children.length, 0);
  scatter.dispose();
  assert.throws(() => scatter.add(mesh), /disposed/);
});

test('leaving a level releases only the generated instance buffer, once', () => {
  const levels = new Levels({ scene: new T.Scene() });
  const template = new T.Mesh(new T.BoxGeometry());
  const borrowed = new T.InstancedMesh(template.geometry, template.material, 3);
  let disposals = 0,
    scatter;
  for (const asset of [template.material, template.geometry, borrowed])
    asset.addEventListener('dispose', () => assert.fail('disposed a borrowed resource'));
  levels.add('isle', (level) => {
    scatter = level.own(new StaticScatter(level.root));
    scatter.add(template.clone(), template.clone(), borrowed).build();
    level.root.children[0].addEventListener('dispose', () => disposals++);
  });
  levels.go('isle');
  levels.clear();
  scatter.dispose();
  assert.equal(disposals, 1);
  assert.equal(scatter.snapshot().objects, 0);
  assert.equal(borrowed.parent, null);
});

// TIDE_SCATTER_GPU=1 node --test packages/engine/scatter.test.mjs
if (process.env.TIDE_SCATTER_GPU === '1')
  test('WebGPU readback matches ordinary meshes and uses an instanced indexed draw', async () => {
    const { launch } = await import('../../tools/compare/browser.mjs');
    const { serve } = await import('../../tools/three/serve.mjs');
    const { fileURLToPath } = await import('node:url');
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
      for (const name of ['scatter.js', 'resource.js']) {
        await page.route(host.url + name, (route) =>
          route.fulfill({
            path: fileURLToPath(new URL(name, import.meta.url)),
            contentType: 'text/javascript',
          }),
        );
      }
      await page.goto(host.url);
      const report = await page.evaluate(async () => {
        const T = await import('@tide3d/three');
        const { StaticScatter } = await import('/scatter.js');
        const renderer = new T.WebGLRenderer();
        renderer.setSize(320, 180);
        await renderer.ready;
        const scene = new T.Scene(),
          root = new T.Group();
        root.position.set(0.25, 0.5, 0);
        scene.add(root, new T.HemisphereLight(0xfff7ee, 0xc4dafc, 2));
        const camera = new T.OrthographicCamera(-8, 8, 4.5, -4.5, 0.1, 100);
        camera.position.z = 6;
        const template = new T.Mesh(
          new T.IcosahedronGeometry(1, 0),
          new T.MeshStandardMaterial({ color: 0x47dc58 }),
        );
        const rocks = [-3, 0, 3].map((x, i) => {
          const m = template.clone();
          m.position.x = x;
          m.rotation.y = i * 0.5;
          m.scale.set(0.9, 1 + i / 2, 1);
          return m;
        });
        const copy = document.createElement('canvas');
        copy.width = 320;
        copy.height = 180;
        const ctx = copy.getContext('2d');
        function capture() {
          renderer.render(scene, camera);
          ctx.drawImage(renderer.domElement, 0, 0);
          return ctx.getImageData(0, 0, 320, 180).data;
        }
        root.add(...rocks);
        const plain = capture();
        root.clear();
        const scatter = new StaticScatter(root).add(...rocks).build();
        const draws = [];
        const proto = GPURenderPassEncoder.prototype;
        const original = proto.drawIndexed;
        proto.drawIndexed = function (...args) {
          draws.push([args[0], args[1]]);
          return original.apply(this, args);
        };
        const packed = capture();
        proto.drawIndexed = original;
        const mismatch = packed.reduce((n, v, i) => n + (v !== plain[i]), 0);
        const green = packed.filter((v, i) => i % 4 === 1 && v > packed[i - 1] && v > 100).length;
        scatter.dispose();
        renderer.dispose();
        return { draws, mismatch, green };
      });
      assert.deepEqual(report.draws, [[60, 3]]);
      assert.ok(report.green > 1000);
      assert.equal(report.mismatch, 0);
    } finally {
      host.close();
      await browser.close();
    }
  });
