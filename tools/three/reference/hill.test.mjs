import { test } from 'node:test';
import { registerHooks } from 'node:module';
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const core = resolve(process.env.THREE_DIR || '../three.js', 'build/three.core.js');
registerHooks({
  resolve(name, context, next) {
    if (name === './three.core.js') return { shortCircuit: true, url: pathToFileURL(core).href };
    if (name === './backend.js')
      return { shortCircuit: true, url: new URL('../native/binding.js', import.meta.url).href };
    return next(name, context);
  },
});
const T = await import('../../../packages/three/index.js');
async function fixture() {
  const uploads = [],
    frames = [];
  let frees = 0;
  const backend = {
    free() {
      frees++;
    },
    upload(id, vertices, indices) {
      uploads.push({ id, vertices, indices });
    },
    sync: () => 0,
    remove() {},
    render(w, h, view, palette) {
      frames.push({ view, palette });
      return true;
    },
    draws: () => 1,
    path: () => 'Direct',
    instances: () => 1,
    dispatches: () => 0,
    adapter: () => 'Test',
  };
  globalThis.__tideHost = { native: true, init() {}, connect: () => backend };
  const camera = new T.PerspectiveCamera();
  camera.position.z = 3;
  const scene = new T.Scene();
  const renderer = new T.WebGLRenderer({ canvas: { width: 960, height: 600, style: {} } });
  await renderer.ready;
  return { renderer, scene, camera, uploads, frames, backend, frees: () => frees };
}

test('legacy warmup, exposure, material opt-out, reset and final teardown', async () => {
  const { renderer: r, scene, camera, uploads, frames, frees } = await fixture();
  r.shaderPolicy = 'legacy';
  const mat = new T.MeshPhysicalMaterial({ clearcoat: 1, envMap: new T.Texture() });
  scene.add(new T.Mesh(new T.BoxGeometry(), mat), new T.PointLight());
  r.toneMapping = T.ACESFilmicToneMapping;
  r.toneMappingExposure = 1.05;
  r.shadowMap.enabled = true;
  r.shadowMap.type = T.PCFSoftShadowMap;
  assert.deepEqual(await r.compileAsync(scene, camera), new Set([mat]));
  assert.equal(uploads.length, 1);
  assert.equal(frames.length, 0);
  assert.equal(r.info.render.frame, 0);
  r.render(scene, camera);
  assert.equal(uploads.length, 1);
  assert.equal(r.info.tide.physicalApproximations, 1);
  assert.equal(r.info.tide.environmentApproximations, 1);
  assert.equal(frames[0].view.length, 66);
  assert.deepEqual(frames[0].view.slice(-4), [-2, 1.05, -5, 1]);
  mat.toneMapped = false;
  r.render(scene, camera);
  assert.equal(frames[1].palette[4] - frames[0].palette[4], 256);
  r.toneMappingExposure = -1;
  assert.throws(() => r.render(scene, camera), /Exposure/);
  r.toneMapping = T.NoToneMapping;
  r.render(scene, camera);
  assert.equal(frames[2].view.length, 64);
  r.forceContextLoss();
  r.dispose();
  assert.equal(frees(), 1);
  assert.throws(() => r.compile(scene, camera), /dispose/);
});

test('screen-oriented primitives preserve source data, filter degenerate segments and update', async () => {
  const { renderer: r, scene, camera, uploads } = await fixture();
  const make = (positions) =>
    new T.BufferGeometry().setAttribute('position', new T.Float32BufferAttribute(positions, 3));
  const points = new T.Points(make([0, 0, 0, 0, 0, 4]), new T.PointsMaterial());
  const lines = new T.LineSegments(
    make([0, 0, 0, 0, 0, 0, -1, -1, 0, 1, 1, 0]),
    new T.LineBasicMaterial(),
  );
  scene.add(points, lines);
  r.render(scene, camera);
  assert.equal(r.info.tide.expandedPoints, 1);
  assert.equal(r.info.tide.expandedSegments, 1);
  assert.deepEqual(
    uploads.map((m) => m.indices.length),
    [6, 6],
  );
  assert.equal(points.geometry.attributes.position.count, 2);
  lines.geometry.setDrawRange(0, 2);
  r.render(scene, camera);
  assert.equal(r.info.tide.expandedSegments, 0);
  r.dispose();
});

