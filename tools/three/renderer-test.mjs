// Node 22.15+. Verify the public renderer and the real SceneSync transfer
// independently of GPU availability. Only the device boundary is substituted.
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { GpuFlow } from '../../packages/engine/gpu-flow.js';

const core = resolve(process.env.THREE_DIR || '../three.js', 'build/three.core.js');
registerHooks({
  resolve(name, context, next) {
    if (name === './three.core.js') return { shortCircuit: true, url: pathToFileURL(core).href };
    if (name === './backend.js')
      return { shortCircuit: true, url: new URL('./native/binding.js', import.meta.url).href };
    return next(name, context);
  },
});
const T = await import('../../packages/three/index.js');
const { requiresScenePass } = await import('../../packages/three/targets.js');
let frame,
  accept = true;
const backend = {
  free() {},
  uploads: [],
  upload(id, vertices, indices, w, h, data, map) {
    backend.uploads.push({ id, indices, w, h, data, map });
    backend.vertices = vertices;
  },
  remove() {},
  sync: () => 0,
  path: () => 'Direct',
  draws: () => 1,
  instances: () => 1,
  dispatches: () => 0,
  adapter: () => 'Test',
  render(width, height, view, palette) {
    backend.palette = palette;
    backend.view = view;
    frame = [width, height, view[19]];
    return accept;
  },
};
globalThis.__tideHost = { native: true, init() {}, connect: () => backend };
globalThis.innerWidth = 840;
globalThis.innerHeight = 320;
const canvas = { width: 2, height: 3, style: {} };
const renderer = new T.WebGLRenderer({ canvas });
await renderer.ready;
const rect = new T.Vector4();
const size = new T.Vector2();
assert.deepEqual(renderer.getViewport(rect).toArray(), [0, 0, 2, 3]);
renderer.setSize(210, 100);
renderer.setDrawingBufferSize(101, 55, 1.5);
assert.deepEqual(canvas.style, { width: '210px', height: '100px' });
assert.deepEqual(renderer.getSize(size).toArray(), [101, 55]);
assert.deepEqual(renderer.getDrawingBufferSize(size).toArray(), [151, 82]);
assert.equal(renderer.getPixelRatio(), 1.5);
assert.deepEqual(renderer.getCurrentViewport(rect).toArray(), [0, 0, 840, 320]);
globalThis.__tideHost.native = false;
assert.deepEqual(renderer.getCurrentViewport(rect).toArray(), [0, 0, 151, 82]);
renderer.setViewport(renderer.getViewport(rect));
renderer.setViewport(0, 0, 101, 55);
assert.throws(() => renderer.setViewport(0, 0, 10, 10), /full canvas/);
assert.throws(() => renderer.setDrawingBufferSize(10, NaN, 2), RangeError);
assert.throws(() => renderer.setDrawingBufferSize(10, 10, 0), RangeError);
assert.equal(renderer.getPixelRatio(), 1.5);
assert.deepEqual(renderer.getViewport(rect).toArray(), [0, 0, 101, 55]);
assert.deepEqual(renderer.getCurrentViewport(rect).toArray(), [0, 0, 151, 82]);
const caps = renderer.getContext();
for (const format of [caps.DEPTH_COMPONENT24, caps.SRGB8_ALPHA8, caps.RGBA8, caps.RGBA16F])
  assert.deepEqual(
    caps.getInternalformatParameter(caps.RENDERBUFFER, format, caps.SAMPLES),
    new Int32Array(format === caps.DEPTH_COMPONENT24 ? [] : [4]),
  );
assert.throws(() => caps.getInternalformatParameter(0, 0, 0), RangeError);
assert.equal(renderer.getRenderTarget(), null);
renderer.setRenderTarget(null);
assert.throws(() => renderer.setRenderTarget({}), /default render target/);
assert.throws(() => renderer.setRenderTarget(null, 1), /default render target/);
renderer.setClearColor(0x354670);
renderer.setClearAlpha(renderer.getClearAlpha());
assert.throws(() => renderer.setClearAlpha(0.5), /opaque/);
assert.throws(() => renderer.setClearColor(0xffffff, 0), /opaque/);
assert.equal(renderer.getClearColor(new T.Color()).getHex(), 0x354670);
assert.equal(renderer.getClearAlpha(), 1);

