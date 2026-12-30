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

test('node material fog runs before tone mapping while WebGL built-ins keep display fog', async () => {
  const { canvas, camera, packet } = fixture();
  const renderer = new T.WebGLRenderer({ canvas, antialias: true });
  await renderer.ready;
  const scene = new T.Scene();
  scene.fog = new T.Fog(0x777777, 1, 10);
  const geometry = new T.BoxGeometry();
  scene.add(
    new T.Mesh(geometry, new T.MeshPhongNodeMaterial()),
    new T.Mesh(geometry, new T.MeshPhongMaterial()),
  );
  renderer.toneMappingExposure = 0.75;
  for (const [mode, tag] of [
    [T.LinearToneMapping, -6],
    [T.ReinhardToneMapping, -7],
    [T.ACESFilmicToneMapping, -2],
    [T.NeutralToneMapping, -3],
  ]) {
    renderer.toneMapping = mode;
    renderer.render(scene, camera);
    const { view } = packet();
    assert.deepEqual(view.slice(-4), [tag, 0.75, -5, 4]);
    assert.deepEqual(view.slice(-10, -4), [16777230, 0, 4, 0, 0, 0]);
  }
  scene.fog = null;
  renderer.render(scene, camera);
  assert.equal(packet().view.includes(16777230), false);
  renderer.dispose();
});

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
    const source = new T.Vector4(0, 0, -2, 1)
      .applyMatrix4(camera.matrixWorldInverse)
      .applyMatrix4(camera.projectionMatrix);
    assert.ok(Math.abs(view[58] + view[59] - source.z) < 1e-12);
  }
  renderer.dispose();
});

test('double-sided transparent objects share a palette and keep their own winding', async () => {
  const { canvas, camera, packet } = fixture();
  const renderer = new T.WebGLRenderer({ canvas });
  await renderer.ready;
  const geometry = new T.BoxGeometry();
  const material = new T.MeshBasicMaterial({ transparent: true, side: T.DoubleSide });
  const a = new T.Mesh(geometry, material);
  const b = new T.Mesh(geometry, material);
  const mirrored = new T.Group().add(b);
  mirrored.scale.x = -1;
  const scene = new T.Scene().add(a, mirrored);
  const draw = () => {
    renderer.render(scene, camera);
    assert.equal(material.side, T.DoubleSide);
    assert.equal(packet().palette.length, 8);
    return packet().view;
  };
  const first = draw();
  assert.equal(renderer.info.tide.transparentDoublePasses, 2);
  assert.deepEqual(first.slice(56, 68), [
    16777242,
    first.at(-9),
    1,
    0,
    0,
    0,
    16777242,
    first.at(-5),
    -1,
    0,
    0,
    0,
  ]);
  material.forceSinglePass = true;
  assert.equal(draw().includes(16777242), false);
  assert.equal(renderer.info.tide.transparentDoublePasses, 0);
  assert.equal(renderer.info.tide.geometryUploads, 0);
  material.forceSinglePass = false;
  mirrored.scale.x = 1;
  assert.equal(draw()[64], 1);
  assert.equal(renderer.info.tide.geometryUploads, 0);
  material.wireframe = true;
  assert.equal(draw().includes(16777242), false);
  material.wireframe = false;
  material.transparent = false;
  assert.equal(draw().includes(16777242), false);
  renderer.dispose();
});

test('transparent order retains sub-float keys and the aggregate instance sphere', async () => {
  const { canvas, camera, packet } = fixture();
  const renderer = new T.WebGLRenderer({ canvas });
  await renderer.ready;
  const geometry = new T.BoxGeometry();
  const material = new T.MeshBasicMaterial({ transparent: true, depthWrite: false });
  const mesh = new T.Mesh(geometry, material);
  const group = new T.Group();
  const instances = new T.InstancedMesh(geometry, material, 2);
  instances.setMatrixAt(0, new T.Matrix4().makeTranslation(0, 0, 1));
  instances.setMatrixAt(1, new T.Matrix4().makeTranslation(0, 0, -1));
  group.add(mesh, instances);
  const scene = new T.Scene().add(group);
  group.renderOrder = 1 + 1e-9;
  mesh.renderOrder = 1 - 1e-9;
  instances.renderOrder = 1;
  const depths = [];
  for (const z of [-1e-9, 1e-9]) {
    mesh.position.z = z;
    renderer.render(scene, camera);
    const { view } = packet();
    assert.equal(view.at(-1), -2);
    assert.equal(view[56], 16777232);
    assert.equal(view[62], 16777232);
    assert.equal(view[58], view[64]); // indistinguishable without residuals
    assert.ok(Math.abs(view[60] - 1e-9) < 1e-15);
    assert.ok(Math.abs(view[61] + 1e-9) < 1e-15);
    const center = new T.Vector4()
      .set(0, 0, 0, 1)
      .applyMatrix4(camera.matrixWorldInverse)
      .applyMatrix4(camera.projectionMatrix);
    assert.ok(Math.abs(view[64] + view[65] - center.z) < 1e-12);
    depths.push(view[59] - view[65]);
  }
  assert.ok(depths[0] > 0 && depths[1] < 0);
  renderer.dispose();
});

