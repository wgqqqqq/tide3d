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
    return name === './three.core.js' ? { shortCircuit: true, url: core } : next(name, ctx);
  },
});
const T = await import(core);
const { SceneSync } = await import('./scene.js');
const owner = Symbol.for('tide3d.network.regions');
const { TargetPasses } = await import('./targets.js');

const pixels = () => new T.DataTexture(new Uint8Array([255, 64, 128, 255]), 1, 1);
function view() {
  const sync = new SceneSync();
  const camera = new T.PerspectiveCamera(60, 1, 0.1, 100);
  camera.position.z = 5;
  const batches = new Set(),
    images = new Set(),
    env = [],
    spots = [];
  const backend = {
    upload(id) {
      batches.add(id);
    },
    remove(id) {
      assert.ok(batches.delete(id), 'double batch release');
    },
    sync: () => 68,
    sync_regions: () => 16,
    pbr_maps() {},
    physical_maps() {},
    pbr_image(id, width) {
      if (width) images.add(id);
      else assert.ok(images.delete(id), 'double surface release');
    },
    environment_image(width) {
      env.push(width);
    },
    environment_light() {},
    projector_image(width) {
      spots.push(width);
    },
    render: () => true,
    instances: () => batches.size,
    draws: () => batches.size,
    dispatches: () => 0,
    path: () => 'Direct',
    adapter: () => 'test',
  };
  const info = { render: { frame: 0 }, warnings: [] };
  function draw(scene, revision, renderer = null, target = 0) {
    sync.draw(
      backend,
      scene,
      camera,
      64,
      48,
      0,
      info,
      {},
      false,
      null,
      target,
      'error',
      null,
      null,
      revision,
      1,
      false,
      renderer,
    );
    return info.tide.retainedScene;
  }
  return { backend, batches, images, draw, sync, env, spots, info };
}

test('shared resources retire in each renderer, stale disposals cannot reach a new upload', () => {
  const a = view(),
    b = view(),
    map = pixels();
  const geometry = new T.BoxGeometry(),
    material = new T.MeshBasicMaterial({ map });
  const scene = new T.Scene().add(new T.Mesh(geometry, material));
  a.draw(scene);
  b.draw(scene);
  const late = map._listeners.dispose.slice();
  const old = [...a.batches];
  assert.equal(old.length, 1);
  map.dispose();
  assert.equal(a.batches.size + b.batches.size, 0);
  a.draw(scene);
  b.draw(scene);
  late.forEach((fn) => fn());
  assert.notDeepEqual([...a.batches], old);
  assert.equal(a.batches.size, 1);
  a.sync.dispose();
  a.sync.dispose();
  assert.equal(a.batches.size, 0);
  assert.equal(b.batches.size, 1);
  geometry.dispose();
  assert.equal(b.batches.size, 0);
  for (const resource of [map, geometry, material])
    assert.equal(resource._listeners.dispose.length, 0);
  b.sync.dispose();
});

test('surface image lifetime spans all users but does not outlive scene switches', () => {
  const renderer = view(),
    roughnessMap = pixels();
  const mesh = () => new T.Mesh(new T.BoxGeometry(), new T.MeshStandardMaterial({ roughnessMap }));
  const a = mesh(),
    b = mesh(),
    scene = new T.Scene().add(a, b);
  renderer.draw(scene);
  assert.equal(renderer.images.size, 1);
  assert.equal(renderer.batches.size, 2);
  a.geometry.dispose();
  assert.equal(renderer.batches.size, 1);
  assert.equal(renderer.images.size, 1);
  b.material.dispose();
  assert.equal(renderer.images.size, 0);
  renderer.draw(scene);
  assert.equal(renderer.images.size, 1);
  renderer.draw(new T.Scene());
  assert.equal(renderer.batches.size + renderer.images.size, 0);
  assert.equal(roughnessMap._listeners.dispose.length, 0);
  renderer.sync.dispose();
});

