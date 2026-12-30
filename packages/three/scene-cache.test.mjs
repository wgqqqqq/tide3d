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
  const active = new Map();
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
      active.delete(id);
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
      if (matrices.length)
        active.set(id, { slot, parent: [...parent], matrices: [...matrices], colors: [...colors] });
      else active.delete(id);
      return (matrices.length / 16) * 68;
    },
    render(width, height, view, palette) {
      count('render', view, palette);
      return true;
    },
    adapter: () => 'mock',
    path: () => 'Direct',
    instances: () => [...active.values()].reduce((n, b) => n + b.matrices.length / 16, 0),
    draws: () => active.size,
    dispatches: () => 0,
    free() {
      assert.equal(batches.size + surfaces.size, 0);
    },
  };
  return { backend, batches, surfaces, active, calls, count, bytes: () => bytes };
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

test('scene reentry restores only visible draws with fresh material slots, tints and poses', async () => {
  const { draw, renderer, active, calls, batches } = await fixture();
  const root = scene(new T.MeshBasicMaterial({ map: image() }));
  const plane = root.children[0];
  const group = new T.InstancedMesh(new T.BoxGeometry(), new T.MeshStandardMaterial(), 2);
  group.setColorAt(0, new T.Color(0xff0000));
  root.add(group);
  const other = scene(new T.MeshBasicMaterial());
  assert.equal(draw(root).geometryUploads, 2);
  const [first, second] = active.keys();
  assert.equal(active.get(second).slot, 1);
  const away = draw(other);
  assert.equal(away.geometryCacheBatches, 2);
  assert.equal(away.geometryCacheBytes, 4 * 32 + 6 * 4 + 4 + 24 * 32 + 36 * 4 + 3 * 68);
  assert.equal(away.instances, 1);
  assert.ok(!active.has(first) && !active.has(second));
  calls.length = 0;
  draw(other);
  assert.deepEqual(calls, ['render']);
  plane.material.color.set(0x0000ff);
  group.position.x = 7;
  group.setMatrixAt(1, new T.Matrix4().makeTranslation(4, 0, 0));
  group.instanceMatrix.needsUpdate = true;
  root.remove(plane).add(plane);
  const back = draw(root);
  assert.equal(back.instances, 3);
  assert.equal(back.geometryCacheHits, 2);
  assert.equal(back.geometryUploads + back.geometryBytes + back.textureBytes, 0);
  assert.equal(back.instanceBytes, 3 * 68);
  assert.deepEqual(active.get(first).colors, [0, 0, 1]);
  assert.equal(active.get(second).slot, 0);
  assert.equal(active.get(second).parent[12], 7);
  assert.equal(active.get(second).matrices[28], 4);
  assert.deepEqual(active.get(second).colors.slice(0, 3), [1, 0, 0]);
  assert.equal(draw(root).instanceBytes, 0);
  draw(other);
  plane.position.x = 500;
  root.remove(group);
  const culled = draw(root);
  assert.equal(culled.culled, 1);
  assert.equal(culled.geometryCacheHits + active.size, 0);
  assert.ok(!batches.has(first) && !batches.has(second));
  assert.equal(plane.geometry._listeners.dispose.length, 0);
  renderer.dispose();
});

test('cached mesh and image versions are checked before reuse, even on a shared handle', async () => {
  const { draw, renderer, batches } = await fixture();
  const map = image(), material = new T.MeshBasicMaterial({ map });
  const root = scene(material), empty = new T.Scene();
  const { geometry } = root.children[0];
  draw(root);
  const [id] = batches.keys();
  for (const edit of [
    () => { geometry.attributes.position.needsUpdate = true; },
    () => geometry.setAttribute('uv', geometry.attributes.uv.clone()),
    () => { geometry.attributes.uv.array = geometry.attributes.uv.array.slice(); },
    () => { geometry.index.needsUpdate = true; },
    () => geometry.setDrawRange(0, 3),
    () => { map.needsUpdate = true; },
  ]) {
    draw(empty);
    edit();
    const changed = draw(root);
    assert.equal(changed.geometryUploads, 1);
    assert.equal(changed.geometryCacheHits, 0);
    assert.deepEqual([...batches.keys()], [id]);
    assert.equal(draw(root).geometryUploads, 0);
  }
  draw(empty);
  const late = geometry._listeners.dispose.slice();
  geometry.dispose();
  assert.equal(batches.size, 0);
  assert.equal(draw(root).geometryUploads, 1);
  assert.ok(!batches.has(id));
  draw(empty);
  late.forEach((fn) => fn());
  assert.equal(batches.size, 1);
  map.dispose();
  assert.equal(batches.size, 0);
  draw(root);
  draw(empty);
  material.dispose();
  assert.equal(batches.size, 0);
  renderer.dispose();
});

