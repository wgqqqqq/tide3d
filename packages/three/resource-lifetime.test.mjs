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
  function draw(scene, revision, renderer = null) {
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
      0,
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
  return { batches, images, draw, sync, env, spots, info };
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