test('instanced mesh disposal invalidates a retained draw with an unchanged revision', () => {
  const renderer = view();
  const mesh = new T.InstancedMesh(new T.BoxGeometry(), new T.MeshBasicMaterial(), 1);
  mesh[owner] = {
    matrix: mesh.instanceMatrix,
    array: mesh.instanceMatrix.array,
    version: 0,
    count: 1,
    revision: 0,
    world: {},
  };
  mesh.frustumCulled = false;
  const scene = new T.Scene().add(mesh);
  assert.equal(renderer.draw(scene, 5), false);
  assert.equal(renderer.draw(scene, 5), true);
  mesh.dispose();
  assert.equal(renderer.batches.size, 0);
  assert.equal(renderer.draw(scene, 5), false);
  renderer.sync.dispose();
});

test('an unchanged producer republishes after hiding and idle expiry includes retained draws', () => {
  const { draw, backend, sync, info, batches } = view();
  const mesh = new T.InstancedMesh(new T.BoxGeometry(), new T.MeshBasicMaterial(), 1);
  const root = new T.Scene().add(mesh);
  const other = new T.Scene().add(new T.Mesh(new T.PlaneGeometry(), new T.MeshBasicMaterial()));
  let submissions = 0;
  backend.sync_regions = () => {
    submissions++;
    return 68;
  };
  mesh.frustumCulled = false;
  mesh[owner] = {
    matrix: mesh.instanceMatrix,
    array: mesh.instanceMatrix.array,
    version: 0,
    count: 1,
    revision: 0,
    world: {},
    submit(backend, batch, slot, counters, matrix, adapters) {
      return adapters.regions(this, backend, batch, slot, counters, matrix);
    },
  };
  draw(root, 1);
  draw(other);
  assert.equal(draw(root, 1), false);
  assert.equal(info.tide.geometryCacheHits, 1);
  assert.equal(info.tide.geometryUploads, 0);
  assert.equal(submissions, 2);
  for (let i = 1; i < 120; i++) assert.equal(draw(root, 1), true);
  assert.equal(info.tide.geometryCacheBatches, 1);
  assert.equal(batches.size, 2);
  assert.equal(draw(root, 1), true);
  assert.equal(info.tide.geometryCacheEvictions, 1);
  assert.equal(info.tide.geometryCacheBatches + info.tide.geometryCacheBytes, 0);
  assert.equal(batches.size, 1);
  assert.equal(submissions, 2);
  draw(other);
  assert.equal(info.tide.geometryUploads, 1);
  mesh.instanceMatrix.needsUpdate = true;
  assert.throws(() => draw(root, 1), /bound instance source owns/);
  mesh.dispose();
  assert.equal(batches.size, 1);
  sync.dispose();
});

test('alternate targets retain a missing draw for four passes and a same-view miss retires it', () => {
  const { draw, backend, sync, info, batches } = view();
  backend.target_scene = () => true;
  const mesh = new T.Mesh(new T.BoxGeometry(), new T.MeshBasicMaterial());
  const root = new T.Scene().add(mesh);
  const mirror = () => draw(root, undefined, null, 1);
  draw(root);
  mesh.visible = false;
  for (let i = 0; i < 4; i++) mirror();
  assert.equal(batches.size, 1);
  mesh.visible = true;
  draw(root);
  assert.equal(info.tide.geometryCacheHits, 1);
  mesh.visible = false;
  for (let i = 0; i < 5; i++) mirror();
  assert.equal(info.tide.geometryCacheEvictions, 1);
  assert.equal(batches.size, 0);
  mesh.visible = true;
  draw(root);
  root.remove(mesh);
  draw(root);
  assert.equal(batches.size, 0);
  sync.dispose();
});