test('idle count and byte budgets evict old draws without applying limits to active ones', async () => {
  const { draw, renderer, backend, active, batches } = await fixture();
  const material = new T.MeshBasicMaterial();
  const root = new T.Scene(), empty = new T.Scene();
  for (let i = 0; i < 129; i++) root.add(new T.Mesh(new T.PlaneGeometry(), material));
  assert.equal(draw(root).geometryUploads, 129);
  assert.equal(active.size, 129);
  const [oldest] = active.keys();
  const cached = draw(empty);
  assert.equal(cached.geometryCacheBatches, 128);
  assert.equal(cached.geometryCacheEvictions, 1);
  assert.ok(!batches.has(oldest));
  assert.equal(draw(root).geometryCacheHits, 128);
  const upload = backend.upload;
  backend.upload = () => { throw Error('rejected upload'); };
  assert.throws(() => draw(scene(material)), /rejected upload/);
  assert.equal(batches.size, 128);
  backend.upload = upload;
  root.clear();
  assert.equal(draw(root).geometryCacheBytes + batches.size, 0);
  const map = new T.DataTexture(new Uint8Array(2048 * 2048 * 4), 2048, 2048);
  const a = scene(new T.MeshBasicMaterial({ map }));
  const b = scene(new T.MeshBasicMaterial({ map: map.clone() }));
  draw(a);
  draw(b);
  const budget = draw(empty);
  assert.equal(budget.geometryCacheEvictions, 1);
  assert.equal(budget.geometryCacheBatches, 1);
  assert.equal(budget.geometryCacheBytes, 16 * 1024 * 1024 + 4 * 32 + 6 * 4 + 68);
  assert.equal(draw(b).geometryCacheHits, 1);
  assert.equal(draw(a).geometryUploads, 1);
  renderer.dispose();
});

test('a bound mesh rejects node shader fallback before losing its active draw', async () => {
  const { MeshBasicNodeMaterial, MeshStandardNodeMaterial, uniform } = await import('./webgpu.js');
  const { renderer, backend, camera, calls, batches } = await fixture();
  const plain = new T.MeshBasicMaterial();
  const mesh = new T.InstancedMesh(new T.PlaneGeometry(), plain, 2);
  const root = new T.Scene().add(mesh);
  const poses = new T.TransformBatch(({ time }) => ({ position: [time, 0, 0] })).bind(mesh);
  const setups = [];
  backend.transform_setup = (id) => setups.push(id);
  backend.transform_sync = () => 136;
  const render = () => renderer.render(root, camera);
  render();
  const [id] = batches.keys();
  calls.length = 0;
  const colorNode = uniform(new T.Color(0xff0000));
  mesh.material = new MeshBasicNodeMaterial({ colorNode });
  assert.throws(render, /Bound instances require a standard material/);
  assert.deepEqual(calls, []);
  assert.deepEqual([...batches.keys()], [id]);
  mesh.material = plain;
  render();
  assert.equal(renderer.info.tide.geometryUploads + renderer.info.tide.instanceBytes, 0);
  mesh.material = new MeshStandardNodeMaterial({ colorNode });
  render();
  assert.equal(renderer.info.tide.nodeSurfaceMeshes, 1);
  assert.equal(renderer.info.tide.boundInstances, 2);
  assert.deepEqual(setups, [id]);
  poses.dispose();
  renderer.dispose();
});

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