test('lit camera targets preserve linear highlights, display restores ACES', async () => {
  const { renderer, scene, camera, frames, backend } = await fixture();
  const m = new T.MeshStandardMaterial({ emissive: 0xffcc00, emissiveIntensity: 4 });
  scene.add(new T.Mesh(new T.BoxGeometry(), m));
  const intermediate = [];
  Object.assign(backend, {
    target_buffer() {},
    target_image() {},
    target_release() {},
    target_draw: () => true,
    target_scene(id, view, palette) {
      intermediate.push({ view: [...view], palette: [...palette] });
      return true;
    },
  });
  const world = new T.WebGLRenderTarget(32, 32, { type: T.HalfFloatType });
  renderer.toneMapping = T.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.25;
  renderer.render(scene, camera);
  renderer.setRenderTarget(world);
  renderer.render(scene, camera);
  m.toneMapped = false;
  renderer.render(scene, camera);
  renderer.setRenderTarget(null);
  renderer.render(scene, camera);
  assert.equal(intermediate.length, 2);
  for (const row of intermediate) {
    assert.deepEqual(row.view.slice(0, -4), frames[0].view.slice(0, -4).map(Math.fround));
    assert.deepEqual(row.view.slice(-4), [-4, 0, -5, 1]);
    assert.equal(row.palette[7], 4);
    assert.equal(row.palette[4], frames[0].palette[4]);
  }
  assert.deepEqual(frames[1].view.slice(-4), [-2, 1.25, -5, 1]);
  assert.equal(frames[1].palette[4] - frames[0].palette[4], 256);
  world.dispose();
  renderer.dispose();
});

test('strict material diagnostics track live inputs and only explicit legacy enables vertex AO', async () => {
  const { renderer: r, scene, camera } = await fixture();
  const m = new T.MeshStandardMaterial({ name: 'Hull' });
  const hull = new T.Mesh(new T.BoxGeometry(), m);
  hull.name = 'Boat';
  scene.add(hull);
  const draw = () => r.render(scene, camera);
  m.depthFunc = T.NeverDepth;
  assert.throws(draw, /Hull on Boat \(canvas\): depthFunc .*ShaderMaterial/);
  m.depthTest = false;
  draw();
  m.envMap = new T.Texture();
  m.envMapIntensity = 0;
  draw();
  assert.equal(r.info.tide.environmentApproximations, 0);
  m.envMapIntensity = 1;
  assert.throws(draw, /Hull on Boat .*per-material envMap .*scene.environment/);
  m.envMap = null;
  m.emissiveMap = new T.DataTexture(new Uint8Array([255, 0, 0, 255]), 1, 1);
  m.emissive.set(0xffffff);
  m.emissiveMap.minFilter = T.LinearMipmapLinearFilter;
  assert.throws(draw, /emissiveMap .*mipmaps. .*minFilter/);
  m.emissiveMap.minFilter = T.LinearFilter;
  assert.throws(draw, /emissiveMap .*matching minFilter/);
  m.emissiveMap = null;
  m.aoMap = new T.DataTexture(new Uint8Array([64, 0, 0, 255]), 1, 1);
  m.aoMapIntensity = 0;
  draw();
  assert.equal(r.info.tide.vertexAO, 0);
  m.aoMapIntensity = 1;
  assert.throws(draw, /Hull on Boat .*aoMap .*legacy/);
  r.shaderPolicy = 'legacy';
  draw();
  assert.equal(r.info.tide.vertexAO, 1);
  r.shaderPolicy = 'strict';
  assert.throws(draw, /aoMap/);
});

test('physical material defaults, dormant maps and one queryable precision warning per material', async () => {
  const { renderer: r, scene, camera, backend } = await fixture();
  const m = new T.MeshPhysicalMaterial({ name: 'Paint', clearcoatMap: new T.Texture() });
  const mesh = new T.Mesh(new T.BoxGeometry(), m);
  scene.add(mesh, mesh.clone());
  const draw = () => r.render(scene, camera);
  draw();
  assert.equal(r.info.tide.physicalApproximations, 0);
  m.clearcoat = 0.5;
  assert.throws(draw, /Paint .*clearcoatMap .*scalar/);
  m.clearcoatMap = null;
  m.clearcoatNormalMap = new T.Texture();
  assert.throws(draw, /clearcoatNormalMap/);
  m.clearcoatNormalMap = null;
  m.clearcoatRoughnessMap = new T.Texture();
  m.clearcoatRoughness = 0.3;
  assert.throws(draw, /clearcoatRoughnessMap/);
  m.clearcoatRoughness = 0;
  assert.throws(draw, /clearcoat requires a PBR/);
  backend.pbr_image = backend.pbr_maps = () => {};
  assert.deepEqual(r.info.warnings, []);
  r.compile(scene, camera);
  draw();
  draw();
  assert.equal(r.info.warnings.length, 1);
  const [warning] = r.info.warnings;
  assert.equal(warning.materialId, m.id);
  assert.equal(warning.objectId, mesh.id);
  assert.equal(warning.code, 'CLEARCOAT_UNORM8');
  assert.match(warning.message, /Paint .*clearcoatRoughness .*8 bits/);
  m.specularIntensity = 0.25;
  assert.throws(draw, /specularIntensity .*restore/i);
});
