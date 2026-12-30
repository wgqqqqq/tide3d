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
        url: 'data:text/javascript,export default function init(){};export function connect(){}',
      };
    return next(name, ctx);
  },
});
const T = await import('./webgpu.js');
const { SceneSync } = await import('./scene.js');
const { expandPrimitive } = await import('./primitives.js');

test('opaque linear camera pass chains two Gaussian directions and restores target on error', () => {
  const scene = new T.Scene();
  const camera = new T.PerspectiveCamera(60, 1, 1, 41);
  const input = T.pass(scene, camera);
  const blur = T.gaussianBlur(input.getTextureNode());
  blur.directionNode = input.getLinearDepthNode().remapClamp(0.25, 0.75);
  const draws = [],
    previous = {};
  let target = previous,
    width = 160;
  const renderer = {
    toneMapping: T.NoToneMapping,
    getDrawingBufferSize: (size) => size.set(width, 100),
    getRenderTarget: () => target,
    setRenderTarget: (t) => (target = t),
    render(scene, camera) {
      draws.push({ scene, camera, target, material: scene.children[0]?.material });
    },
  };
  const pipeline = new T.RenderPipeline(renderer, blur);
  pipeline.render();
  assert.equal(target, previous);
  assert.equal(draws.length, 3);
  const [source, x, y] = draws;
  assert.equal(source.scene, scene);
  assert.equal(source.camera, camera);
  assert.equal(source.target.isLinearDepthPass, true);
  assert.equal(source.target.texture.type, T.HalfFloatType);
  assert.equal(x.material.uniforms.sourceMap.value, source.target.texture);
  assert.equal(y.material.uniforms.sourceMap.value, x.target.texture);
  assert.equal(y.target, null);
  assert.deepEqual(x.material.uniforms.axis.value.toArray(), [1 / 160, 0]);
  assert.deepEqual(y.material.uniforms.axis.value.toArray(), [0, 1 / 100]);
  assert.deepEqual(x.material.uniforms.depthRemap.value.toArray(), [0.05, -0.55]);
  assert.match(y.material.fragmentShader, /colorspace_fragment/);
  assert.doesNotMatch(x.material.fragmentShader, /colorspace_fragment/);
  draws.length = 0;
  width = 256;
  pipeline.render();
  assert.equal(draws[0].target, source.target);
  assert.equal(source.target.width, 256);
  assert.equal(draws[1].material, x.material);
  assert.equal(x.material.uniforms.axis.value.x, 1 / 256);
  renderer.render = () => {
    throw Error('render failed');
  };
  assert.throws(() => pipeline.render(), /render failed/);
  assert.equal(target, previous);
  blur.directionNode = T.pass(scene, camera).getLinearDepthNode();
  assert.throws(() => pipeline.render(), /same pass/);
  let retired = 0;
  for (const resource of [
    source.target,
    x.target,
    x.material,
    y.material,
    x.scene.children[0].geometry,
  ])
    resource.addEventListener('dispose', () => retired++);
  pipeline.dispose();
  pipeline.dispose();
  assert.equal(retired, 5);
});