test('compatible producers share one draw without sharing object identity or stale membership', async () => {
  const h = bridge();
  const rows = new Map();
  h.backend.transform_setup = (id, program, data) => {
    h.count('setup', program, data);
    rows.set(id, [...data]);
  };
  h.backend.transform_sync = (id, slot, parent, time) => {
    h.count('push', parent);
    const [count, ...values] = rows.get(id);
    h.active.set(id, { matrices: new Float32Array(count * 16), values, slot, time });
    return count * 68;
  };
  const { draw, renderer, batches, active, calls } = await fixture(h);
  const root = new T.Scene();
  const geo = new T.BoxGeometry(), material = new T.MeshStandardMaterial();
  const a = new T.InstancedMesh(geo, material, 2);
  const b = new T.InstancedMesh(geo, material, 1);
  const program = ({ attribute, time }) => ({ position: [attribute('x').add(time), 0, 0] });
  const poses = new T.TransformBatch(program).bind(a, { x: [1, 2] }).bind(b, { x: 4 });
  root.add(a, b);
  const groups = (n) => {
    const info = draw(root);
    assert.equal(info.boundBatches, n);
    assert.equal(active.size, n);
    assert.equal(batches.size, n);
    return info;
  };
  assert.equal(groups(1).boundInstances, 3);
  assert.equal(renderer.info.render.triangles, 36);
  assert.deepEqual([...active.values()][0].values, [1, 2, 4]);
  assert.equal(groups(1).instanceBytes, 0);
  poses.time = 2;
  assert.equal(groups(1).instanceBytes, 204);
  assert.equal(calls.filter(x => x === 'setup').length, 1);
  assert.equal(b.getMatrixAt(0, new T.Matrix4()).elements[12], 6);
  b.position.y = 2;
  groups(2);
  b.position.y = 0;
  groups(1);
  b.visible = false;
  assert.equal(groups(1).boundInstances, 2);
  b.visible = true;
  root.remove(a);
  root.add(a);
  groups(1);
  assert.deepEqual([...active.values()][0].values, [4, 1, 2]);
  material.transparent = true;
  groups(2);
  material.transparent = false;
  b.renderOrder = 3;
  groups(2);
  b.renderOrder = 0;
  poses.unbind(a);
  const other = new T.TransformBatch(program).bind(a, { x: 3 });
  groups(2);
  other.dispose();
  poses.bind(a, { x: 5 });
  groups(1);
  assert.deepEqual([...active.values()][0].values, [4, 5, 5]);
  a.instanceMatrix.needsUpdate = true;
  assert.throws(() => draw(root), /owns/);
  root.remove(a);
  a.dispose();
  assert.equal(batches.size, 0);
  groups(1);
  poses.dispose();
  renderer.dispose();
});

test('compile warms hidden sprite variants on request without visibility edits or a presented frame', async () => {
  const { renderer, backend, calls, camera, draw, active } = await fixture();
  const root = scene(new T.MeshBasicMaterial());
  const hidden = new T.Group();
  hidden.visible = false;
  const material = new T.SpriteMaterial({ blending: T.AdditiveBlending, depthWrite: false });
  const sprite = new T.Sprite(material);
  const excluded = new T.Sprite();
  excluded.layers.set(3);
  const outside = new T.Mesh(new T.BoxGeometry(), new T.MeshStandardMaterial());
  outside.position.x = 200;
  root.add(outside, hidden.add(sprite, excluded));
  const modes = [], lengths = [];
  backend.warming = (flag) => modes.push(flag);
  backend.prewarm_pipelines = (view, palette) => {
    assert.ok(view instanceof Float32Array && palette instanceof Float32Array);
    lengths.push(palette.length / 8);
    return [1, lengths.length];
  };
  assert.ok(!renderer.compile(root, camera).has(material));
  const materials = await renderer.compileAsync(root, camera, { includeInvisible: true });
  assert.ok(materials.has(material));
  assert.ok(!materials.has(excluded.material));
  assert.deepEqual(lengths, [1, 3]);
  assert.deepEqual(modes, [true, false, true, false]);
  assert.deepEqual(renderer.info.prewarm, { rasterPipelineCreations: 1, rasterPipelineCount: 2 });
  assert.equal(hidden.visible, false);
  assert.equal(renderer.info.render.frame, 0);
  assert.ok(!calls.includes('render'));
  backend.raster_pipeline_creations = () => 0;
  backend.raster_pipeline_count = () => 2;
  draw(root);
  assert.equal(active.size, 1);
  hidden.visible = true;
  const info = draw(root);
  assert.equal(active.size, 2);
  assert.equal(info.rasterPipelineCreations, 0);
  assert.equal(info.rasterPipelineCount, 2);
  renderer.dispose();
});

