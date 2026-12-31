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

async function fixture(t, { tree = true, patches = true } = {}) {
  const scene = new T.Scene();
  const geometry = new T.BoxGeometry();
  const material = new T.MeshStandardMaterial();
  const meshes = Array.from({ length: 20 }, () => new T.Mesh(geometry, material));
  scene.add(...meshes);
  const camera = new T.PerspectiveCamera(60, 1, 0.1, 100);
  camera.position.z = 8;
  const target = surface();
  const host = { changes: true, cameras: [], order: [], tests: [], shader: true, accept: true };
  host.packets = [];
  host.revision = 0;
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
      executeWorld(count, rows) {
      const slots = (host.slots ??= []);
      slots.length = count;
      for (let i = 0; i < rows.length; ) {
        slots[rows[i]] = rows[i + 2];
        const n = rows[i + 3];
        i += 4 + 4 * (n < 0 ? -1 - n : n);
      }
      return [0, 0, 0, 0];
    },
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
    target_scene_materials(id, view, base, count, data) {
      host.packets.push({ id, base, count, data: [...data] });
      if (base && (base !== host.revision || id !== host.target)) return 0;
      const table = new Float32Array(8 * count);
      if (base) {
        table.set(host.rows.subarray(0, table.length));
        for (let i = 0; i < data.length; i += 9)
          table.set(data.subarray(i + 1, i + 9), 8 * data[i]);
      } else {
        assert.equal(data.length, table.length);
        table.set(data);
      }
      if (!this.target_scene(id, view, table)) return false;
      host.target = id;
      host.rows = table;
      return ++host.revision;
    },
    render: () => true,
    free() {},
  };
  if (!tree) delete backend.createTransformTree;
  if (!patches) delete backend.target_scene_materials;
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
  assert.deepEqual(host.packets.map((p) => p.data.length), [8, 0, 0, 0]);
});

test('view changes, attachment replacement and canvas output start fresh plans', async (t) => {
  const { draw, target, camera, meshes, host } = await fixture(t);
  function warm(dest = target, eye = camera) {
    assert.equal(draw(dest, eye).frameReused, 0);
    if (dest) assert.equal(host.packets.at(-1).base, 0);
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
  const { draw, target, meshes, material, host } = await fixture(t);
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
  assert.equal(host.packets.length, 3);
  material.depthWrite = false;
  assert.throws(draw, /depth-writing/);
  material.depthWrite = true;
  delete target.tideCameraOutput;
  assert.equal(draw().frameScanned, 20);
  assert.equal(draw().frameCaptured, 20);
  assert.equal(draw().frameReused, 20);
});

test('opaque camera data skips a non-writing sky without relaxing color-depth validation', async (t) => {
  const { draw, scene, target, meshes } = await fixture(t);
  const sky = new T.Mesh(
    new T.SphereGeometry(50, 8, 4),
    new T.ShaderMaterial({ side: T.BackSide, depthWrite: false }),
  );
  scene.add(sky);
  const seen = [];
  target[observeDraw] = (object) => seen.push(object);
  target.opaqueOnly = true;
  for (const layout of ['normal-material', 'reflectance-depth']) {
    target.tideCameraOutput = layout;
    draw();
    assert.deepEqual(seen.splice(0), meshes);
  }
  // A shader writing depth must supply valid camera data or be rejected.
  sky.material.depthWrite = true;
  assert.throws(draw, /depth-writing/);
  sky.material.depthWrite = false;
  delete target.opaqueOnly;
  target.tideCameraOutput = 'color-depth';
  assert.throws(draw, /depth-writing/);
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
      host.onCamera = () => { throw Error('camera interrupted'); };
      assert.throws(draw, /camera interrupted/);
      host.onCamera = undefined;
    },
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
    assert.equal(host.packets.at(-1).base, 0);
    assert.equal(draw().frameCaptured, 20);
    assert.equal(draw().frameReused, 20);
    assert.equal(host.tests.at(-1).size, 20 * 6);
  }
});

