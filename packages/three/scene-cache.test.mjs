// Exercise the source renderer with the bridge's two different image lifetimes.
// Check actual host calls and payloads independently of renderer.info.
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { resolve } from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';

const core = pathToFileURL(
  resolve(process.env.THREE_DIR || '../three.js', 'build/three.core.js'),
).href;
registerHooks({
  resolve(name, ctx, next) {
    if (name === './three.core.js') return { shortCircuit: true, url: core };
    if (name === './backend.js')
      return {
        shortCircuit: true,
        url: new URL('../../tools/three/native/binding.js', import.meta.url).href,
      };
    return next(name, ctx);
  },
});
const T = await import('./index.js');
const image = () => new T.DataTexture(new Uint8Array([9, 23, 41, 255]), 1, 1);
const scene = (material) => new T.Scene().add(new T.Mesh(new T.PlaneGeometry(), material));

function bridge() {
  const batches = new Map(), surfaces = new Set(), calls = [];
  let bytes = 0;
  function count(name, ...arrays) {
    calls.push(name);
    for (const a of arrays) bytes += a.byteLength ?? a.length * 4;
  }
  const backend = {
    upload(id, vertices, indices, width, height, data, base) {
      count('upload', vertices, indices, data);
      const resident = new Set(batches.values());
      if (width) {
        assert.ok(base && !resident.has(base), 'replaced a live image revision');
        assert.equal(data.length, width * height * 4);
      } else if (base) assert.ok(resident.has(base), 'expired base image');
      batches.set(id, base);
    },
    remove(id) {
      count('remove');
      assert.ok(batches.delete(id), 'unknown or double-released batch');
    },
    pbr_image(id, width, height, pixels) {
      count(width ? 'acquire' : 'release', pixels);
      if (width) {
        assert.ok(id && !surfaces.has(id));
        assert.equal(pixels.length, width * height * 4);
        surfaces.add(id);
      } else assert.ok(surfaces.delete(id), 'unknown or double-released surface image');
    },
    pbr_ao(id, roughness, metalness, normal, params, emission, ao) {
      count('bind', params);
      assert.ok(batches.has(id));
      for (const ref of [roughness, metalness, normal, emission, ao])
        if (ref) assert.ok(surfaces.has(ref), 'expired surface image');
    },
    pbr_maps(id, ...args) {
      backend.pbr_ao(id, ...args);
    },
    mip_base(id, width, height, flags, data) {
      assert.equal(batches.get(id), 0);
      count(flags & 128 ? 'chain' : 'single', data);
    },
    sync(id, slot, parent, matrices, colors) {
      assert.ok(batches.has(id));
      count('sync', parent, matrices, colors);
      return 0;
    },
    render(width, height, view, palette) {
      count('render', view, palette);
      return true;
    },
    adapter: () => 'mock',
    path: () => 'Direct',
    instances: () => batches.size,
    draws: () => batches.size,
    dispatches: () => 0,
    free() {
      assert.equal(batches.size + surfaces.size, 0);
    },
  };
  return { backend, batches, surfaces, calls, bytes: () => bytes };
}

async function fixture(host = bridge()) {
  globalThis.__tideHost = { native: true, init() {}, connect: () => host.backend };
  const renderer = new T.WebGLRenderer({ canvas: { width: 64, height: 48 } });
  await renderer.ready;
  const camera = new T.PerspectiveCamera(60, 4 / 3, 0.1, 100);
  camera.position.z = 4;
  function draw(root) {
    const start = host.calls.length, bytes = host.bytes();
    renderer.render(root, camera);
    const info = renderer.info.tide;
    assert.equal(info.transferCalls, host.calls.length - start);
    assert.equal(info.transferBytes, host.bytes() - bytes);
    return info;
  }
  return { ...host, camera, draw, renderer };
}