test('compile exits warm mode after backend failure and does not report successful prewarm', async () => {
  const { renderer, backend, camera, draw } = await fixture();
  const root = scene(new T.MeshBasicMaterial());
  const modes = [];
  backend.warming = (flag) => modes.push(flag);
  backend.prewarm_pipelines = () => { throw Error('Invalid pipeline'); };
  await assert.rejects(renderer.compileAsync(root, camera), /Invalid pipeline/);
  assert.deepEqual(modes, [true, false]);
  assert.equal(renderer.info.prewarm, null);
  assert.equal(renderer.info.render.frame, 0);
  draw(root);
  renderer.dispose();
});

test('explicit unload drops hidden and active cell handles without evicting shared images', async () => {
  const { draw, renderer, backend, active, batches, surfaces, calls } = await fixture();
  assert.equal(renderer.residency(), null);
  const map = image(), roughnessMap = image();
  const material = new T.MeshStandardMaterial({ map, roughnessMap });
  const root = scene(material);
  const [permanent] = root.children;
  draw(root);
  const [handle] = active.keys();
  let releases = 0;
  const remove = backend.remove;
  backend.remove = (id) => {
    remove(id);
    releases++;
  };
  backend.residency = () => Float64Array.of(
    batches.size, active.size, batches.size * 152, batches.size * 68,
    releases, releases * 152, new Set(batches.values()).size, surfaces.size,
  );
  for (let i = 1; i <= 20; i++) {
    // The same geometry can be observed by multiple objects in one cell.
    const shape = new T.PlaneGeometry();
    const group = new T.Group().add(new T.Mesh(shape, material), new T.Mesh(shape, material));
    root.add(group);
    const frame = draw(root);
    assert.equal(frame.geometryUploads, 1);
    assert.equal(frame.textureBytes, 0);
    assert.equal(active.size, 2);
    root.remove(group);
    shape.dispose();
    shape.dispose();
    assert.deepEqual(renderer.residency(), {
      batches: 1,
      activeBatches: 1,
      geometryBytes: 152,
      instanceBytes: 68,
      releasedBatches: i,
      releasedGeometryBytes: 152 * i,
      baseImages: 1,
      surfaceImages: 1,
    });
    assert.equal(draw(root).geometryUploads, 0);
    assert.deepEqual([...active.keys()], [handle]);
    assert.equal(shape._listeners.dispose.length, 0);
  }
  assert.equal(calls.filter((op) => op === 'acquire').length, 1);
  permanent.geometry.dispose();
  assert.equal(renderer.residency().baseImages + renderer.residency().surfaceImages, 0);
  const other = scene(new T.MeshBasicMaterial());
  draw(other);
  draw(new T.Scene());
  assert.equal(renderer.residency().batches, 1);
  assert.equal(renderer.residency().activeBatches, 0);
  other.children[0].geometry.dispose();
  assert.equal(renderer.residency().geometryBytes, 0);
  for (const asset of [map, roughnessMap, material]) assert.equal(asset._listeners.dispose.length, 0);
  renderer.dispose();
  assert.equal(renderer.residency(), null);
});