test('environment and projector images release even without a later draw', () => {
  const renderer = view(),
    light = new T.SpotLight();
  light.position.set(1, 2, 3);
  light.map = pixels();
  const scene = new T.Scene().add(
    light,
    new T.Mesh(new T.BoxGeometry(), new T.MeshStandardMaterial()),
  );
  scene.environment = pixels();
  scene.environment.mapping = T.EquirectangularReflectionMapping;
  renderer.draw(scene);
  scene.environment.dispose();
  light.map.dispose();
  assert.deepEqual(renderer.env, [1, 0]);
  assert.deepEqual(renderer.spots, [1, 0]);
  renderer.sync.dispose();
});

function probeView() {
  const renderer = view();
  const { backend } = renderer;
  const handles = new Set();
  const lights = [];
  let next = 0;
  let active = 0;
  backend.environment_retain = () => {
    active = ++next;
    handles.add(active);
    return active;
  };
  backend.environment_bind = (id) => {
    if (id && !handles.has(id)) return false;
    active = id;
    return true;
  };
  backend.environment_release = (id) => {
    handles.delete(id);
    if (active === id) active = 0;
  };
  backend.environment_light = (intensity, rotation) => lights.push([active, intensity, rotation]);
  const scene = new T.Scene().add(new T.Mesh(new T.BoxGeometry(), new T.MeshStandardMaterial()));
  function draw(texture) {
    scene.environment = texture;
    renderer.draw(scene);
    return renderer.info.tide;
  }
  return { ...renderer, draw, handles, lights, scene, active: () => active };
}

function probe() {
  const texture = pixels();
  texture.mapping = T.EquirectangularReflectionMapping;
  return texture;
}

test('probe reentry rebinds view settings and isolates absent, pending and disposed sources', () => {
  const renderer = probeView();
  const { draw, handles, active, lights, scene } = renderer;
  const a = probe(),
    b = probe(),
    pending = probe();
  pending.image = null;
  assert.equal(draw(a).environmentBakes, 1);
  assert.equal(draw(null).environmentMap, 'none');
  assert.equal(active(), 0);
  const restored = draw(a);
  assert.equal(restored.environmentCacheHits, 1);
  assert.equal(restored.environmentBakes + restored.textureBytes, 0);
  assert.equal(draw(a).environmentCacheHits, 0);
  assert.equal(draw(pending).environmentMap, 'pending');
  assert.equal(active(), 0);
  scene.environmentIntensity = 0;
  scene.environmentRotation.y = 0.8;
  draw(b);
  assert.equal(draw(a).environmentCacheHits, 1);
  assert.deepEqual(lights, [
    [1, 1, 0],
    [1, 1, 0],
    [2, 0, 0.8],
    [1, 0, 0.8],
  ]);
  const late = b._listeners.dispose.slice();
  b.dispose();
  assert.equal(active(), 1);
  assert.deepEqual([...handles], [1]);
  assert.equal(draw(b).environmentBakes, 1);
  late.forEach((fn) => fn());
  assert.equal(active(), 3);
  b.dispose();
  assert.equal(active(), 0);
  renderer.sync.dispose();
  assert.equal(handles.size, 0);
  assert.equal(a._listeners.dispose.length + b._listeners.dispose.length, 0);
});

test('a cached linear HDR sky can relight a view without its backdrop', () => {
  const { backend, draw, scene, sync } = probeView();
  const uploads = [];
  backend.environment_hdr = (w, h, bytes, flipY, linearSky) => {
    uploads.push([w, h, bytes.byteLength, flipY, linearSky]);
  };
  const hdr = new T.DataTexture(new Uint16Array(8), 2, 1, T.RGBAFormat, T.HalfFloatType);
  hdr.mapping = T.EquirectangularReflectionMapping;
  scene.background = hdr;
  assert.equal(draw(hdr).environmentMap, 'equirectangular-hdr');
  scene.background = null;
  draw(null);
  assert.equal(draw(hdr).environmentCacheHits, 1);
  assert.equal(draw(hdr).textureBytes, 0);
  assert.deepEqual(uploads, [[2, 1, 16, false, true]]);
  sync.dispose();
});

