// Exercise the camera and post-process paths through the public renderer.
// Only the native transform tree, visibility results and GPU sink are mocked.
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { resolve } from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';

const core = pathToFileURL(
  resolve(process.env.THREE_DIR || '../three.js', 'build/three.core.js'),
).href;
registerHooks({
  resolve(name, context, next) {
    if (name === './three.core.js') return { shortCircuit: true, url: core };
    if (name === './backend.js')
      return {
        shortCircuit: true,
        url: 'data:text/javascript,export default function init(){};export const connect=c=>c.backend',
      };
    return next(name, context);
  },
});
globalThis.__tideHost = { native: true };
const T = await import('./index.js');
const { observeDraw } = await import('./target-validation.js');
const surface = () => new T.WebGLRenderTarget(64, 64, { type: T.HalfFloatType, samples: 4 });

async function fixture(t) {
  const scene = new T.Scene();
  const geometry = new T.BoxGeometry();
  const material = new T.MeshStandardMaterial();
  const meshes = Array.from({ length: 20 }, () => new T.Mesh(geometry, material));
  scene.add(...meshes);
  const camera = new T.PerspectiveCamera(60, 1, 0.1, 100);
  camera.position.z = 8;
  const target = surface();
  const host = { changes: true, cameras: [], order: [], tests: [], shader: true, accept: true };
  const backend = {
    createTransformTree: () => ({
      scan(root) {
        root.updateMatrixWorld();
        const slots = [];
        root.traverse((o) => {
          slots.push(o);
          for (const matrix of [o.matrix, o.matrixWorld]) {
            matrix.__tideMatrixStorage = matrix.elements;
            matrix.elements.__tideMatrixStamp = 1;
          }
        });
        return { slots, nodes: slots.length, branches: [], skins: [], updates: 0 };
      },
      delta(nodes) {
        nodes[0].updateMatrixWorld();
        return { nodes: nodes.length, updates: 0 };
      },
      collect(nodes, flags, edits, layers, mask) {
        const objects = nodes.filter((o) => o.isMesh && o.visible && o.layers.mask & mask);
        return { visited: nodes.length, candidates: objects.length, objects, lights: [], skies: 0 };
      },
      matchesFrame(planes, rows) {
        host.tests.push({ planes: [...planes], size: rows.length });
        return host.changes;
      },
      executeWorld: () => [0, 0, 0, 0],
    }),
    adapter: () => 'mock',
    draws: () => 1,
    instances: () => meshes.length,
    dispatches: () => 0,
    path: () => 'Direct',
    upload() {},
    sync: () => 0,
    remove() {},
    target_image() {},
    target_program() {},
    target_buffer() {},
    target_release() {},
    target_draw(id) {
      host.order.push(id);
      if (host.shader instanceof Error) throw host.shader;
      return host.shader;
    },
    target_scene(id, view, palette) {
      host.order.push(id);
      host.cameras.push({ view: [...view], palette: [...palette] });
      host.onCamera?.();
      return host.accept;
    },
    render: () => true,
    free() {},
  };
  const renderer = new T.WebGLRenderer({ canvas: { width: 64, height: 64, backend } });
  await renderer.ready;
  t.after(() => renderer.dispose());
  function draw(destination = target, eye = camera, root = scene) {
    renderer.setRenderTarget(destination);
    renderer.render(root, eye);
    return renderer.info.tide;
  }
  return { scene, meshes, material, geometry, camera, target, renderer, host, draw };
}

test('a colour camera keeps its mesh spans across an a/b/a chain and screen resolve', async (t) => {
  const { draw, host, target, camera, meshes, renderer } = await fixture(t);
  const a = surface(), b = surface();
  const quad = new T.PlaneGeometry(2, 2);
  const copy = (source) =>
    new T.Scene().add(new T.Mesh(quad, new T.MeshBasicMaterial({ map: source.texture })));
  const bright = copy(target), horizontal = copy(a), vertical = copy(b), resolve = copy(a);
  function frame() {
    const info = draw();
    draw(a, camera, bright);
    draw(b, camera, horizontal);
    draw(a, camera, vertical);
    draw(null, camera, resolve);
    return info;
  }
  assert.equal(frame().frameScanned, 20);
  assert.equal(frame().frameCaptured, 20);
  assert.equal(frame().frameReused, 20);
  camera.position.x += 0.25;
  meshes[0].position.x = 100;
  host.changes = new Uint32Array([0]); // The first member left the view.
  const live = frame();
  assert.equal(live.frameReused, 19);
  assert.equal(live.frameChanges, 1);
  assert.equal(live.culled, 1);
  assert.equal(live.samples, 4);
  assert.equal(renderer.info.render.frame, 20);
  const [world, first, second] = host.order;
  assert.equal(new Set([world, first, second, 0]).size, 4);
  assert.deepEqual(host.order, Array(4).fill([world, first, second, first, 0]).flat());
  assert.deepEqual(host.tests.map((x) => x.size), [20 * 6, 0]);
  assert.notDeepEqual(host.tests[0].planes, host.tests[1].planes);
  assert.notDeepEqual(host.cameras[2].view, host.cameras[3].view);
  for (const packet of host.cameras) assert.equal(packet.palette.length, 8);
});