test('solid uploads persist until a changed attribute, layout, range or draw lifetime', async () => {
  const { draw, calls, renderer } = await fixture();
  const root = scene(new T.MeshStandardMaterial({ vertexColors: true }));
  const { geometry: g } = root.children[0];
  const { position: p, uv } = g.attributes;
  const rgb = new T.Float32BufferAttribute(new Float32Array(p.count * 3), 3);
  g.setAttribute('color', rgb);
  assert.equal(draw(root).geometryUploads, 1);
  function unchanged() {
    calls.length = 0;
    const state = draw(root);
    assert.equal(state.geometryReused, 1);
    assert.equal(state.geometryUploads + state.instanceBytes, 0);
    assert.deepEqual(calls, ['render']);
  }
  unchanged();
  for (const edit of [
    () => { p.needsUpdate = true; },
    () => { rgb.needsUpdate = true; },
    () => { rgb.array = rgb.array.slice(); },
    () => { g.index.array = g.index.array.slice(); },
    () => { uv.normalized = !uv.normalized; },
    () => g.setAttribute('normal', g.attributes.normal.clone()),
    () => g.setDrawRange(0, 3),
    () => g.setDrawRange(3, 3),
    () => g.dispose(),
  ]) {
    edit();
    const state = draw(root);
    assert.equal(state.geometryUploads, 1);
    assert.equal(state.geometryReused, 0);
    unchanged();
  }
  p.itemSize = 2;
  assert.throws(() => draw(root), /invalid position/);
  p.itemSize = 3;
  draw(root);
  unchanged();
  renderer.dispose();
});

test('ordinary material rows notice direct edits and leave the simple path for textures and hooks', async () => {
  const host = bridge();
  let palette;
  const render = host.backend.render;
  host.backend.render = (w, h, view, rows) => {
    palette = Array.from(rows);
    return render(w, h, view, rows);
  };
  const { draw, renderer } = await fixture(host);
  const m = new T.MeshStandardMaterial();
  const mesh = new T.InstancedMesh(new T.BoxGeometry(), m, 1);
  const root = new T.Scene().add(mesh);
  draw(root);
  const initial = m.version;
  for (const mutate of [
    () => m.color.setHex(0xfe2200),
    () => { m.roughness = 0.375; },
    () => { m.metalness = 0.125; },
    () => { m.opacity = 0.5; },
    () => { m.opacity = 0.7; },
    () => { m.fog = false; },
    () => { m.side = T.DoubleSide; },
    () => m.emissive.setHex(0x00dfcc),
  ]) {
    const repeat = draw(root);
    assert.equal(repeat.simpleMaterials, 1);
    assert.equal(repeat.materialReused, 1);
    const before = palette;
    mutate();
    assert.equal(m.version, initial);
    const changed = draw(root);
    assert.notDeepEqual(palette, before);
    assert.equal(changed.materialReused, 0);
    assert.equal(changed.geometryReused, 1);
  }
  m.map = image();
  assert.equal(draw(root).simpleMaterials, 0);
  assert.equal(draw(root).geometryReused, 0);
  m.map = null;
  m.onBeforeCompile = () => {};
  assert.throws(() => draw(root), /onBeforeCompile/);
  delete m.onBeforeCompile;
  m.depthFunc = T.GreaterDepth;
  assert.throws(() => draw(root), /depthFunc/);
  m.depthFunc = T.LessEqualDepth;
  assert.equal(draw(root).simpleMaterials, 1);
  renderer.dispose();
});

test('unchanged instanced parents trust private write serials only until mutation or exposure', async () => {
  const { sync } = await import('./scene-geometry.js');
  const mesh = new T.InstancedMesh(new T.BoxGeometry(), new T.MeshBasicMaterial(), 1);
  const data = mesh.matrixWorld.elements;
  let reads = 0, value = 1;
  Object.defineProperty(data, '0', { get() { reads++; return value; } });
  mesh.matrixWorld.__tideMatrixStorage = data;
  data.__tideMatrixStamp = 1;
  const batch = { id: 7, objects: [mesh] };
  const backend = { sync: () => 68 };
  const counters = { transferCalls: 0, transferBytes: 0 };
  const submit = () => sync(backend, batch, 0, counters);
  assert.equal(submit(), 68);
  reads = 0;
  assert.equal(submit(), 0);
  assert.equal(reads, 0);
  data.__tideMatrixStamp++;
  assert.equal(submit(), 0);
  assert.ok(reads > 0);
  value = 2;
  data.__tideMatrixStamp++;
  assert.equal(submit(), 68);
  mesh.matrixWorld.__tideMatrixStorage = null;
  value = 3;
  assert.equal(submit(), 68);
  value = 4;
  assert.equal(submit(), 68);
  mesh.instanceMatrix.needsUpdate = true;
  assert.equal(submit(), 68);
  assert.equal(submit(), 0);
});

