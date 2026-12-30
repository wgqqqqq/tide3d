// Exercise the public renderer and both camera and shader packets without a GPU.
// Run the corresponding attachment readback with cargo test --test three_msaa -- --include-ignored.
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
        url: 'data:text/javascript,export default function init(){};export const connect=c=>c.backend',
      };
    return next(name, ctx);
  },
});
globalThis.__tideHost = { native: true };
const T = await import('./webgpu.js');

function fixture() {
  const live = new Set();
  const programs = [];
  const attachments = [];
  let packet;
  const publish = (view, palette) => {
    packet = { view: Array.from(view), palette: Array.from(palette) };
    return true;
  };
  const backend = {
    upload() {},
    remove() {},
    sync: () => 0,
    path: () => 'Direct',
    draws: () => 1,
    instances: () => 1,
    dispatches: () => 0,
    adapter: () => 'Test',
    render: (w, h, ...rest) => publish(...rest),
    target_scene: (id, ...rest) => publish(...rest),
    target_layer() {},
    target_draw: () => true,
    target_image(id, w, h, flags) {
      live.add(id);
      attachments.push({ id, w, h, flags });
    },
    target_program(vs, fs, [id, target, flags]) {
      live.add(id);
      programs.push({ fs, target, flags });
    },
    target_buffer(id) {
      live.add(id);
    },
    target_release(id) {
      assert.ok(live.delete(id));
    },
    free() {
      assert.equal(live.size, 0);
    },
  };
  const canvas = { width: 64, height: 64, backend };
  const camera = new T.PerspectiveCamera();
  camera.position.z = 3;
  return { canvas, camera, attachments, programs, packet: () => packet };
}

test('canvas, explicit target and mixed shaders choose matching attachment counts', async () => {
  const { canvas, camera, attachments, packet, programs } = fixture();
  assert.throws(() => new T.WebGLRenderer({ canvas, samples: 2 }), RangeError);
  const geometry = new T.PlaneGeometry();
  const mat = new T.MeshStandardMaterial({ alphaToCoverage: true, opacity: 0.5 });
  const other = new T.MeshStandardMaterial({ opacity: 0.5 });
  const shader = new T.ShaderMaterial({ alphaToCoverage: true });
  const scene = new T.Scene().add(
    new T.Mesh(geometry, mat),
    new T.Mesh(geometry, other),
    new T.Mesh(geometry, shader),
  );
  for (const [args, samples] of [
    [{}, 1],
    [{ antialias: true }, 4],
    [{ antialias: true, samples: 1 }, 1],
    [{ samples: 4 }, 4],
  ]) {
    const renderer = new T.WebGLRenderer({ canvas, ...args });
    await renderer.ready;
    const draw = (target, n) => {
      renderer.setRenderTarget(target);
      renderer.render(scene, camera);
      assert.equal(renderer.info.tide.samples, n);
      assert.equal(renderer.info.tide.alphaToCoverage, n === 4 ? 2 : 0);
      const { view, palette } = packet();
      assert.equal(view.includes(-5), n === 1);
      assert.equal(view.includes(16777230), n === 4);
      assert.equal(palette.length, n === 4 ? 16 : 8);
      const { flags } = programs.at(-1);
      assert.ok(flags & 128);
      assert.equal(!!(flags & (1 << 14)), n === 1);
      assert.equal(!!(flags & (1 << 15)), n === 4);
    };
    draw(null, samples);
    const target = new T.WebGLRenderTarget(8, 8);
    draw(target, 1);
    assert.equal(attachments.at(-1).flags & 64, 0);
    target.samples = 4;
    draw(target, 4);
    assert.equal(attachments.at(-1).flags & 64, 64);
    const old = attachments.at(-1).id;
    target.setSize(16, 8);
    renderer.render(scene, camera);
    assert.notEqual(attachments.at(-1).id, old);
    target.dispose();
    renderer.dispose();
  }
});