test('view changes, attachment replacement and canvas output start fresh plans', async (t) => {
  const { draw, target, camera, meshes } = await fixture(t);
  function warm(dest = target, eye = camera) {
    assert.equal(draw(dest, eye).frameReused, 0);
    assert.equal(draw(dest, eye).frameCaptured, 20);
    assert.equal(draw(dest, eye).frameReused, 20);
  }
  warm();
  warm(surface());
  warm();
  warm(target, camera.clone());
  warm();
  camera.layers.enable(3);
  warm();
  target.texture.needsUpdate = true;
  warm();
  target.samples = 1;
  warm();
  target.setSize(32, 16);
  assert.equal(Object.hasOwn(meshes[0], 'boundingSphere'), false);
  warm();
  warm(null);
  warm();
  target.dispose();
  assert.equal(Object.hasOwn(meshes[0], 'boundingSphere'), false);
  warm();
});

test('disposal during capture cannot publish a stale plan to the next canvas view', async (t) => {
  const { draw, host, target, meshes } = await fixture(t);
  draw();
  host.onCamera = () => target.dispose();
  assert.equal(draw().frameCaptured, 0);
  host.onCamera = undefined;
  assert.equal(Object.hasOwn(meshes[0], 'boundingSphere'), false);
  assert.equal(draw(null).frameScanned, 20);
  assert.equal(draw(null).frameCaptured, 20);
  assert.equal(draw(null).frameReused, 20);
  assert.equal(draw().frameScanned, 20);
});

test('swapping scenes and editing the hierarchy drops the previous camera membership', async (t) => {
  const { draw, scene, camera, target, meshes } = await fixture(t);
  draw();
  draw();
  assert.equal(draw().frameReused, 20);
  const other = scene.clone();
  assert.equal(draw(target, camera, other).frameReused, 0);
  assert.equal(Object.hasOwn(meshes[0], 'boundingSphere'), false);
  draw();
  draw();
  assert.equal(draw().frameReused, 20);
  scene.remove(meshes[0]);
  const edited = draw();
  assert.equal(edited.frameScanned, 19);
  assert.equal(edited.frameTopologyInvalidations, 1);
  assert.equal(Object.hasOwn(meshes[0], 'boundingSphere'), false);
});

test('observer callbacks and special camera outputs always see full classification', async (t) => {
  const { draw, target, meshes, material } = await fixture(t);
  draw();
  draw();
  assert.equal(draw().frameReused, 20);
  const seen = [];
  target[observeDraw] = (object) => seen.push(object);
  for (let i = 0; i < 3; i++) assert.equal(draw().frameScanned, 20);
  assert.deepEqual(seen, [...meshes, ...meshes, ...meshes]);
  delete target[observeDraw];
  target.tideCameraOutput = 'color-depth';
  for (let i = 0; i < 3; i++) assert.equal(draw().frameScanned, 20);
  material.depthWrite = false;
  assert.throws(draw, /depth-writing/);
  material.depthWrite = true;
  delete target.tideCameraOutput;
  assert.equal(draw().frameScanned, 20);
  assert.equal(draw().frameCaptured, 20);
  assert.equal(draw().frameReused, 20);
});

test('resource disposal, direct edits and rejected passes invalidate retained targets', async (t) => {
  const { draw, host, target, geometry, material, camera, meshes } = await fixture(t);
  const screen = new T.Scene().add(
    new T.Mesh(new T.PlaneGeometry(), new T.MeshBasicMaterial({ map: target.texture })),
  );
  draw();
  draw();
  assert.equal(draw().frameReused, 20);
  const palette = host.cameras.at(-1).palette;
  material.roughness = 0.3;
  assert.equal(draw().frameInputInvalidations, 1);
  assert.notDeepEqual(host.cameras.at(-1).palette, palette);
  const replacement = new T.MeshStandardMaterial();
  for (const mesh of meshes) mesh.material = replacement;
  draw();
  draw();
  assert.equal(draw().frameReused, 20);
  for (const invalidate of [
    () => geometry.dispose(),
    () => {
      host.shader = false;
      draw(null, camera, screen);
      host.shader = true;
    },
    () => {
      host.shader = Error('shader interrupted');
      assert.throws(() => draw(null, camera, screen), /shader interrupted/);
      host.shader = true;
    },
    () => {
      host.accept = false;
      draw();
      host.accept = true;
    },
  ]) {
    invalidate();
    assert.equal(Object.hasOwn(meshes[0], 'boundingSphere'), false);
    assert.equal(draw().frameScanned, 20);
    assert.equal(draw().frameCaptured, 20);
    assert.equal(draw().frameReused, 20);
    assert.equal(host.tests.at(-1).size, 20 * 6);
  }
});