test('probe revisions commit after success and expire independently of renderer eviction', () => {
  const renderer = probeView();
  const { backend, draw, handles, active } = renderer;
  const a = probe(),
    b = probe();
  draw(a);
  draw(b);
  a.needsUpdate = true;
  const upload = backend.environment_image;
  backend.environment_image = () => {
    throw Error('failed environment upload');
  };
  assert.throws(() => draw(a), /failed environment upload/);
  assert.equal(active(), 2);
  backend.environment_image = upload;
  assert.equal(draw(a).environmentBakes, 1);
  assert.deepEqual([...handles], [2, 3]);
  a.image = pixels().image;
  assert.equal(draw(a).environmentBakes, 1);
  assert.deepEqual([...handles], [2, 4]);
  handles.delete(2); // GPU budget evicted the inactive probe.
  assert.equal(draw(b).environmentBakes, 1);
  assert.equal(active(), 5);
  a.needsPMREMUpdate = true;
  assert.equal(draw(a).environmentBakes, 1);
  assert.deepEqual([...handles], [5, 6]);
  a.flipY = true;
  assert.equal(draw(a).environmentBakes, 1);
  a.dispose();
  assert.deepEqual([...handles], [5]);
  renderer.sync.dispose();
});

test('probe history bounds retained subscriptions and keeps recently rebound probes', () => {
  const { draw, handles, sync } = probeView();
  const [a, b, c, d] = Array.from({ length: 4 }, probe);
  for (const texture of [a, b, c, a, d]) draw(texture);
  assert.deepEqual([...handles], [1, 3, 4]);
  assert.equal(b._listeners.dispose.length, 0);
  assert.equal(draw(a).environmentCacheHits, 1);
  assert.equal(draw(b).environmentBakes, 1);
  assert.equal(c._listeners.dispose.length, 0);
  draw(null);
  sync.dispose();
  sync.dispose();
  assert.equal(handles.size, 0);
  for (const texture of [a, b, c, d]) assert.equal(texture._listeners.dispose.length, 0);
});

test('target programs retire with their last material and all handles close exactly once', () => {
  const programs = [],
    handles = new Set();
  const backend = {
    adapter: () => 'test',
    target_program(vs, fs, params) {
      programs.push(params[0]);
      handles.add(params[0]);
    },
    target_buffer(id) {
      handles.add(id);
    },
    target_image(id) {
      handles.add(id);
    },
    target_release(id) {
      assert.ok(handles.delete(id), 'double target release ' + id);
    },
    target_draw() {
      return true;
    },
  };
  const passes = new TargetPasses(backend);
  const camera = new T.OrthographicCamera(-3, 3, 2, -2, 0.1, 30);
  camera.position.z = 4;
  const a = new T.ShaderMaterial({
      vertexShader: 'void main(){gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);}',
      fragmentShader: 'void main(){gl_FragColor=vec4(1.);}',
    }),
    b = a.clone(),
    geometry = new T.PlaneGeometry();
  const scene = new T.Scene().add(new T.Mesh(geometry, a), new T.Mesh(geometry, b));
  const target = new T.WebGLRenderTarget(64, 64);
  const draw = () =>
    passes.draw(target, scene, camera, { width: 64, height: 64 }, new T.Color(), {
      render: { frame: 0 },
    });
  draw();
  assert.equal(programs.length, 1);
  const late = a._listeners.dispose.slice();
  a.dispose();
  assert.ok(handles.has(programs[0]));
  b.dispose();
  assert.ok(!handles.has(programs[0]));
  draw();
  late.forEach((fn) => fn());
  b.dispose();
  assert.equal(programs.length, 2);
  assert.ok(handles.has(programs[1]));
  passes.dispose();
  passes.dispose();
  assert.equal(handles.size, 0);
});