test('resident batch classification checks mutable inputs before reusing a material row', async () => {
  const { MeshMembership } = await import('./scene-membership.js');
  const { materialRow } = await import('./scene-materials.js');
  for (const instanced of [false, true]) {
    const g = new T.PlaneGeometry();
    const m = new T.MeshStandardMaterial({ roughness: 0.25 });
    const mesh = instanced ? new T.InstancedMesh(g, m, 3) : new T.Mesh(g, m);
    const membership = new MeshMembership();
    const row = materialRow(m, instanced, false, false, 0, null);
    membership.remember(mesh, m, row, 'batch', 1, true, false, true);
    const b = { material: m, source: g, start: 0, count: 6, white: instanced, objects: [] };
    let watches = 0;
    const resources = { batches: new Map([['batch', b]]), batch() { watches++; } };
    const classify = () => {
      b.objects.length = 0;
      return membership.classify(mesh, m, g, true, null, 2, resources, () => 7);
    };
    assert.ok(classify());
    assert.equal(b.slot, 7);
    assert.equal(b.instanceCount, instanced ? 3 : 0);
    m.roughness = 0.75;
    assert.equal(classify(), false);
    m.roughness = 0.25;
    mesh.receiveShadow = true;
    assert.equal(classify(), false);
    mesh.receiveShadow = false;
    g.setDrawRange(0, 3);
    assert.equal(classify(), false);
    g.setDrawRange(0, 6);
    mesh.matrixWorld.makeScale(-1, 1, 1);
    assert.equal(classify(), false);
    mesh.matrixWorld.identity();
    m.color.setRGB(0.2, 0.5, 1);
    assert.equal(classify(), !instanced); // InstancedMesh packs the tint into the material row.
    m.color.setRGB(1, 1, 2);
    assert.equal(classify(), false);
    m.color.setRGB(1, 1, 1);
    resources.batches.clear();
    assert.equal(classify(), false);
    assert.equal(watches, instanced ? 1 : 2);
  }
});

test('dynamic uniforms keep exclusive mesh handles and split shared styles safely', async () => {
  const { draw, renderer, active, batches, calls } = await fixture();
  const material = new T.MeshStandardMaterial();
  const root = new T.Scene().add(
    new T.Mesh(new T.BoxGeometry(), material),
    new T.Mesh(new T.SphereGeometry(), material),
  );
  const version = material.version;
  assert.equal(draw(root).geometryUploads, 2);
  const ids = [...active.keys()];
  for (const edit of [
    () => material.emissive.setHex(0xffccdd),
    () => (material.emissiveIntensity = 0.125),
    () => (material.opacity = 0.5),
    () => (material.roughness = 0.25),
    () => (material.metalness = 0.75),
  ]) {
    calls.length = 0;
    edit();
    assert.equal(material.version, version);
    const changed = draw(root);
    assert.equal(changed.materialEdits, 1);
    assert.equal(changed.geometryBytes + changed.geometryUploads + changed.instanceBytes, 0);
    assert.deepEqual(calls, ['render']);
    assert.deepEqual([...active.keys()], ids);
  }
  const other = material.clone();
  root.add(new T.Mesh(root.children[0].geometry, other));
  assert.equal(draw(root).geometryUploads, 0);
  assert.equal(active.get(ids[0]).matrices.length, 32);
  material.roughness = 0.6;
  assert.equal(draw(root).geometryUploads, 1);
  assert.equal(active.get(ids[0]).matrices.length, 16);
  assert.notEqual(active.get(ids[0]).slot, active.get(ids[1]).slot);
  other.roughness = 0.6;
  assert.equal(draw(root).geometryUploads, 0);
  assert.equal(active.size, 2);
  other.dispose();
  assert.equal(batches.size, 1);
  material.dispose();
  assert.equal(batches.size, 0);
  renderer.dispose();
});
