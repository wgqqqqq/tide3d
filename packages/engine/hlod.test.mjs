import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test from 'node:test';
import { readFile } from 'node:fs/promises';
import * as T from '../../target/tide3d-three/index.js';
import { initSync, Simulation } from '../../target/tide3d-three/backend.js';
import { WorldPartition } from './partition.js';

const sdk = new URL('../../target/tide3d-three/', import.meta.url);
const hook = registerHooks({
  resolve(name, context, next) {
    if (name !== '@tide3d/three') return next(name, context);
    return { url: new URL('index.js', sdk).href, shortCircuit: true };
  },
});
const { StaticCluster } = await import('./hlod.js');
hook.deregister();
initSync({ module: await readFile(new URL('backend_bg.wasm', sdk)) });
globalThis.__tideHost = { createSimulation: () => new Simulation() };

function observe(resource) {
  let count = 0;
  resource.addEventListener('dispose', () => count++);
  return () => count;
}

test('near scatter preserves local transforms and releases only its own batch', () => {
  const root = new T.Group();
  root.position.set(40, 2, -14);
  root.rotation.y = 0.3;
  const g = new T.BoxGeometry(1, 1, 1, 2, 2, 2);
  const m = new T.MeshStandardMaterial();
  const disposed = [observe(g), observe(m)];
  const parts = [1, 2].map((x) => {
    const mesh = new T.Mesh(g, m);
    mesh.position.set(x, 1, -1);
    mesh.rotation.y = x * 0.4;
    mesh.scale.set(1, x, 1);
    mesh.castShadow = true;
    return mesh;
  });
  const cluster = new StaticCluster(root).add(...parts).build();
  assert.deepEqual(cluster.snapshot(), {
    detail: 'near',
    parts: 2,
    triangles: 96,
    sourceTriangles: 96,
    drawables: 1,
  });
  assert.equal(root.children.length, 1);
  const [batch] = root.children;
  assert(batch.isInstancedMesh && batch.castShadow);
  const disposedBatch = observe(batch);
  for (const [i, mesh] of parts.entries()) {
    const matrix = new T.Matrix4();
    batch.getMatrixAt(i, matrix);
    assert.deepEqual(matrix.elements, mesh.matrix.elements.map(Math.fround));
  }
  cluster.dispose();
  cluster.dispose();
  assert.equal(disposedBatch(), 1);
  assert.equal(root.children.length, 0);
  assert.deepEqual(
    disposed.map((n) => n()),
    [0, 0],
  );
  assert.throws(() => cluster.snapshot());
});

test('Wasm proxy reduces geometry, bakes reflected local space and drops private inputs', () => {
  const root = new T.Group();
  root.position.set(40, 2, -14);
  root.rotation.y = 0.3;
  const cluster = new StaticCluster(root, { minSize: 0.4 });
  const g = cluster.own(new T.BoxGeometry(3, 2, 4, 2, 2, 2).translate(0.4, 0.6, 0.9));
  const m = cluster.own(new T.MeshStandardMaterial({ color: 0x2266aa }));
  const released = [observe(g), observe(m)];
  const hero = new T.Mesh(g, m);
  hero.position.set(4, 3, -1);
  hero.scale.set(-0.7, 2, 1);
  hero.rotation.set(0.23, 0.45, 0.12);
  hero.castShadow = true;
  const wire = new T.Mesh(g, m);
  wire.scale.set(0.01, 0.01, 12);
  hero.updateMatrix();
  g.computeBoundingBox();
  const expected = g.boundingBox.clone().applyMatrix4(hero.matrix);
  cluster.add(hero, wire).build('far');
  assert.deepEqual(cluster.snapshot(), {
    detail: 'far',
    parts: 2,
    triangles: 12,
    sourceTriangles: 96,
    drawables: 1,
  });
  assert.deepEqual(
    released.map((n) => n()),
    [1, 1],
  );
  assert.equal(root.children.length, 1);
  const [proxy] = root.children;
  assert.equal(proxy.castShadow, true);
  assert.equal(proxy.isInstancedMesh, true);
  assert.equal(proxy.count, 1);
  proxy.computeBoundingBox();
  assert(proxy.boundingBox.min.distanceTo(expected.min) < 1e-5);
  assert(proxy.boundingBox.max.distanceTo(expected.max) < 1e-5);
  const pose = new T.Matrix4();
  proxy.getMatrixAt(0, pose);
  assert(pose.determinant() > 0);
  const tint = new T.Vector3(m.color.r, m.color.g, m.color.b);
  const color = new T.Vector3().fromBufferAttribute(proxy.instanceColor, 0);
  assert(color.distanceTo(tint) < 1e-6);
  const proxyReleased = [observe(proxy), observe(proxy.geometry), observe(proxy.material)];
  cluster.dispose();
  cluster.dispose();
  assert.equal(root.children.length, 0);
  assert.deepEqual(
    proxyReleased.map((n) => n()),
    [1, 1, 1],
  );
  assert.deepEqual(
    released.map((n) => n()),
    [1, 1],
  );
});