test('only WebGPU mixes glass with ordinary transparent draws in the same camera', async () => {
  for (const Renderer of [T.WebGPURenderer, T.WebGLRenderer]) {
    const { canvas, camera, packet } = fixture();
    const renderer = new Renderer({ canvas, antialias: true });
    await renderer.ready;
    const backend = canvas.backend;
    let winding;
    backend.physical_maps = (_id, _maps, params) => (winding = params[57]);
    backend.pbr_image = backend.pbr_maps = () => {};
    const geometry = new T.PlaneGeometry();
    const glass = new T.MeshPhysicalMaterial({ transmission: 1, side: T.DoubleSide });
    const pane = new T.Mesh(geometry, glass);
    const tint = new T.Mesh(geometry, new T.MeshBasicMaterial({ transparent: true }));
    const scene = new T.Scene().add(tint, pane);
    const mixed = Renderer === T.WebGPURenderer;
    function check(scale, interleave) {
      renderer.transmissionResolutionScale = scale;
      renderer.render(scene, camera);
      const { view } = packet();
      const index = view.indexOf(16777234);
      if (scale !== 1 || interleave)
        assert.deepEqual(view.slice(index, index + 6), [16777234, scale, +interleave, 0, 0, 0]);
      else assert.equal(index, -1);
      assert.equal(renderer.info.tide.transmissionLayers, 1);
    }
    check(1, mixed);
    assert.equal(winding, 1);
    tint.visible = false;
    check(1, false);
    check(0.5, false);
    tint.visible = true;
    check(0.5, mixed); // Restore the hidden tint batch before counting uploads.
    glass.transparent = true;
    pane.scale.x = -1;
    for (const single of [false, true, false]) {
      glass.forceSinglePass = single;
      check(0.5, mixed);
      assert.equal(winding, single ? -1 : -2);
      assert.equal(renderer.info.tide.transparentDoublePasses, single ? 0 : 1);
      assert.equal(renderer.info.tide.geometryUploads, 0);
    }
    pane.visible = false;
    renderer.render(scene, camera);
    assert.equal(packet().view.includes(16777234), false);
    assert.equal(renderer.info.tide.transmissionLayers, 0);
    renderer.dispose();
  }
});

test('transmission scale, layer budget and PMREM sky track the active view', async () => {
  const { canvas, camera, packet } = fixture();
  const renderer = new T.WebGLRenderer({ canvas, antialias: true });
  await renderer.ready;
  const backend = canvas.backend;
  backend.physical_maps = backend.environment_image = backend.environment_light = () => {};
  backend.pbr_image = backend.pbr_maps = backend.environment_hdr = () => {};
  const texture = new T.DataTexture(new Uint16Array(8), 2, 1, T.RGBAFormat, T.HalfFloatType);
  texture.mapping = T.EquirectangularReflectionMapping;
  const env = new T.PMREMGenerator(renderer).fromEquirectangular(texture);
  const scene = new T.Scene();
  scene.background = scene.environment = env.texture;
  scene.backgroundBlurriness = 0.5;
  renderer.toneMapping = T.NeutralToneMapping;
  const geometry = new T.PlaneGeometry();
  const material = new T.MeshPhysicalMaterial({ transmission: 1 });
  for (let i = 0; i < 9; i++) {
    const mesh = new T.Mesh(geometry, material);
    mesh.position.z = -i;
    scene.add(mesh);
  }
  renderer.transmissionResolutionScale = 0.5;
  renderer.render(scene, camera);
  assert.equal(renderer.info.tide.transmissionBatches, 9);
  assert.equal(renderer.info.tide.transmissionLayers, 8);
  const { view } = packet();
  const sky = view.indexOf(16777218);
  assert.deepEqual(view.slice(sky, sky + 6), [16777218, 1, -1, 0.5, 1, 0]);
  assert.equal(view[view.indexOf(16777234) + 1], 0.5);
  assert.ok(view.includes(-3));
  for (const invalid of [0, -1, NaN, Infinity, 1.01]) {
    renderer.transmissionResolutionScale = invalid;
    assert.throws(() => renderer.render(scene, camera), /transmissionResolutionScale/);
  }
  renderer.transmissionResolutionScale = 1;
  scene.backgroundBlurriness = 0;
  renderer.render(scene, camera);
  assert.equal(packet().view.includes(16777234), false);
  assert.deepEqual(packet().view.slice(sky, sky + 6), [16777218, 1, -1, 0, 1, 0]);
  const faces = Array.from({ length: 6 }, () => new T.DataTexture(new Uint8Array(4), 1, 1));
  const cube = new T.CubeTexture(faces);
  scene.background = scene.environment = cube;
  scene.backgroundBlurriness = 0.5;
  renderer.render(scene, camera);
  assert.deepEqual(packet().view.slice(sky, sky + 6), [16777218, 1, -1, 0.5, 0, 0]);
  scene.add(new T.Mesh(geometry, new T.MeshBasicMaterial({ envMap: cube })));
  assert.throws(() => renderer.render(scene, camera), /blurred cube background/);
  renderer.dispose();
});