test('closing an AssetStream preserves the last lease, then retires its GPU dependencies', async () => {
  const { AssetStream } = await import('../engine/stream.js');
  const stream = new AssetStream({ budgetBytes: 0 });
  const texture = stream.define('surface', pixels, { bytes: 4 });
  const material = stream.define(
    'paint',
    (roughnessMap) => new T.MeshStandardMaterial({ roughnessMap }),
    {
      bytes: 1,
      needs: [texture],
    },
  );
  const [first, last] = await Promise.all([material.acquire(), material.acquire()]);
  const renderer = view();
  renderer.draw(new T.Scene().add(new T.Mesh(new T.BoxGeometry(), first.value)));
  stream.dispose();
  first.dispose();
  assert.equal(renderer.batches.size, 1);
  assert.equal(renderer.images.size, 1);
  assert.equal(stream.stats.pinned, 2);
  last.dispose();
  assert.equal(stream.stats.bytes, 0);
  assert.equal(renderer.batches.size + renderer.images.size, 0);
  assert.throws(() => last.value, /released/);
  renderer.sync.dispose();
});

test('a late async asset resolving after shutdown also ejects an already rendered value', async () => {
  const { AssetStream } = await import('../engine/stream.js');
  const stream = new AssetStream();
  const loading = Promise.withResolvers(),
    started = Promise.withResolvers();
  const request = stream
    .define('geometry', () => {
      started.resolve();
      return loading.promise;
    })
    .acquire();
  await started.promise;
  const renderer = view(),
    geometry = new T.BoxGeometry();
  renderer.draw(new T.Scene().add(new T.Mesh(geometry, new T.MeshBasicMaterial())));
  stream.dispose();
  loading.resolve(geometry);
  await assert.rejects(request, /closed/);
  assert.equal(renderer.batches.size, 0);
  assert.equal(stream.stats.ready, 0);
  renderer.sync.dispose();
});

test('factor texture disposal retires only the current binding and shared image references', () => {
  for (const key of [
    'clearcoatMap',
    'clearcoatRoughnessMap',
    'specularIntensityMap',
    'specularColorMap',
  ]) {
    const renderer = view(),
      first = pixels(),
      last = pixels();
    const material = new T.MeshPhysicalMaterial({
      clearcoat: 1,
      clearcoatRoughness: 1,
      [key]: first,
    });
    const scene = new T.Scene().add(new T.Mesh(new T.BoxGeometry(), material));
    renderer.draw(scene);
    assert.equal(first._listeners.dispose.length, 1);
    material[key] = last;
    renderer.draw(scene);
    assert.equal(first._listeners.dispose.length, 0);
    first.dispose();
    assert.equal(renderer.images.size, 1);
    assert.equal(renderer.batches.size, 1);
    last.dispose();
    assert.equal(renderer.images.size + renderer.batches.size, 0);
    renderer.draw(scene);
    assert.equal(renderer.info.tide.textureUploads, 1);
    renderer.sync.dispose();
    assert.equal(last._listeners.dispose.length, 0);
    assert.equal(renderer.images.size + renderer.batches.size, 0);
  }
});

