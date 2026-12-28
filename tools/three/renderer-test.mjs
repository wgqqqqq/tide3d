// Node 22.15+. Verify the public renderer and the real SceneSync transfer
// independently of GPU availability. Only the device boundary is substituted.
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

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
let frame,
  accept = true;
const backend = {
  free() {},
  upload(id, vertices) {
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
for (const format of [caps.DEPTH_COMPONENT24, caps.SRGB8_ALPHA8, caps.RGBA8])
  assert.deepEqual(
    caps.getInternalformatParameter(caps.RENDERBUFFER, format, caps.SAMPLES),
    new Int32Array(),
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
draw();
assert.deepEqual(counts(), [2, 1, 12]);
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
box.material.map = new T.Texture();
assert.throws(() => renderer.render(box, camera), /untextured RGB/);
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
assert.throws(() => renderer.render(box, camera), /linear channels/);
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
assert.throws(() => renderer.render(scene, camera), /unsupported material/);
renderer.dispose();
console.log(
  'Renderer sizing, viewport, default target, counters, Object3D and vertex colours passed.',
);