const scene = new T.Scene();
scene.add(new T.Mesh(new T.BoxGeometry(), new T.MeshBasicMaterial()));
const camera = new T.PerspectiveCamera();
camera.position.z = 5;
const draw = () => renderer.render(scene, camera);
const { info } = renderer;
const counts = () => [info.render.frame, info.render.calls, info.render.triangles];
draw();
assert.deepEqual(frame, [151, 82, 0x354670]);
assert.equal(info.tide.nodesVisited, 2);
assert.equal(info.tide.transferCalls, 3);
assert(info.tide.transferBytes > info.tide.geometryBytes && info.tide.geometryBytes > 0);
draw();
assert.deepEqual(counts(), [2, 1, 12]);
assert.equal(info.tide.transferCalls, 1);
assert.equal(info.tide.geometryBytes, 0);
info.autoReset = false;
draw();
assert.deepEqual(counts(), [3, 2, 24]);
accept = false;
draw();
assert.deepEqual(counts(), [3, 2, 24]);
info.reset();
assert.deepEqual(counts(), [3, 0, 0]);
assert.equal(info.tide.instances, 1);
accept = true;
draw();
assert.deepEqual(counts(), [4, 1, 12]);
// A single object is a valid root. The renderer still requires a camera.
const box = scene.children[0];
scene.remove(box);
renderer.render(box, camera);
assert.deepEqual(counts(), [5, 2, 24]);
assert.throws(() => renderer.render({}, camera), /Object3D/);
const rgb = new T.BufferAttribute(
  new Uint8Array(box.geometry.attributes.position.count * 3),
  3,
  true,
);
rgb.setXYZ(0, 1, 0, 128 / 255);
box.material.vertexColors = true;
box.geometry.setAttribute('color', rgb);
renderer.render(box, camera);
assert.equal(backend.palette[3], 16);
function unpack() {
  const a = backend.vertices[6],
    b = backend.vertices[7];
  return [a & 65535, b & 65535, (a >>> 16) | ((b >>> 16) << 8)];
}
assert.deepEqual(unpack(), [65535, 0, 32896]);
renderer.render(box, camera);
assert.equal(renderer.info.tide.geometryUploads, 0);
rgb.setXYZ(0, 0, 1, 1);
rgb.needsUpdate = true;
renderer.render(box, camera);
assert.equal(renderer.info.tide.geometryUploads, 1);
assert.deepEqual(unpack(), [0, 65535, 65535]);
const texture = new T.DataTexture(Uint8Array.of(100, 120, 140, 188), 1, 1);
box.material.map = texture;
box.material.alphaTest = 0.4;
box.material.transparent = true;
box.material.opacity = 0.5;
box.material.depthWrite = false;
renderer.render(box, camera);
assert.equal(backend.palette[3], 16 | 32 | 64 | (127 << 8) | (102 << 16));
assert.equal(backend.vertices[5], (255 << 8) | (255 << 16));
assert.ok(Math.abs(backend.vertices[3]) >= 3);
assert.equal(backend.uploads.at(-1).w, 1);
assert.equal(renderer.info.tide.textureBytes, 4);
const other = new T.Mesh(new T.PlaneGeometry(), new T.MeshBasicMaterial({ map: texture }));
scene.add(box, other);
renderer.render(scene, camera);
assert.equal(backend.uploads.at(-1).w, 0);
assert.equal(backend.uploads.at(-1).map, backend.uploads.at(-2).map);
assert.equal(renderer.info.tide.textureReuses, 1);
texture.needsUpdate = true;
renderer.render(scene, camera);
assert.equal(renderer.info.tide.textureReuses, 1);
assert.equal(renderer.info.tide.textureUploads, 1);
assert.notEqual(backend.uploads.at(-1).map, backend.uploads.at(-3).map);
scene.clear();
box.material.alphaTest = 0;
box.material.transparent = false;
box.material.opacity = 1;
box.material.depthWrite = true;
box.material.map = null;
box.geometry.deleteAttribute('color');
renderer.render(box, camera);
assert.equal(backend.palette[3], 0);
// Diagnostics must be explicit and leave the source material tree untouched.
const color = new T.BufferAttribute(
  new Float32Array(3 * box.geometry.attributes.position.count),
  3,
);
color.setXYZ(0, 1.25, 0, -0.2);
box.geometry.setAttribute('color', color);
renderer.render(box, camera);
// HDR vertex color and front-face winding occupy independent flag bits.
assert.equal(backend.palette[4], 512 | 2048);
assert.deepEqual(unpack(), [20480, 0, 0]);
const map = new T.Texture();
box.material.map = map;
scene.add(box, new T.Mesh(new T.PlaneGeometry(), new T.ShaderMaterial()));
renderer.diagnostics = true;
renderer.render(scene, camera);
assert.deepEqual(unpack(), [65535, 0, 0]);
assert.deepEqual(renderer.info.tide.diagnostics, { skipped: 1, simplified: 1 });
assert.equal(box.material.map, map);
assert.equal(color.getX(0), 1.25);
renderer.diagnostics = false;
assert.equal(renderer.shaderPolicy, 'strict');
assert.throws(() => renderer.render(scene, camera), /target_layer/);
renderer.shaderPolicy = 'legacy';
renderer.render(scene, camera);
assert.equal(renderer.info.tide.bakedShaders, 1);
scene.children[1].material.fragmentShader = 'void main() { discard; }';
assert.throws(() => renderer.render(scene, camera), /unsupported material/);
renderer.shaderPolicy = 'strict';
scene.clear();
const sector = new T.BufferGeometry();
sector.setAttribute(
  'position',
  new T.Float32BufferAttribute([0, 0, 0, 1, 0, 0, 0, 1, 0, 2, 2, 0, 3, 3, 0], 3),
);
sector.setIndex([2, 0, 1]);
const part = new T.Mesh(sector, new T.MeshBasicMaterial());
scene.add(part);
renderer.render(scene, camera);
assert.equal(renderer.info.tide.verticesSaved, 2);
assert.equal(backend.vertices.length, 24);
assert.deepEqual(Array.from(backend.uploads.at(-1).indices), [0, 1, 2]);
assert.deepEqual(Array.from(backend.vertices.slice(0, 3)), [0, 1, 0]);
assert.deepEqual(Array.from(sector.index.array), [2, 0, 1]);
part.position.x = 100;
renderer.render(scene, camera);
assert.equal(renderer.info.tide.culled, 1);
part.frustumCulled = false;
renderer.render(scene, camera);
assert.equal(renderer.info.tide.culled, 0);
// Keep both geometry and the texture resident when only the view changes.
const fixed = new T.Scene();
const tile = new T.DataTexture(new Uint8Array([230, 160, 30, 255]), 1, 1);
tile.needsUpdate = true;
const resident = new T.Mesh(new T.BoxGeometry(), new T.MeshBasicMaterial({ map: tile }));
fixed.add(resident);
renderer.render(fixed, camera);
assert.equal(info.tide.textureBytes, 4);
assert(info.tide.geometryBytes > 0);
const payload = [];
for (const x of [0, 0.4]) {
  camera.position.x = x;
  renderer.render(fixed, camera);
  const t = info.tide;
  payload.push(t.transferBytes);
  assert.deepEqual(
    [t.nodesVisited, t.transferCalls, t.geometryBytes, t.textureBytes],
    [2, 1, 0, 0],
  );
}
assert.equal(payload[0], payload[1]);
assert(payload[0] > 0);
// Two script writes before render, one changed transform stream.
resident.position.x = 0.1;
resident.position.x = 0.3;
renderer.render(fixed, camera);
assert.equal(info.tide.transferCalls, 2);
assert.equal(info.tide.transferBytes, payload[0] + 19 * 4);
console.log('Static/camera-only payload per frame:', payload[0], 'bytes');
// A spot and a point share a batch. Parent transforms, target edits and ACES
// must survive without replacing the resident mesh.
const rig = new T.Group();
const aim = new T.Group();
const spot = new T.SpotLight(0xffffff, 3, 19, 0.75, 0.25, 1);
const point = new T.PointLight(0xff0000, 2, 18);
fixed.add(rig, aim, point);
rig.add(spot);
rig.position.set(1, 3, 5);
spot.position.set(2, 4, 6);
aim.add(spot.target);
aim.position.set(1, 0, 2);
spot.target.position.set(-2, 1, 3);
renderer.toneMapping = T.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.25;
const relight = () => renderer.render(fixed, camera);
relight();
assert.deepEqual(
  Array.from(backend.view.slice(56)),
  [-16777216, 3, 3, 7, 11, 19, -1, 1, 5, 0.75, 0.25, 1, 0xff0000, 2, 0, 0, 0, 18, -2, 1.25, -5, 1],
);
aim.position.x += 2;
relight();
assert.equal(backend.view[62], 1);
assert.equal(info.tide.geometryBytes, 0);
spot.target.removeFromParent();
spot.target.position.x = 4;
relight();
assert.equal(backend.view[62], 4);
for (const [key, invalid, message] of [
  ['map', new T.Texture(), /SpotLight.map/],
  ['angle', 0, /SpotLight.angle/],
  ['angle', Math.PI, /SpotLight.angle/],
  ['penumbra', 1.2, /SpotLight.penumbra/],
  ['decay', -1, /decay/],
  ['distance', -1, /distance/],
  ['intensity', NaN, /intensity/],
  ['target', spot, /distinct finite target/],
]) {
  const valid = spot[key];
  spot[key] = invalid;
  assert.throws(relight, message);
  spot[key] = valid;
}
// A projected spot has its own perspective shadow camera. Its texture
// persists while the light moves and is replaced only on image updates.
renderer.toneMapping = T.NeutralToneMapping;
spot.castShadow = true;
relight();
assert.equal(backend.view[33], 0);
renderer.shadowMap.enabled = true;
relight();
assert.equal(backend.view[33], -512);
assert.deepEqual(Array.from(backend.view.slice(-4)), [-3, 1.25, -5, 1]);
assert.equal(info.tide.samples, 1);
let uploads = 0,
  projectorDrops = 0;