test('range and mix produce unique instance colors and palette slots, preserving author attributes', () => {
  const scene = new T.Scene(),
    camera = new T.PerspectiveCamera(60, 1, 0.5, 42);
  const material = new T.MeshStandardNodeMaterial();
  const weight = T.uniform(1);
  const white = T.color(0xffffff);
  material.colorNode = T.mix(white, T.range(new T.Color(0), new T.Color(0xffffff)), weight);
  material.metalnessNode = T.mix(0, T.range(0, 1), T.oscSine(0.5));
  const geometry = new T.PlaneGeometry();
  geometry.setAttribute('skinIndex', new T.Uint16BufferAttribute(new Uint16Array(16), 4));
  geometry.setAttribute(
    'skinWeight',
    new T.Float32BufferAttribute([1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0], 4),
  );
  const mesh = new T.SkinnedMesh(geometry, material);
  const bone = new T.Bone();
  mesh.add(bone);
  mesh.bind(new T.Skeleton([bone]));
  mesh.position.z = -3;
  mesh.isInstancedMesh = true;
  mesh.instanceColor = null;
  mesh.count = 3;
  mesh.instanceMatrix = new T.InstancedBufferAttribute(new Float32Array(48), 16);
  for (let i = 0; i < 3; i++)
    new T.Matrix4().makeTranslation(i - 1, 0, 0).toArray(mesh.instanceMatrix.array, i * 16);
  const poses = [];
  scene.add(mesh);
  const batches = [];
  let frame;
  const backend = {
    upload() {},
    pose(id, rest, palette) {
      poses.push({ id, rest, values: Array.from(palette) });
    },
    remove() {},
    sync(id, slot, parent, matrices, colors) {
      batches.push({ id, slot, matrices, colors });
      return matrices.byteLength + colors.byteLength;
    },
    target_scene(id, view, palette) {
      frame = { view: Array.from(view), palette: Array.from(palette) };
      return true;
    },
    draws: () => 1,
    instances: () => 3,
    dispatches: () => 0,
    path: () => 'direct',
    adapter: () => 'test',
  };
  const sync = new SceneSync(),
    info = { render: { frame: 0 } };
  const renderer = { getRenderTarget: () => ({ isLinearDepthPass: true }) };
  const draw = () =>
    sync.draw(
      backend,
      scene,
      camera,
      160,
      100,
      0,
      info,
      {},
      false,
      null,
      9,
      'error',
      null,
      null,
      undefined,
      1,
      false,
      renderer,
    );
  draw();
  assert.deepEqual(frame.view.slice(-2), [-4, 1]);
  assert.equal(batches.length, 1);
  const { slot, matrices, colors } = batches[0];
  assert.equal(slot, 255);
  assert.equal(matrices.length, 48);
  assert.equal(colors.length, 12);
  assert.notDeepEqual(colors.slice(0, 3), colors.slice(4, 7));
  const metals = [3, 7, 11].map((i) => frame.palette[8 * colors[i] + 4]);
  assert.equal(new Set(metals).size, 3);
  assert.equal(mesh.instanceColor, null);
  assert.equal(poses.length, 1);
  assert.equal(poses[0].rest.length, 64);
  draw();
  assert.equal(poses.length, 1);
  bone.position.x = 0.25;
  draw();
  assert.equal(poses.length, 2);
  assert.equal(poses[1].rest.length, 0);
  assert.equal(poses[1].values[12], 0.25);
  assert.equal(batches.length, 1);
  weight.value = 0;
  draw();
  assert.equal(batches.length, 2);
  assert.deepEqual(Array.from(batches[1].colors.slice(0, 3)), [1, 1, 1]);
  assert.equal(mesh.instanceColor, null);
  material.transparent = true;
  assert.throws(draw, /depth-writing/);
  renderer.getRenderTarget = () => null;
  mesh.renderOrder = Infinity;
  draw();
  assert.ok(frame.view.every(Number.isFinite));
  assert.ok(frame.view.at(-3) > 1e30);
  material.roughnessNode = T.range(0, 1);
  assert.throws(draw, /Per-instance nodes/);
});

test('indexed RGB lines retain draw range and interpolate clipped vertex colors', () => {
  const geometry = new T.BufferGeometry();
  geometry.setAttribute(
    'position',
    new T.Float32BufferAttribute([-1, 0, 0, 1, 0, -2, 0, 1, -3], 3),
  );
  geometry.setAttribute('color', new T.Float32BufferAttribute([1, 0, 0, 0, 0, 1, 0, 1, 0], 3));
  geometry.setIndex([1, 2, 0, 1]);
  geometry.setDrawRange(2, 2);
  const lines = new T.LineSegments(geometry, new T.LineBasicMaterial({ vertexColors: true }));
  const camera = new T.PerspectiveCamera(60, 1, 1, 50);
  const counters = { expandedSegments: 0 };
  const expand = () => expandPrimitive(lines, camera, 300, 300, counters);
  const quad = expand().geometry;
  assert.equal(counters.expandedSegments, 1);
  assert.equal(quad.index.count, 6);
  assert.deepEqual(
    Array.from(quad.attributes.color.array),
    [0.5, 0, 0.5, 0, 0, 1, 0, 0, 1, 0.5, 0, 0.5],
  );
  lines.material.vertexColors = false;
  assert.equal(expand().geometry.attributes.color, undefined);
  geometry.setDrawRange(1, 0);
  assert.equal(expand(), null);
  geometry.setDrawRange(1, -1);
  assert.throws(expand, /draw range/);
});