test('repeated dynamic light changes preserve one shared factor image and release all handles', () => {
  const renderer = view(),
    mask = pixels();
  const material = new T.MeshPhysicalMaterial({
    clearcoat: 1,
    clearcoatRoughness: 1,
    clearcoatMap: mask,
    clearcoatRoughnessMap: mask,
  });
  const scene = new T.Scene().add(new T.Mesh(new T.BoxGeometry(), material));
  const mode = { lighting: { isDynamicLighting: true } };
  renderer.draw(scene, undefined, mode);
  assert.equal(renderer.info.tide.textureUploads, 1);
  const id = [...renderer.batches][0];
  const lights = Array.from({ length: 64 }, (_, i) => new T.PointLight().translateZ(i + 1));
  for (let cycle = 0; cycle < 32; cycle++) {
    scene.add(...lights);
    renderer.draw(scene, undefined, mode);
    assert.equal(renderer.info.tide.dynamicPoints, 64);
    assert.equal(renderer.info.tide.geometryUploads + renderer.info.tide.textureUploads, 0);
    scene.remove(...lights);
    renderer.draw(scene, undefined, mode);
    assert.equal(renderer.info.tide.dynamicPoints, 0);
    assert.equal(renderer.info.tide.geometryUploads + renderer.info.tide.textureUploads, 0);
    assert.equal(renderer.images.size, 1);
    assert.deepEqual([...renderer.batches], [id]);
    assert.equal(mask._listeners.dispose.length, 1);
  }
  mask.dispose();
  assert.equal(renderer.images.size + renderer.batches.size, 0);
  renderer.sync.dispose();
});

test('shared material checks expire with the draw and preserve per-object diagnostics', () => {
  const { draw, info, sync } = view();
  const scene = new T.Scene();
  const g = new T.BoxGeometry();
  const m = new T.MeshStandardMaterial();
  const a = new T.Mesh(g, m);
  const b = new T.Mesh(g, m);
  scene.add(a, b);
  draw(scene);
  assert.equal(info.tide.sharedMaterialChecks, 1);
  const version = m.version;
  m.onBeforeCompile = () => {};
  draw(scene);
  assert.equal(info.tide.customHooks, 2);
  assert.equal(info.tide.sharedMaterialChecks, 0);
  delete m.onBeforeCompile;
  m.aoMap = pixels();
  assert.equal(m.version, version);
  draw(scene);
  assert.equal(info.tide.sharedMaterialChecks, 0);
  assert.equal(info.tide.vertexAO + info.tide.fragmentAO, 2);
  m.aoMap = null;
  b.material = m.clone();
  draw(scene);
  assert.equal(info.tide.sharedMaterialChecks, 0);
  sync.dispose();
});

test('opaque membership renews from a visible owner and observes direct edits', () => {
  const v = view(),
    scene = new T.Scene();
  const geometry = new T.BoxGeometry();
  const material = new T.MeshStandardMaterial();
  const [a, b, c, d] = Array.from({ length: 4 }, () => new T.Mesh(geometry, material));
  scene.add(a, b, c, d);
  function draw() {
    v.draw(scene);
    return v.info.tide.membershipHits;
  }
  assert.equal(draw(), 0);
  assert.equal(draw(), 3);
  const parent = new T.Group();
  parent.scale.x = -1;
  scene.add(parent);
  parent.add(c, d);
  assert.equal(draw(), 1);
  assert.equal(draw(), 2);
  assert.equal(v.batches.size, 2);
  parent.visible = false;
  assert.equal(draw(), 1);
  material.roughness = 0.127;
  assert.equal(draw(), 0);
  assert.equal(draw(), 1);
  b.geometry = new T.SphereGeometry(0.5);
  assert.equal(draw(), 0);
  b.geometry = geometry;
  material.transparent = true;
  assert.equal(draw(), 0);
  assert.equal(draw(), 0);
  material.transparent = false;
  material.map = pixels();
  assert.equal(draw(), 0);
  assert.equal(draw(), 0);
  material.map = null;
  draw();
  assert.equal(draw(), 1);
  geometry.dispose();
  draw();
  assert.equal(v.batches.size, 1);
  geometry.setDrawRange(0, 2);
  assert.throws(draw, /triangle draw range/);
});