backend.projector_image = (w, h, p, srgb) => {
  if (!w) {
    assert.deepEqual([w, h, p.length, srgb], [0, 0, 0, false]);
    projectorDrops++;
    return;
  }
  assert.deepEqual([w, h, p.length, srgb], [1, 1, 4, true]);
  uploads++;
};
spot.map = new T.DataTexture(new Uint8Array([0, 80, 120, 255]), 1, 1);
spot.map.colorSpace = T.SRGBColorSpace;
relight();
assert.equal(backend.view[33], -8704);
const beforeProjection = backend.view.slice(37, 53);
spot.target.position.x -= 1;
relight();
assert.notDeepEqual(backend.view.slice(37, 53), beforeProjection);
assert.equal(uploads, 1);
spot.map.needsUpdate = true;
relight();
assert.equal(uploads, 2);
const conflict = new T.SpotLight();
conflict.castShadow = true;
fixed.add(conflict);
relight();
assert.equal(backend.view[33], -8704);
conflict.map = spot.map;
assert.throws(relight, /only one SpotLight.map/);
fixed.remove(conflict);
spot.map = null;
spot.castShadow = false;
renderer.shadowMap.enabled = false;
renderer.toneMapping = T.ACESFilmicToneMapping;
relight();
assert.equal(backend.view[33], 0);
for (let i = 0; i < 6; i++) fixed.add(new T.SpotLight());
relight();
assert.equal(backend.view.length, 56 + 7 * 12 + 6 + 2 + 2);
assert.equal(projectorDrops, 1);
fixed.add(new T.PointLight());
assert.throws(relight, /at most 8/);
spot.visible = false;
relight();
assert.equal(backend.view.length, 56 + 6 * 12 + 2 * 6 + 2 + 2);