test('strips and loops honor active vertices and close once', () => {
  const geometry = new T.BufferGeometry().setFromPoints([
    new T.Vector3(42, 1, -3),
    new T.Vector3(0, 0, -3),
    new T.Vector3(1, 0, -3),
    new T.Vector3(1, 1, -3),
  ]);
  geometry.setDrawRange(1, 3);
  const camera = new T.PerspectiveCamera(60, 1, 0.01, 50);
  for (const [primitive, count] of [
    [T.Line, 2],
    [T.LineLoop, 3],
    [T.LineSegments, 1],
  ]) {
    const line = new primitive(geometry, new T.LineBasicMaterial());
    const counters = { expandedSegments: 0 };
    const mesh = expandPrimitive(line, camera, 300, 300, counters);
    assert.equal(counters.expandedSegments, count);
    assert.equal(mesh.geometry.index.count, count * 6);
  }
});

test('dynamic reflection tracks depth, camera and object motion, reusing identical faces', async () => {
  const { panorama } = await import('./probes.js');
  const target = new T.WebGLCubeRenderTarget(32);
  const camera = new T.CubeCamera(0.1, 10, target);
  const scene = new T.Scene();
  scene.background = new T.Color(0x0000ff);
  const block = new T.BoxGeometry();
  const red = new T.Mesh(block, new T.MeshBasicMaterial({ color: 0xff0000 }));
  const green = new T.Mesh(block, new T.MeshBasicMaterial({ color: 0x00ff00 }));
  red.position.x = 2;
  green.position.x = 3;
  scene.add(red, green, camera);
  const update = () => {
    camera.update({}, scene);
    return panorama(target.texture);
  };
  const face = (i) => {
    const { width, data } = target.texture.images[i];
    const k = 4 * (width + 1) * (width >> 1);
    return Array.from(data.slice(k, k + 3));
  };
  const first = update();
  assert.deepEqual(face(0), [255, 0, 0]);
  assert.deepEqual(face(1), [0, 0, 255]);
  assert.equal(update(), first);
  const { width, height, data } = first.image;
  const x = 4 * (width * (height >> 1) + (width >> 1));
  assert.deepEqual(Array.from(data.slice(x, x + 3)), [255, 0, 0]);
  red.visible = false;
  assert.notEqual(update(), first);
  assert.deepEqual(face(0), [0, 255, 0]);
  green.position.x = -2;
  update();
  assert.deepEqual(face(0), [0, 0, 255]);
  assert.deepEqual(face(1), [0, 255, 0]);
  camera.position.x = -4;
  update();
  assert.deepEqual(face(0), [0, 255, 0]);
  target.dispose();
});

test('probe UVs are sampled across each triangle and geometry crossing the near plane is clipped', () => {
  const target = new T.WebGLCubeRenderTarget(16);
  const camera = new T.CubeCamera(0.5, 10, target);
  const scene = new T.Scene();
  const map = new T.DataTexture(Uint8Array.of(255, 0, 0, 255, 0, 255, 0, 255), 2, 1);
  const plane = new T.Mesh(
    new T.PlaneGeometry(2, 2),
    new T.MeshBasicMaterial({ map, side: T.DoubleSide }),
  );
  plane.position.z = 1;
  scene.add(plane, camera);
  const at = (x) => {
    const bytes = target.texture.images[4].data;
    const index = 4 * (8 * 16 + x);
    return Array.from(bytes.slice(index, index + 3));
  };
  camera.update({}, scene);
  assert.deepEqual(at(4), [255, 0, 0]);
  assert.deepEqual(at(12), [0, 255, 0]);
  map.image.data.set([0, 0, 255]);
  map.needsUpdate = true;
  plane.rotation.y = 0.8;
  camera.update({}, scene);
  assert.deepEqual(at(5), [0, 0, 255]);
  assert.deepEqual(at(10), [0, 255, 0]);
  plane.position.z = -2;
  camera.update({}, scene);
  assert.deepEqual(at(5), [0, 0, 0]);
  target.dispose();
});