test('thin lines keep clipped RGB pairs and switch topology without modifying the source', async () => {
  const { canvas, camera, packet } = fixture();
  const uploads = [];
  canvas.backend.upload = (id, vertices, indices) =>
    uploads.push({ id, vertices: [...vertices], indices: [...indices] });
  const renderer = new T.WebGLRenderer({ canvas, antialias: true });
  await renderer.ready;
  camera.position.z = 0;
  camera.near = 1;
  camera.updateProjectionMatrix();
  const geometry = new T.BufferGeometry();
  geometry.setAttribute(
    'position',
    new T.Float32BufferAttribute([-1, 0, 0, 1, 0, -2, 0, 1, -3], 3),
  );
  geometry.setAttribute('color', new T.Float32BufferAttribute([1, 0, 0, 0, 0, 1, 0, 1, 0], 3));
  geometry.setIndex([2, 0, 1, 2]);
  geometry.setDrawRange(1, 3);
  const material = new T.LineBasicMaterial({
    vertexColors: true,
    transparent: true,
    blending: T.AdditiveBlending,
  });
  const scene = new T.Scene().add(new T.LineLoop(geometry, material));
  for (const width of [1, 2, 1]) {
    material.linewidth = width;
    renderer.render(scene, camera);
    const { view, palette } = packet();
    assert.equal(renderer.info.tide.expandedSegments, 3);
    assert.equal(renderer.info.render.triangles, width === 1 ? 0 : 6);
    assert.equal(palette[4] & 8, 8);
    assert.equal(view.includes(16777230), width === 1);
    const { vertices, indices } = uploads.at(-1);
    assert.equal(vertices.length, width * 6 * 8);
    if (width === 1) {
      assert.deepEqual(view.slice(56, 59), [16777230, 0, 8]);
      assert.deepEqual(indices, [0, 1, 2, 3, 4, 5]);
      assert.deepEqual(vertices.slice(0, 3), [0, 0, -1]);
      assert.deepEqual(vertices.slice(8, 11), [1, 0, -2]);
      // Clipping halfway from red to blue gives 0.5 in both HDR tint lanes.
      const [lo, hi] = vertices.slice(6, 8);
      assert.equal(lo & 65535, 8192);
      assert.equal((lo >> 16) | ((hi >> 16) << 8), 8192);
    }
  }
  assert.equal(geometry.attributes.position.count, 3);
  assert.deepEqual([...geometry.index.array], [2, 0, 1, 2]);
  geometry.setDrawRange(1, 2);
  material.alphaToCoverage = true;
  renderer.render(scene, camera);
  assert.deepEqual(packet().view.slice(56, 59), [16777230, 0, 9]);
  assert.deepEqual(uploads.at(-1).indices, [0, 1, 2, 3, 0, 0]);
  renderer.dispose();
});

test('subpixel points keep a one-pixel footprint after attenuation', async () => {
  const { canvas, camera } = fixture();
  let vertices;
  canvas.backend.upload = (id, v) => (vertices = v);
  const renderer = new T.WebGLRenderer({ canvas });
  await renderer.ready;
  const material = new T.PointsMaterial({ size: 0.01 });
  const geometry = new T.BufferGeometry().setFromPoints([new T.Vector3(0, 0, -20)]);
  const scene = new T.Scene().add(new T.Points(geometry, material));
  for (const attenuate of [true, false]) {
    material.sizeAttenuation = attenuate;
    renderer.render(scene, camera);
    const width =
      ((vertices[8] - vertices[0]) * camera.projectionMatrix.elements[0] * canvas.width) /
      (-2 * vertices[2]);
    assert.ok(Math.abs(width - 1) < 1e-6);
  }
  renderer.dispose();
});