test('twenty round trips mount one representation per occupied cell without retaining private assets', () => {
  const root = new T.Group();
  const common = new T.MeshStandardMaterial();
  const shared = observe(common);
  let inputs = 0,
    releases = 0;
  const grid = new WorldPartition({
    items: [-5, 5, 15].map((x) => ({ x, z: 0 })),
    cellSize: 10,
    mount({ items, detail }) {
      const cluster = new StaticCluster(root);
      for (const { x } of items) {
        const g = cluster.own(new T.BoxGeometry(1, 1, 1, 2, 2, 2));
        inputs++;
        g.addEventListener('dispose', () => releases++);
        const mesh = new T.Mesh(g, common);
        mesh.position.x = x;
        cluster.add(mesh);
      }
      return cluster.build(detail);
    },
  });
  for (let i = 0; i < 20; i++) {
    for (const x of [-5, 5, 15, 5, -5]) {
      grid.update([x, 0]);
      assert.equal(inputs - releases, 1);
      assert.equal(root.children.length, x === 5 ? 3 : 2);
    }
  }
  grid.update([5, 0], { near: -1, far: 2 });
  assert.equal(inputs, releases);
  assert.equal(root.children.length, 3);
  grid.dispose();
  grid.dispose();
  assert.equal(root.children.length, 0);
  assert.equal(grid.stats.retired, grid.stats.loaded);
  assert.equal(shared(), 0);
});

test('builders reject unsupported materials and protect ownership on errors', () => {
  const scene = new T.Scene();
  const m = new T.MeshStandardMaterial();
  for (const invalid of [
    new T.MeshPhysicalMaterial(),
    new T.MeshStandardMaterial({ normalMap: new T.Texture() }),
    new T.MeshStandardMaterial({ transparent: true }),
  ]) {
    assert.throws(() =>
      new StaticCluster(scene).add(new T.Mesh(new T.BoxGeometry(), invalid)).build('far'),
    );
  }
  assert.throws(() =>
    new StaticCluster(scene).add(new T.Mesh(new T.PlaneGeometry(), m)).build('far'),
  );
  const source = new T.BoxGeometry();
  const one = new StaticCluster(scene),
    two = new StaticCluster(scene);
  one.own(source);
  assert.throws(() => two.own(source));
  one.dispose();
  two.own(source);
  two.dispose();
  let first = 0,
    second = 0;
  const built = new StaticCluster(scene);
  built.own({
    dispose() {
      first++;
      throw Error('synthetic disposal failure');
    },
  });
  built.own({
    dispose() {
      second++;
    },
  });
  assert.throws(() => built.add(new T.Mesh(new T.BoxGeometry(), m)).build('far'));
  built.dispose();
  assert.deepEqual([first, second], [1, 1]);
  assert.equal(scene.children.length, 0);
});

test('rejects custom shading and instanced geometry before replacing their silhouettes', () => {
  const root = new T.Group();
  const m = new T.MeshStandardMaterial();
  m.onBeforeCompile = () => {};
  assert.throws(() => new StaticCluster(root).add(new T.Mesh(new T.BoxGeometry(), m)));
  const geometry = new T.InstancedBufferGeometry();
  geometry.setAttribute('position', new T.BoxGeometry().attributes.position);
  assert.throws(() =>
    new StaticCluster(root).add(new T.Mesh(geometry, new T.MeshStandardMaterial())),
  );
  assert.equal(root.children.length, 0);
});

test('one failing removed listener does not strand a near batch, singleton or private asset', () => {
  const root = new T.Group();
  const cluster = new StaticCluster(root);
  const g = cluster.own(new T.BoxGeometry());
  const m = new T.MeshStandardMaterial();
  const single = new T.Mesh(g, new T.MeshBasicMaterial());
  cluster.add(new T.Mesh(g, m), new T.Mesh(g, m), single).build();
  const [batch] = root.children;
  const cleanup = [observe(batch), observe(g)];
  batch.addEventListener('removed', () => {
    throw Error('synthetic listener failure');
  });
  assert.throws(() => cluster.dispose(), AggregateError);
  cluster.dispose();
  assert.deepEqual(
    cleanup.map((n) => n()),
    [1, 1],
  );
  assert.equal(root.children.length, 0);
});

test('Rust scatter snapshots compatible tints, keeps unrelated draw states and owns its palette', () => {
  const root = new T.Group();
  const geometry = new T.BoxGeometry();
  const red = new T.MeshStandardMaterial({ color: 0xf54c19 });
  const blue = new T.MeshStandardMaterial({ color: 0x1234ab });
  const original = observe(red);
  const a = new T.Mesh(geometry, red);
  const b = new T.Mesh(geometry, blue);
  b.position.set(1, 3, 4);
  b.rotation.set(0.34, -0.65, 1.2);
  b.scale.set(2, 3, 1);
  const unmatched = [
    new T.Mesh(geometry, new T.MeshStandardMaterial({ roughness: 0.1 })),
    new T.Mesh(geometry, new T.MeshBasicMaterial()),
    new T.Mesh(geometry, blue),
    new T.Mesh(geometry, red),
    new T.Mesh(geometry, new T.MeshStandardMaterial({ emissive: 0x00ff00 })),
    new T.Mesh(geometry, new T.MeshStandardMaterial({ color: new T.Color(0.2, 0.4, 0.8) })),
  ];
  unmatched[2].position.x = 100;
  unmatched[3].castShadow = true;
  const cluster = new StaticCluster(root, { bakeColors: true }).add(a, b, ...unmatched).build();
  const [batch, ...singles] = root.children;
  assert.deepEqual(singles, unmatched);
  assert.equal(batch.count, 2);
  const released = observe(batch.material);
  assert.equal(batch.material.color.getHex(), 0xffffff);
  const tint = new T.Color(),
    matrix = new T.Matrix4();
  for (const [index, mesh] of [a, b].entries()) {
    batch.getColorAt(index, tint);
    batch.getMatrixAt(index, matrix);
    mesh.updateMatrix();
    assert.deepEqual(tint.toArray(), mesh.material.color.toArray().map(Math.fround));
    assert.deepEqual(matrix.elements, mesh.matrix.elements.map(Math.fround));
  }
  cluster.dispose();
  cluster.dispose();
  assert.equal(released(), 1);
  assert.equal(original(), 0);
  assert.equal(root.children.length, 0);
});