test('32 scene switches hand off two shared image revisions before retiring old geometry', async () => {
  const { draw, renderer, camera, calls, batches, surfaces } = await fixture();
  const base = image(), orm = image();
  const make = (map, data) =>
    scene(new T.MeshStandardMaterial({ map, roughnessMap: data, metalnessMap: data, aoMap: data }));
  const a = make(base, orm), b = make(base.clone(), orm.clone());
  const first = draw(a);
  assert.deepEqual([first.textureUploads, first.textureBytes], [2, 8]);
  assert.deepEqual(calls, ['upload', 'acquire', 'bind', 'sync', 'render']);
  const [baseId] = batches.values(), [surfaceId] = surfaces;
  for (let i = 0; i < 32; i++) {
    const [next, last] = i % 2 ? [a, b] : [b, a];
    assert.equal(draw(next).textureUploads, 0);
    assert.deepEqual([...batches.values()], [baseId]);
    assert.deepEqual([...surfaces], [surfaceId]);
    assert.equal(last.children[0].material.map._listeners.dispose.length, 0);
    assert.equal(next.children[0].material.roughnessMap._listeners.dispose.length, 1);
  }
  assert.equal(calls.filter((name) => name === 'acquire').length, 1);
  calls.length = 0;
  for (let i = 0; i < 32; i++) {
    draw(a);
    camera.position.z += 0.01;
    draw(a);
  }
  assert.deepEqual(calls, Array(64).fill('render'));
  a.children[0].material.aoMapIntensity = 0.25;
  assert.equal(draw(a).geometryUploads, 0);
  assert.deepEqual(calls.slice(-2), ['bind', 'render']);
  base.needsUpdate = orm.needsUpdate = true;
  assert.equal(draw(a).textureUploads, 2);
  assert.ok(![...batches.values()].includes(baseId));
  assert.ok(!surfaces.has(surfaceId));
  draw(new T.Scene());
  assert.equal(batches.size + surfaces.size, 0);
  renderer.dispose();
});

test('a shared revision is replaced once and stale disposals cannot affect a reopened renderer', async () => {
  const host = bridge(), base = image(), orm = image();
  const make = () => new T.MeshStandardMaterial({ map: base, roughnessMap: orm, metalnessMap: orm });
  const a = make(), b = make(), root = scene(a);
  root.add(new T.Mesh(new T.BoxGeometry(), b));
  const first = await fixture(host);
  assert.equal(first.draw(root).textureUploads, 2);
  assert.equal(new Set(host.batches.values()).size, 1);
  const old = [...base._listeners.dispose, ...orm._listeners.dispose];
  base.needsUpdate = orm.needsUpdate = true;
  assert.equal(first.draw(root).textureUploads, 2);
  assert.equal(host.surfaces.size, 1);
  assert.equal(new Set(host.batches.values()).size, 1);
  a.roughnessMap = null;
  first.draw(root);
  b.dispose();
  assert.equal(host.surfaces.size, 1);
  first.renderer.dispose();
  first.renderer.dispose();
  for (const t of [base, orm]) assert.equal(t._listeners.dispose.length, 0);
  const second = await fixture(host);
  assert.equal(second.draw(root).textureUploads, 2);
  old.forEach((fn) => fn());
  assert.equal(second.draw(root).transferCalls, 1);
  orm.dispose();
  assert.equal(host.batches.size + host.surfaces.size, 0);
  assert.equal(second.draw(root).textureUploads, 2);
  second.renderer.dispose();
});

test('compile warms nearest and manual mip bindings without a second upload on first render', async () => {
  const { renderer, camera, draw, calls } = await fixture();
  const map = image(), root = scene(new T.MeshBasicMaterial({ map }));
  for (const kind of ['single', 'chain']) {
    if (kind === 'chain') {
      map.mipmaps = [map.image];
      map.minFilter = T.LinearMipmapLinearFilter;
    }
    calls.length = 0;
    renderer.compile(root, camera);
    assert.deepEqual(calls, ['upload', kind, 'sync']);
    assert.equal(draw(root).textureUploads, 0);
    assert.deepEqual(calls, ['upload', kind, 'sync', 'render']);
    map.needsUpdate = true;
    assert.equal(draw(root).textureBytes, 4);
  }
  renderer.dispose();
});

test('failed initial uploads leave no phantom handles and retry the same inputs', async () => {
  const { renderer, backend, draw, batches, surfaces } = await fixture();
  const map = image(), root = scene(new T.MeshBasicMaterial({ map }));
  for (const step of ['upload', 'mip_base', 'pbr_maps']) {
    if (step === 'pbr_maps') root.children[0].material = new T.MeshStandardMaterial({ roughnessMap: map });
    const actual = backend[step];
    backend[step] = () => { throw Error('test failure'); };
    assert.throws(() => draw(root), /test failure/);
    assert.equal(batches.size + surfaces.size, 0);
    assert.equal(map._listeners.dispose.length, 0);
    backend[step] = actual;
    assert.equal(draw(root).textureUploads, 1);
    map.dispose();
  }
  renderer.dispose();
});