// Warmup and camera targets share one autonomous batch, even for unlit streaks.
const streaks = new T.InstancedMesh(new T.BoxGeometry(), new T.MeshBasicMaterial(), 2);
const streams = new T.Scene().add(streaks);
assert.equal(requiresScenePass(streams), false);
const particles = new Float32Array([1, 2, 3, 0, -1, -2, 0, -3]);
const flow = new GpuFlow({ bounds: [-4, -4, 4, 4], particles }).bind(streaks);
assert.equal(requiresScenePass(streams), true);
const calls = [];
let attachment;
Object.assign(backend, {
  sync: () => assert.fail('bound instances must not upload CPU matrices'),
  sync_autonomous(id, slot, bounds, rows) {
    assert.equal(this, backend);
    assert.deepEqual(rows, particles);
    calls.push(['sync', id]);
    return 48;
  },
  seek_autonomous(id, tick) {
    assert.equal(this, backend);
    calls.push(['seek', id, tick]);
    return 0;
  },
  target_buffer() {},
  target_image(id) {
    attachment = id;
  },
  target_draw: () => assert.fail('bound instances require the scene pipeline'),
  target_scene(id) {
    assert.equal(id, attachment);
    calls.push(['target']);
    return true;
  },
  target_release() {},
});
const beforeWarmup = counts();
flow.step(3);
assert.ok(renderer.compile(streams, camera).has(streaks.material));
const batch = backend.uploads.at(-1).id;
// Geometry prewarming never consumes a simulation revision. The first real
// view submits the latest tick directly, even after multiple compile calls.
assert.deepEqual(calls, []);
flow.step();
assert.ok((await renderer.compileAsync(streams, camera)).has(streaks.material));
assert.deepEqual(calls, []);
assert.deepEqual(counts(), beforeWarmup);
renderer.setRenderTarget(new T.WebGLRenderTarget(32, 32));
renderer.render(streams, camera);
assert.deepEqual(calls, [['sync', batch], ['seek', batch, 4], ['target']]);
assert.equal(info.tide.instanceBytes, 48);
flow.restart();
renderer.render(streams, camera);
assert.deepEqual(calls.slice(3), [['seek', batch, 0], ['target']]);
assert.equal(info.tide.boundInstances, 2);
assert.equal(info.tide.instanceBytes, 0);
flow.dispose();
assert.equal(requiresScenePass(streams), false);
renderer.dispose();
console.log(
  'Renderer sizing, viewport, default target, counters, Object3D and vertex colours passed.',
);