for (const tree of [true, false]) {
  test(`camera lighting rows follow live JS edits, growth and truncation (native tree ${tree})`, async (t) => {
    const { draw, host, material, meshes } = await fixture(t, { tree });
    const second = material.clone(), third = material.clone();
    second.roughness = 0.25;
    third.roughness = 0.5;
    meshes[18].material = second;
    meshes[19].material = third;
    assert.equal(draw().materialBytes, 96);
    assert.equal(draw().materialBytes, 0);
    assert.equal(draw().materialBytes, 0);
    const version = second.version;
    second.roughness = 0.375;
    second.emissive.g = 1;
    assert.equal(second.version, version);
    const sparse = draw();
    assert.equal(sparse.materialEdits, 1);
    assert.equal(sparse.materialBytes, 36);
    assert.equal(host.packets.at(-1).data[0], 1);
    assert.equal(host.rows[13], 0.375);
    assert.equal(host.rows[14], 0x00ff00);
    meshes[19].material = material;
    assert.equal(draw().materialBytes, 0);
    assert.equal(host.rows.length, 16);
    meshes[19].material = third;
    assert.equal(draw().materialBytes, 36);
    assert.equal(host.rows[21], 0.5);
    meshes[18].material = third;
    meshes[19].material = second;
    assert.equal(draw().materialBytes, 72);
    assert.equal(host.rows[13], 0.5);
    assert.equal(host.rows[21], 0.375);
    for (const m of [material, second, third]) m.metalness = 0.1;
    assert.equal(draw().materialBytes, 96);
    assert.equal(host.packets.at(-1).base, 0);
  });
}

test('a stale camera revision retries once and counts both packets without drawing twice', async (t) => {
  const { draw, host, renderer } = await fixture(t);
  draw();
  draw();
  draw(); // First native frame test publishes the membership rows.
  const stable = draw();
  const frame = renderer.info.render.frame;
  host.revision++;
  const retry = draw();
  assert.equal(renderer.info.render.frame, frame + 1);
  assert.equal(host.cameras.length, frame + 1);
  assert.equal(host.packets.length, frame + 2);
  assert.equal(host.packets.at(-1).base, 0);
  assert.equal(retry.materialBytes, 32);
  assert.equal(retry.transferCalls, stable.transferCalls + 1);
  assert.equal(retry.transferBytes, stable.transferBytes + 32 + 4 * host.cameras.at(-1).view.length);
  assert.equal(draw().materialBytes, 0);
});

test('a backend without camera patches receives full rows on every draw', async (t) => {
  const { draw, host, material } = await fixture(t, { patches: false });
  assert.equal(draw().materialBytes, 32);
  assert.equal(draw().materialBytes, 32);
  material.roughness = 0.25;
  assert.equal(draw().materialBytes, 32);
  assert.equal(host.cameras.at(-1).palette[5], 0.25);
  assert.equal(host.packets.length, 0);
});

test('live and guarded batches share the current view order across a palette split and merge', async (t) => {
  const { draw, host, material, meshes } = await fixture(t);
  const live = material.clone();
  live.roughness = 0.25;
  meshes[0].material = live;
  meshes[2].geometry = new T.BoxGeometry();
  meshes[3].material = live.clone();
  meshes[3].geometry = meshes[2].geometry;
  meshes[4].material = new T.MeshStandardMaterial({ roughness: 0.75 });
  assert.equal(draw().materialSlots, 3);
  assert.equal(draw().frameCaptured, 20);
  assert.equal(draw().materialBytes, 0);
  assert.deepEqual(host.slots, [0, 1, 1, 0, 2]);
  // The first batch becomes live. Its peer on another geometry stays guarded.
  live.emissive.g = 1;
  const split = draw();
  assert.equal(split.frameReused, 19);
  assert.equal(split.materialSlots, 4);
  assert.equal(split.materialBytes, 108);
  // The replacement handle appends to draw order but its palette slot is first.
  assert.deepEqual(host.slots, [1, 1, 2, 3, 0]);
  assert.equal(host.rows[6], 0x00ff00);
  assert.equal(host.rows[22], 0);
  assert.equal(host.rows[29], 0.75);
  live.emissive.g = 0;
  const merged = draw();
  assert.equal(merged.frameReused, 19);
  assert.equal(merged.materialSlots, 3);
  assert.equal(merged.materialBytes, 72);
  assert.deepEqual(host.slots, [1, 1, 0, 2, 0]);
  assert.equal(draw().materialBytes, 0);
});