test('opaque winding skips only unchanged private stamps and never trusts exposed arrays', async () => {
  const { MeshMembership } = await import('./scene-membership.js');
  const links = new MeshMembership();
  const mesh = new T.Mesh();
  const { matrixWorld, material, geometry } = mesh;
  const data = matrixWorld.elements;
  let reads = 0;
  let scale = 1;
  Object.defineProperty(data, '0', {
    get() {
      reads++;
      return scale;
    },
  });
  matrixWorld.__tideMatrixStorage = data;
  data.__tideMatrixStamp = 1;
  const batch = { source: geometry, owners: new Map([[material, 1]]), objects: [{}] };
  const batches = new Map([['key', batch]]);
  const remember = () => links.remember(mesh, material, {}, 'key', 1, false, false);
  const append = () => links.append(mesh, material, geometry, false, batches, 1);
  remember();
  assert.ok(append());
  assert.equal(reads, 0);
  data.__tideMatrixStamp++;
  assert.ok(append());
  assert.equal(reads, 1);
  assert.ok(append());
  assert.equal(reads, 1);
  scale = -1;
  data.__tideMatrixStamp++;
  assert.equal(append(), false);
  assert.equal(append(), false, 'a rejected winding must not become a hit');
  data.__tideMatrixStamp = 0;
  scale = 1;
  assert.ok(append());
  scale = -1;
  assert.equal(append(), false);
  data.__tideMatrixStamp = 4;
  scale = 1;
  assert.ok(append());
  matrixWorld.__tideMatrixStorage = null;
  scale = -1;
  assert.equal(append(), false, 'public elements can change without a new stamp');
  material.side = T.DoubleSide;
  assert.equal(append(), false);
  remember();
  assert.ok(append());
  material.side = T.FrontSide;
  assert.equal(append(), false);
});

test('matrix stream patches only changed rows and renews the base after a failed sync', async () => {
  const { InstanceRuns } = await import('./instances.js');
  const encoder = new InstanceRuns();
  const stats = {
    worldPatchRows: 0,
    worldSkipped: 0,
    worldBytes: 0,
    transferCalls: 0,
    transferBytes: 0,
    worldInstances: 0,
    worldBatches: 0,
  };
  const objects = [10, 20, 30].map((id) => ({
    id,
    isObject3D: true,
    material: { color: { r: 1, g: 0, b: 1 } },
    matrixWorld: { __tideMatrixStorage: { __tideMatrixStamp: id } },
  }));
  const batch = { id: 8, slot: 4, objects };
  function encode(patches = true, fail = false) {
    encoder.begin(patches);
    assert(encoder.queue(batch, stats));
    let packet;
    encoder.flush(
      {
        syncInstances(rows) {
          if (fail) throw Error('upload failed');
          packet = Array.from(rows);
          return 0;
        },
      },
      null,
      stats,
    );
    return packet;
  }
  assert.deepEqual(encode(), [8, 4, 3, 10, 1, 0, 1, 20, 1, 0, 1, 30, 1, 0, 1]);
  assert.equal(encode(), undefined);
  objects[1].matrixWorld.__tideMatrixStorage.__tideMatrixStamp++;
  assert.deepEqual(encode(), [8, 4, -3, 1, 1, 20]);
  objects.reverse();
  assert.deepEqual(encode(), [8, 4, -3, 2, 0, 30, 2, 10]);
  assert.equal(stats.worldPatchRows, 3);
  objects[2].material.color.r = 0.5;
  assert.equal(encode()[3 + 2 * 4 + 1], 0.5);
  batch.slot++;
  assert.equal(encode()[2], 3);
  objects.pop();
  assert.equal(encode()[2], 2);
  objects[0].matrixWorld.__tideMatrixStorage.__tideMatrixStamp++;
  assert.equal(encode(false)[2], 2);
  objects[0].matrixWorld.__tideMatrixStorage.__tideMatrixStamp++;
  assert.throws(() => encode(true, true), /upload failed/);
  encoder.reset();
  // Nothing queued before an exception may submit after the owning cell retires.
  assert.equal(encoder.flush({ syncInstances: assert.fail }, null, stats), 0);
  assert.equal(encode()[2], 2);
});