test('SSR owns distinct surface, reflectance-depth and beauty targets across outputs', () => {
  const scene = new T.Scene(),
    camera = new T.PerspectiveCamera(),
    saved = {};
  let current = saved;
  const draws = [];
  const renderer = {
    toneMapping: T.NoToneMapping,
    getDrawingBufferSize: (v) => v.set(200, 100),
    getRenderTarget: () => current,
    setRenderTarget: (v) => (current = v),
    render(s) {
      draws.push({ target: current, scene: s, uniforms: s.children[0]?.material?.uniforms });
    },
  };
  const input = T.pass(scene, camera);
  const effect = T.ssr(input);
  const pipeline = new T.RenderPipeline(renderer, effect);
  assert.throws(
    () => T.ssr(T.reprojectedBeauty(input, T.pass(new T.Scene(), camera))),
    /same scene/,
  );
  assert.throws(() => input.getTextureNode('undeclared'), /Undeclared/);
  effect.quality.value = 2;
  assert.throws(() => pipeline.render(), /Invalid SSR/);
  effect.quality.value = 0.8;
  pipeline.render();
  assert.equal(current, saved);
  const [surface, depth, beauty, rays, quad] = draws;
  assert.equal(surface.target.isSurfacePass, true);
  assert.equal(depth.target.isLinearDepthPass, true);
  assert.equal(depth.target.isReflectanceDepthPass, true);
  assert.equal(new Set(draws.map((d) => d.target)).size, 5);
  assert.equal(quad.uniforms.depthMap.value, depth.target.texture);
  assert.equal(quad.uniforms.sceneMap.value, beauty.target.texture);
  assert.equal(quad.uniforms.materialMap.value, surface.target.texture);
  assert.equal(quad.target, null);
  assert.equal(pipeline.info.reflection, 'current-frame');
  assert.equal(quad.uniforms.reflectionMap.value, rays.target.texture);
  assert.equal(rays.uniforms.reflectionMap, undefined);
  assert.equal(rays.target.texture.type, T.HalfFloatType);
  scene.backgroundNode = T.screenUV
    .distance(0.5)
    .remap(0, 0.5)
    .mix(T.color(0x334455), T.color(0x889900));
  pipeline.outputNode = input;
  pipeline.render();
  assert.equal(draws[5].target, surface.target);
  assert.equal(draws[9].uniforms.controls.value.y, 0);
  assert.equal(beauty.target.shadeBackground, true);
  assert.equal(pipeline.info.reflection, null);
  pipeline.outputNode = input.getTextureNode('depth');
  assert.throws(() => pipeline.render(), /Only scene color/);
  pipeline.outputNode = input;
  renderer.render = () => {
    throw Error('lost');
  };
  assert.throws(() => pipeline.render(), /lost/);
  assert.equal(current, saved);
  let freed = 0;
  for (const d of [surface, depth, beauty, rays])
    d.target.addEventListener('dispose', () => freed++);
  pipeline.dispose();
  pipeline.dispose();
  assert.equal(freed, 4);
});

test('packed reflection inputs preserve channel ownership and reject silent substitutions', () => {
  const scene = new T.Scene(),
    camera = new T.PerspectiveCamera();
  const surface = T.pass(scene, camera),
    beauty = T.pass(scene, camera);
  surface.transparent = false;
  surface.setMRT(
    T.mrt({
      output: T.packNormalToOctahedral(T.normalView),
      coefficients: T.vec2(T.metalness, T.roughness),
      velocity: T.vec3(T.velocity, T.velocityViewZ),
    }),
  );
  const packed = surface.getTextureNode('coefficients');
  const normal = T.sample((uv) =>
    T.unpackOctahedralToNormal(surface.getTextureNode().sample(uv).rg),
  );
  const input = T.reprojectedBeauty(beauty, surface);
  const options = { camera, metalnessNode: packed.r, binaryRefine: true };
  const depth = surface.getTextureNode('depth');
  const effect = T.ssr(input, depth, normal, options);
  assert.equal(effect.binaryRefine, true);
  assert.doesNotThrow(() => effect.getBlurredTextureNode(packed.g));
  assert.throws(() => effect.getBlurredTextureNode(packed.r), /blur input/);
  assert.throws(() => T.ssr(input, depth, normal, { ...options, stochastic: true }), /oct-encoded/);
  assert.throws(
    () => T.ssr(input, depth, normal, { ...options, metalnessNode: packed.g }),
    /oct-encoded/,
  );
  assert.throws(() => T.ssr(input, beauty.getTextureNode('depth'), normal, options), /oct-encoded/);
  assert.throws(() => T.gaussianBlur(depth), /scene color/);
});