test('linear screen layers respect antialias and storage circles preserve live draw state', async () => {
  for (const antialias of [false, true]) {
    const { canvas, camera, attachments, packet } = fixture();
    const renderer = new T.WebGPURenderer({ canvas, antialias });
    await renderer.init();
    let releases = 0;
    canvas.backend.create_kernel = () => ({
      controls() {},
      submit: () => 0,
      free: () => releases++,
    });
    const centers = T.instancedArray(4, 'vec3');
    const colors = T.instancedArray(4, 'vec3');
    const material = new T.SpriteNodeMaterial();
    material.positionNode = centers.toAttribute();
    material.colorNode = T.uv().mul(colors.element(T.instanceIndex));
    material.opacityNode = T.shapeCircle();
    material.scaleNode = T.uniform(0.1);
    material.transparent = true;
    material.alphaToCoverage = true;
    const sprite = new T.Sprite(material);
    sprite.count = 4;
    sprite.frustumCulled = false;
    const scene = new T.Scene().add(sprite);
    renderer.compute(
      T.Fn(() => colors.element(T.instanceIndex).assign(T.vec3(1, 1, 1)))().compute(4),
    );
    renderer.render(scene, camera);
    assert.equal(renderer.info.tide.samples, antialias ? 4 : 1);
    assert.equal(renderer.info.tide.alphaToCoverage, +antialias);
    assert.equal(!!(attachments.at(-1).flags & 64), antialias);
    assert.equal(packet().palette[3], 32);
    assert.deepEqual(packet().view.slice(56, 59), [16777230, 0, antialias ? 7 : 6]);
    assert.equal(packet().view.at(-1), -1);
    material.alphaToCoverage = false;
    material.depthWrite = false;
    renderer.render(scene, camera);
    assert.equal(packet().palette[3], 32 | 64);
    assert.equal(packet().view[58], 6);
    assert.equal(renderer.info.tide.alphaToCoverage, 0);
    material.dispose();
    renderer.dispose();
    assert.equal(releases, 1);
  }
});

test('offscreen cutout coverage affects shader flags, cutoff and resolve behavior', async () => {
  const { canvas, camera, programs } = fixture();
  const renderer = new T.WebGLRenderer({ canvas, antialias: true });
  await renderer.ready;
  const material = new T.MeshBasicMaterial({ alphaTest: 0.25, alphaToCoverage: true });
  const geometry = new T.PlaneGeometry();
  const scene = new T.Scene().add(new T.Mesh(geometry, material));
  const target = new T.WebGLRenderTarget(8, 8, { samples: 4 });
  renderer.setRenderTarget(target);
  renderer.render(scene, camera);
  assert.equal(renderer.info.tide.samples, 4);
  assert.equal(renderer.info.tide.alphaToCoverage, 1);
  assert.ok(programs.at(-1).flags & (1 << 15));
  assert.match(programs.at(-1).fs, /fwidth/);
  target.samples = 0;
  renderer.render(scene, camera);
  assert.equal(renderer.info.tide.samples, 1);
  assert.equal(renderer.info.tide.alphaToCoverage, 0);
  assert.equal(programs.at(-1).flags & (1 << 15), 0);
  assert.doesNotMatch(programs.at(-1).fs, /fwidth/);
  assert.match(programs.at(-1).fs, /discard/);
  target.dispose();
  material.dispose();
  geometry.dispose();
  renderer.dispose();
});

test('transparent points retain their source sort center across drawRange changes', async () => {
  const { canvas, camera, packet } = fixture();
  const renderer = new T.WebGLRenderer({ canvas, antialias: true });
  await renderer.ready;
  const geometry = new T.BufferGeometry().setFromPoints([
    new T.Vector3(-0.3, 0, -1),
    new T.Vector3(0.3, 0, 1),
  ]);
  const material = new T.PointsMaterial({ transparent: true });
  const cloud = new T.Points(geometry, material);
  cloud.position.z = -2;
  const scene = new T.Scene().add(cloud);
  for (const start of [0, 1]) {
    geometry.setDrawRange(start, 1);
    renderer.render(scene, camera);
    const { view } = packet();
    assert.equal(view[56], 16777232);
    assert.equal(view[57], view.at(-5));
    assert.ok(Math.abs(view[58] - (view[14] - 2 * view[10])) < 1e-6);
  }
  renderer.dispose();
});