test('bottom-left coverage applies only to the built-in WebGL 4x path', async () => {
  const { canvas, camera, packet } = fixture();
  const r = new T.WebGLRenderer({ canvas, antialias: true });
  await r.ready;
  const material = new T.MeshPhongMaterial({ flatShading: true });
  const geometry = new T.PlaneGeometry();
  const scene = new T.Scene().add(new T.Mesh(geometry, material));
  r.render(scene, camera);
  assert.equal(r.info.tide.sampleOrigin, 'bottom-left');
  assert.deepEqual(packet().view.slice(-2), [-5, 4]);
  assert.equal(packet().palette[4] & 4096, 4096);
  material.flatShading = false;
  r.render(scene, camera);
  assert.equal(packet().palette[4] & 4096, 0);
  r.render(scene, camera);
  assert.equal(r.info.tide.geometryUploads, 0);
  scene.add(new T.Mesh(geometry, new T.ShaderMaterial()));
  r.render(scene, camera);
  assert.equal(r.info.tide.sampleOrigin, 'top-left');
  assert.ok(!packet().view.includes(-5));
  r.dispose();
});

test('wireframe preserves shared indexed triangle edges and tracks ranges and index versions', async () => {
  const { canvas, camera, packet } = fixture();
  const uploads = [];
  canvas.backend.upload = (_id, _vertices, indices) => uploads.push([...indices]);
  const r = new T.WebGLRenderer({ canvas, antialias: true });
  await r.ready;
  const geometry = new T.PlaneGeometry();
  geometry.setIndex([0, 1, 2, 2, 1, 3]);
  const wire = new T.MeshBasicMaterial({ wireframe: true });
  const scene = new T.Scene().add(new T.Mesh(geometry, wire));
  r.render(scene, camera);
  assert.equal(r.info.render.triangles, 0);
  assert.equal(r.info.tide.expandedSegments, 6);
  assert.deepEqual(packet().view.slice(56, 59), [16777230, 0, 8]);
  assert.deepEqual(uploads.at(-1), [0, 1, 1, 2, 2, 0, 2, 1, 1, 3, 3, 2]);
  r.render(scene, camera);
  assert.equal(r.info.tide.geometryUploads, 0);
  geometry.setDrawRange(3, 3);
  r.render(scene, camera);
  assert.deepEqual(uploads.at(-1), [2, 1, 1, 3, 3, 2]);
  geometry.index.setX(4, 0);
  geometry.index.needsUpdate = true;
  r.render(scene, camera);
  assert.deepEqual(uploads.at(-1), [2, 0, 0, 3, 3, 2]);
  const target = new T.WebGLRenderTarget(8, 8);
  r.setRenderTarget(target);
  r.render(scene, camera);
  assert.equal(r.info.tide.expandedSegments, 3);
  assert.equal(r.info.render.triangles, 0);
  assert.equal(r.info.tide.sampleOrigin, 'top-left');
  r.setRenderTarget(null);
  target.dispose();
  wire.wireframe = false;
  r.render(scene, camera);
  assert.equal(r.info.render.triangles, 1);
  assert.deepEqual([...geometry.index.array], [0, 1, 2, 2, 0, 3]);
  r.dispose();
});

test('line and point morphs are blended before clipping without modifying source data', async () => {
  const { canvas, camera } = fixture();
  let vertices;
  canvas.backend.upload = (_id, v) => {
    vertices = [...v];
  };
  const r = new T.WebGLRenderer({ canvas });
  await r.ready;
  const geometry = new T.BufferGeometry();
  geometry.setAttribute('position', new T.Float32BufferAttribute([-1, 0, 0, 1, 0, 0], 3));
  geometry.morphAttributes.position = [new T.Float32BufferAttribute([1, 1, 0, 3, 1, 0], 3)];
  for (const object of [
    new T.Line(geometry, new T.LineBasicMaterial()),
    new T.Points(geometry, new T.PointsMaterial()),
  ]) {
    const scene = new T.Scene().add(object);
    object.morphTargetInfluences[0] = 0.5;
    for (const relative of [false, true]) {
      geometry.morphTargetsRelative = relative;
      r.render(scene, camera);
      const x = object.isLine ? vertices[0] : (vertices[0] + vertices[8]) * 0.5;
      assert.ok(Math.abs(x - (relative ? -0.5 : 0)) < 0.00001);
    }
  }
  assert.equal(geometry.attributes.position.getX(0), -1);
  r.dispose();
});