test('only net color edits leave the guarded camera rows, for one accepted draw', async (t) => {
  const { draw, host, meshes, material } = await fixture(t);
  const lamp = material.clone();
  meshes[1].material = meshes[8].material = lamp;
  material.color.setHex(0x8090ab);
  lamp.emissive.setHex(0xfa5293);
  draw();
  assert.equal(draw().frameCaptured, 20);
  draw();
  const initial = [...host.rows];
  for (let i = 0; i < 5; i++) {
    // setHex converts sRGB in place, so even this dense update fires writes.
    material.color.setHex(0x8090ab);
    lamp.emissive.setHex(0);
    lamp.emissive.setHex(0xfa5293);
    const steady = draw();
    assert.equal(steady.frameLiveChanges, 0);
    assert.equal(steady.framePreparedInstances, 20);
    assert.equal(steady.frameScanned, 0);
    assert.equal(steady.materialBytes + steady.worldBytes, 0);
    assert.deepEqual([...host.rows], initial);
  }
  lamp.emissive.setHex(0x117fbe);
  lamp.color.r = 0.5; // The same members must be classified just once.
  const changed = draw();
  assert.equal(changed.frameLiveChanges, 2);
  assert.equal(changed.frameReused, 18);
  assert.equal(changed.materialEdits, 1);
  assert.equal(host.rows[14], 0x117fbe);
  assert.equal(draw().frameScanned, 0);
  assert.equal(draw().framePreparedInstances, 20);
  assert.equal(host.tests.at(-1).size, 0);

  lamp.emissive.setHex(0);
  host.accept = false;
  draw();
  host.accept = true;
  const retry = draw();
  assert.equal(retry.frameScanned, 20);
  assert.equal(retry.materialSlots, 1);
  assert.equal(host.packets.at(-1).base, 0);
  assert.equal(draw().frameCaptured, 20);
  assert.equal(draw().frameReused, 20);
  assert.equal(host.tests.at(-1).size, 20 * 6);
});

test('visibility and winding changes take priority over same-frame color edits', async (t) => {
  const { draw, host, meshes, material, renderer } = await fixture(t);
  const lamp = material.clone();
  meshes[1].material = meshes[3].material = lamp;
  draw();
  assert.equal(draw().frameCaptured, 20);
  lamp.emissive.setHex(0x7f1234);
  host.changes = Uint32Array.of(2); // Hide one of the two edited meshes.
  const split = draw();
  assert.equal(split.frameChanges, 1);
  assert.equal(split.frameLiveChanges, 1);
  assert.equal(split.frameReused, 18);
  assert.equal(split.culled, 1);
  assert.equal(host.rows[14], 0x7f1234);

  host.changes = Uint32Array.of(6);
  assert.equal(draw().materialSlots, 1);
  host.changes = true;
  lamp.emissive.setHex(0x123456);
  const hidden = draw();
  assert.equal(hidden.frameScanned, 0);
  assert.equal(hidden.culled, 2);
  assert.equal(hidden.materialSlots, 1);
  assert.equal(renderer.info.render.triangles, 18 * 12);

  host.changes = Uint32Array.of(3);
  assert.equal(draw().frameChanges, 1);
  assert.equal(host.rows[14], 0x123456);
  meshes[1].scale.x = -1;
  lamp.emissive.setHex(0xabcdef);
  const side = host.rows[12];
  const mirrored = draw();
  assert.equal(mirrored.frameChanges, 1);
  assert.equal(mirrored.frameLiveChanges, 0);
  assert.equal(mirrored.frameScanned, 1);
  assert.notEqual(host.rows[12], side);
  assert.equal(host.rows[14], 0xabcdef);
  host.changes = true;
  assert.equal(draw().frameReused, 20);
  assert.equal(renderer.info.render.triangles, 19 * 12);
});
