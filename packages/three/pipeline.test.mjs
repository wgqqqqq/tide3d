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
  assert.equal(source.target.tideCameraOutput, 'color-depth');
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
  const renderer = { getRenderTarget: () => ({ tideCameraOutput: 'color-depth' }) };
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

test('CPU reflection probes reject visible bound instances without using their old matrices', async () => {
  const { Sky } = await import('./daylight.js');
  const { panorama } = await import('./probes.js');
  const target = new T.WebGLCubeRenderTarget(16);
  const camera = new T.CubeCamera(0.1, 10, target);
  const scene = new T.Scene();
  const mesh = new T.InstancedMesh(new T.BoxGeometry(), new T.MeshBasicMaterial(), 1);
  mesh.setMatrixAt(0, new T.Matrix4().makeTranslation(2, 0, 0));
  scene.add(mesh);
  const batch = new T.TransformBatch(() => ({ position: [-2, 0, 0] })).bind(mesh);
  const capture = () => camera.update({}, scene);
  mesh.layers.set(1);
  capture();
  const previous = target.texture.images;
  mesh.layers.set(0);
  assert.throws(capture, /CubeCamera.*bound instances/);
  assert.equal(target.texture.images, previous);
  const pmrem = new T.PMREMGenerator({ info: { warnings: [] } });
  assert.throws(() => pmrem.fromScene(scene), /CubeCamera.*bound instances/);
  const hdr = new T.WebGLCubeRenderTarget(256, { type: T.HalfFloatType });
  const skyCamera = new T.CubeCamera(0.1, 10, hdr);
  const sky = new Sky();
  mesh.visible = false;
  scene.add(sky);
  skyCamera.update({}, scene);
  const captured = panorama(hdr.texture);
  scene.remove(sky);
  mesh.visible = true;
  assert.throws(() => skyCamera.update({}, scene), /CubeCamera.*bound instances/);
  assert.equal(panorama(hdr.texture), captured);
  hdr.dispose();
  sky.dispose();
  batch.unbind(mesh);
  capture();
  assert.notEqual(target.texture.images, previous);
  const { width, data } = target.texture.images[0];
  assert.equal(data[4 * (width + 1) * (width >> 1)], 255);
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
  const [surface, depth, beauty, rays, ...filters] = draws;
  const quad = filters.pop();
  assert.deepEqual(
    filters.map(({ target }) => [target.width, target.height]),
    [
      [100, 50],
      [50, 25],
      [25, 12],
      [12, 6],
    ],
  );
  let released = 0;
  for (const [i, pass] of filters.entries()) {
    assert.equal(pass.uniforms.source.value, rays.target.texture);
    assert.equal(pass.target.depthBuffer, false);
    assert.equal(quad.uniforms['reflection' + (i + 1)].value, pass.target.texture);
    pass.target.addEventListener('dispose', () => released++);
  }
  assert.equal(surface.target.tideCameraOutput, 'normal-material');
  assert.equal(depth.target.tideCameraOutput, 'reflectance-depth');
  assert.equal(new Set(draws.map((d) => d.target)).size, 9);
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
  assert.equal(released, 4);
  assert.equal(draws.length, 14);
  assert.equal(draws[9].target, surface.target);
  assert.equal(draws.at(-1).uniforms.controls.value.y, 0);
  assert.equal(draws.at(-1).uniforms.reflection1.value, rays.target.texture);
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

test('SSR writes linear color at the requested size and lends the current opaque textures', async () => {
  const { translateProgram } = await import('./target-shaders.js');
  const scene = new T.Scene(),
    camera = new T.PerspectiveCamera(),
    saved = {},
    output = new T.WebGLRenderTarget(91, 53, { type: T.HalfFloatType });
  let current = saved,
    fail = false;
  const draws = [];
  const renderer = {
    toneMapping: T.ACESFilmicToneMapping,
    toneMappingExposure: 1.8,
    getDrawingBufferSize: (v) => v.set(200, 100),
    getRenderTarget: () => current,
    setRenderTarget: (t) => (current = t),
    render(s) {
      const mesh = s.children[0];
      draws.push({ target: current, mesh, material: mesh?.material });
      if (fail && current === output) throw Error('failed resolve');
    },
  };
  const mirror = T.ssr(T.pass(scene, camera));
  mirror.temporal = true;
  const pipeline = new T.RenderPipeline(renderer, mirror);
  function capture() {
    draws.length = 0;
    const textures = pipeline.renderSSRToTarget(output, scene, camera);
    assert.equal(current, saved);
    assert.equal(draws.at(-1).target, output);
    assert.ok(draws.every(({ target }) => target));
    assert.equal(textures.normalMaterial, draws[0].target.texture);
    assert.equal(textures.depth, draws[1].target.texture);
    assert.equal(textures.depth.renderTarget.tideCameraOutput, 'reflectance-depth');
    assert.equal(textures.normalMaterial.renderTarget.tideCameraOutput, 'normal-material');
    for (const { target } of draws.slice(0, 4))
      assert.deepEqual([target.width, target.height], [output.width, output.height]);
    const { material, mesh } = draws.at(-1);
    assert.equal(material.uniforms.outputMode.value.x, -1);
    assert.doesNotMatch(translateProgram(material, mesh, [], false).fragment, /0\.0031308/);
    return textures;
  }
  const first = capture();
  assert.equal(draws.length, 9);
  assert.equal(pipeline.info.reflection, 'current-frame');
  pipeline.outputNode = T.smaa(mirror);
  const second = capture();
  assert.equal(draws.length, 10);
  assert.equal(pipeline.info.antialias, 'spatial-edge');
  assert.equal(pipeline.info.reflection, 'camera-reprojection');
  assert.equal(second.normalMaterial, first.normalMaterial);
  assert.notEqual(second.depth, first.depth);
  assert.equal(draws[3].material.uniforms.previousDepth.value, first.depth);
  assert.equal(draws.at(-2).material.uniforms.depthMap.value, second.depth);
  assert.equal(draws.at(-1).material.uniforms.sceneMap.value, draws.at(-2).target.texture);
  fail = true;
  assert.throws(capture, /failed resolve/);
  assert.equal(current, saved);
  fail = false;
  renderer.toneMapping = T.NeutralToneMapping;
  capture();
  assert.equal(pipeline.info.reflection, 'current-frame');
  capture();
  assert.equal(pipeline.info.reflection, 'camera-reprojection');
  output.setSize(120, 60);
  capture();
  assert.equal(pipeline.info.reflection, 'current-frame');
  assert.throws(() => pipeline.render(), /no tone mapping or ACES/);
  renderer.toneMapping = T.ACESFilmicToneMapping;
  pipeline.render();
  const { target, material, mesh } = draws.at(-1);
  assert.equal(target, null);
  assert.equal(current, saved);
  assert.equal(material.uniforms.outputMode.value.x, 1.8);
  assert.match(translateProgram(material, mesh, [], true).fragment, /0\.0031308/);
  let released = 0;
  output.addEventListener('dispose', () => released++);
  pipeline.dispose();
  assert.equal(released, 0);
  output.dispose();
});

test('linear SSR rejects mismatched pass inputs, debug outputs and non-color targets before drawing', () => {
  const scene = new T.Scene(),
    camera = new T.PerspectiveCamera(),
    beauty = T.pass(scene, camera),
    mirror = T.ssr(beauty),
    target = new T.WebGLRenderTarget(8, 8, { type: T.HalfFloatType }),
    pipeline = new T.RenderPipeline({}, mirror);
  const draw = () => pipeline.renderSSRToTarget(target, scene, camera);
  assert.throws(() => pipeline.renderSSRToTarget(target, new T.Scene(), camera), /same scene/);
  assert.throws(() => pipeline.renderSSRToTarget(target, scene, camera.clone()), /same scene/);
  const ldr = new T.WebGLRenderTarget(8, 8);
  assert.throws(() => pipeline.renderSSRToTarget(ldr, scene, camera), /half-float/);
  assert.throws(() => pipeline.renderSSRToTarget(null, scene, camera), /render target/);
  for (const layout of [{ count: 2 }, { depthTexture: new T.DepthTexture(8, 8) }]) {
    const extra = new T.WebGLRenderTarget(8, 8, { type: T.HalfFloatType, ...layout });
    assert.throws(() => pipeline.renderSSRToTarget(extra, scene, camera), /linear half-float/);
    extra.dispose();
  }
  target.tideCameraOutput = 'color-depth';
  assert.throws(draw, /color target/);
  target.tideCameraOutput = undefined;
  target.texture.colorSpace = T.SRGBColorSpace;
  assert.throws(draw, /linear half-float/);
  target.texture.colorSpace = T.LinearSRGBColorSpace;
  pipeline.outputNode = T.vec4(mirror.getTextureNode().aaa, 1);
  assert.throws(draw, /SSR composite/);
  pipeline.outputNode = beauty;
  assert.throws(draw, /SSR composite/);
  scene.backgroundNode = T.screenUV.distance(0.5).remap(0, 0.5).mix(T.color(0), T.color(1));
  assert.throws(draw, /SSR composite/);
  pipeline.dispose();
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

test('history follows the pipeline and only commits after a successful presentation', () => {
  const scene = new T.Scene(),
    camera = new T.PerspectiveCamera(50, 1.5, 0.1, 30);
  const pass = T.pass(scene, camera),
    mirror = T.ssr(pass);
  mirror.temporal = true;
  const previous = {},
    frames = [];
  let width = 180,
    target = previous,
    fail = false;
  const renderer = {
    getDrawingBufferSize: (v) => v.set(width, 120),
    getRenderTarget: () => target,
    setRenderTarget: (t) => (target = t),
    toneMapping: T.NoToneMapping,
    render(s, c) {
      c.updateMatrixWorld();
      const u = s.children[0]?.material?.uniforms;
      if (u?.historyValid)
        frames.push({
          now: u.sceneMap.value,
          depth: u.depthMap.value,
          old: u.previousColor.value,
          oldDepth: u.previousDepth.value,
          valid: u.historyValid.value,
          clip: u.previousClipFromView.value.clone(),
        });
      if (!target && fail) throw Error('interrupted presentation');
    },
  };
  const pipeline = new T.RenderPipeline(renderer, mirror);
  const capture = (p = pipeline) => {
    p.render();
    assert.equal(target, previous);
    return frames.at(-1);
  };
  const first = capture();
  assert.equal(first.valid, 0);
  assert.equal(pipeline.info.reflection, 'current-frame');
  camera.position.x = 1;
  const second = capture();
  assert.equal(second.valid, 1);
  assert.equal(pipeline.info.reflection, 'camera-reprojection');
  assert.equal(second.old, first.now);
  assert.equal(second.oldDepth, first.depth);
  assert.notEqual(second.now, first.now);
  assert.notEqual(second.depth, first.depth);
  assert.deepEqual(
    second.clip.elements,
    camera.projectionMatrix.clone().multiply(camera.matrixWorld).elements,
  );
  assert.equal(capture().now, first.now);
  const other = new T.RenderPipeline(renderer, mirror);
  const independent = capture(other);
  assert.equal(independent.valid, 0);
  assert.notEqual(independent.now, first.now);
  assert.notEqual(independent.now, second.now);
  other.dispose();
  assert.equal(capture().valid, 1);
  fail = true;
  assert.throws(() => pipeline.render(), /interrupted presentation/);
  assert.equal(target, previous);
  fail = false;
  assert.equal(capture().valid, 0);
  assert.equal(capture().valid, 1);
  width = 0;
  pipeline.render();
  width = 180;
  assert.equal(capture().valid, 0);
  width = 321;
  assert.equal(capture().valid, 0);
  assert.equal(capture().valid, 1);
  pipeline.resetHistory();
  assert.equal(capture().valid, 0);
  pipeline.outputNode = T.ssr(T.pass(new T.Scene(), camera));
  pipeline.outputNode.temporal = true;
  assert.equal(capture().valid, 0);
  assert.equal(capture().valid, 1);
  pipeline.outputNode = mirror;
  assert.equal(capture().valid, 0);
  mirror.intensity.value = 0;
  assert.equal(capture().valid, 0);
  mirror.intensity.value = 1;
  assert.equal(capture().valid, 0);
  const last = capture();
  let disposed = 0;
  for (const t of [last.now, last.depth, last.old, last.oldDepth])
    t.renderTarget.addEventListener('dispose', () => disposed++);
  pipeline.renderer = { ...renderer };
  assert.equal(capture().valid, 0);
  assert.equal(disposed, 4);
  const active = capture();
  for (const t of [active.now, active.depth, active.old, active.oldDepth])
    t.renderTarget.addEventListener('dispose', () => disposed++);
  pipeline.outputNode = pass;
  pipeline.render();
  assert.equal(disposed, 8);
  pipeline.dispose();
  pipeline.dispose();
  assert.equal(disposed, 8);
});

test('camera data attachments require known layouts and linear half floats', async () => {
  const { validateTarget, cameraLayout } = await import('./target-validation.js');
  const ldr = new T.WebGLRenderTarget(8, 8);
  const hdr = new T.WebGLRenderTarget(8, 8, { type: T.HalfFloatType });
  assert.equal(cameraLayout(ldr), 0);
  for (const [i, name] of ['color-depth', 'normal-material', 'reflectance-depth'].entries()) {
    ldr.tideCameraOutput = hdr.tideCameraOutput = name;
    assert.throws(() => validateTarget(ldr), /half-float/);
    validateTarget(hdr);
    assert.equal(cameraLayout(hdr), i + 1);
  }
  hdr.tideCameraOutput = 'missing';
  assert.throws(() => validateTarget(hdr), /Unknown camera/);
});

test('motion belongs to visible mesh identities, never geometry, draw order or a failed frame', async () => {
  const { observeDraw } = await import('./target-validation.js');
  const scene = new T.Scene(),
    camera = new T.PerspectiveCamera(60, 1, 0.1, 20),
    geometry = new T.BoxGeometry(),
    a = new T.Mesh(geometry),
    b = new T.Mesh(geometry);
  const group = new T.Group();
  group.add(a);
  scene.add(group, b);
  camera.position.z = 4;
  const mirror = T.ssr(T.pass(scene, camera));
  mirror.temporal = true;
  let target,
    last,
    saved,
    passes = 0,
    failure = false,
    releases = 0;
  const renderer = {
    toneMapping: T.NoToneMapping,
    getDrawingBufferSize: (v) => v.set(128, 128),
    getRenderTarget: () => target,
    setRenderTarget: (t) => (target = t),
    render(s, c) {
      c.updateMatrixWorld();
      if (s === scene) {
        scene.updateMatrixWorld();
        scene.traverseVisible((o) => {
          if (o.isMesh) target[observeDraw]?.(o, o.geometry, o.material.side);
        });
      } else if (!s.isQuadMesh) {
        passes++;
        if (!saved) {
          saved = target;
          target.addEventListener('dispose', () => releases++);
        }
        assert.equal(target, saved);
        last = s.children.map((m) => m.material.uniforms.previousClipFromLocal.value.clone());
        if (failure) throw Error('motion failed');
      }
    },
  };
  const pipeline = new T.RenderPipeline(renderer, mirror);
  function frame(expected, draws = 0) {
    pipeline.render();
    assert.equal(pipeline.info.reflection, expected);
    assert.equal(pipeline.info.motionDraws, draws);
    assert.equal(target, undefined);
  }
  frame('current-frame');
  scene.add(group);
  frame('camera-reprojection');
  assert.equal(passes, 0);
  group.position.x = 1;
  const prior = camera.projectionMatrix.clone().multiply(camera.matrixWorldInverse);
  frame('object-reprojection', 1);
  assert.deepEqual(last[0].elements, prior.elements);
  assert.equal(a.parent, group);
  b.visible = false;
  frame('camera-reprojection');
  b.visible = true;
  frame('object-reprojection', 1);
  assert.ok(last[0].elements.every((x) => x === 0));
  geometry.attributes.position.needsUpdate = true;
  frame('object-reprojection', 2);
  assert.ok(last.every((x) => x.elements.every((y) => y === 0)));
  group.position.x = 2;
  failure = true;
  assert.throws(() => pipeline.render(), /motion failed/);
  assert.equal(target, undefined);
  failure = false;
  frame('current-frame');
  const crowd = new T.InstancedMesh(geometry, a.material, 1);
  scene.add(crowd);
  frame('current-frame');
  assert.equal(pipeline.info.motionFallback, true);
  scene.remove(crowd);
  frame('current-frame');
  frame('camera-reprojection');
  mirror.temporal = false;
  frame('current-frame');
  pipeline.dispose();
  assert.equal(releases, 1);
});

test('deformed history copies changing streams, rejects topology changes and retires idle buffers', async () => {
  const { ObjectMotion } = await import('./object-motion.js');
  const { observeDraw } = await import('./target-validation.js');
  const tracker = new ObjectMotion(),
    scene = new T.Scene(),
    depth = { width: 80, height: 60 };
  const g = new T.PlaneGeometry(),
    o = new T.Mesh(g);
  const resolved = g.attributes.position.clone();
  const original = resolved.getX(0);
  const previous = { clip: new T.Matrix4() };
  let visible = true,
    freed = 0,
    draw,
    observed;
  const renderer = {
    setRenderTarget() {},
    render(s) {
      if (s === scene) {
        if (visible) depth[observeDraw](o, g, T.FrontSide, resolved);
        return;
      }
      assert.equal(s.children.length, 1);
      const mesh = s.children[0];
      if (mesh !== draw) mesh.geometry.addEventListener('dispose', () => freed++);
      draw = mesh;
      const { position, previousPosition } = mesh.geometry.attributes;
      observed = [position.getX(0), previousPosition.getX(0)];
    },
  };
  const frame = (prev = previous) => tracker.capture(renderer, scene, null, depth, prev, true);
  assert.equal(frame(null), null);
  resolved.setX(0, 3);
  resolved.needsUpdate = true;
  assert.ok(frame());
  assert.deepEqual(observed, [3, original]);
  assert.notEqual(draw.geometry, g);
  assert.equal(g.attributes.position.getX(0), original);
  assert.equal(frame(), null);
  o.matrixWorld.makeTranslation(1, 0, 0);
  frame();
  assert.deepEqual(observed, [3, 3]);
  g.setDrawRange(0, 3);
  frame();
  assert.equal(draw.geometry.drawRange.count, 3);
  assert.ok(draw.material.uniforms.previousClipFromLocal.value.elements.every((x) => !x));
  visible = false;
  for (let i = 0; i < 4; i++) frame();
  assert.equal(freed, 1);
  visible = true;
  frame();
  assert.ok(draw.material.uniforms.previousClipFromLocal.value.elements.every((x) => !x));
  frame(null);
  assert.equal(freed, 2);
  tracker.dispose();
  assert.equal(freed, 2);
});

test('bone motion is per mesh, uses both palettes and invalidates changed weights', async () => {
  const { ObjectMotion } = await import('./object-motion.js');
  const { observeDraw } = await import('./target-validation.js');
  const tracker = new ObjectMotion(),
    scene = new T.Scene(),
    depth = { width: 32, height: 32 };
  const geometry = new T.PlaneGeometry();
  geometry.setAttribute('skinIndex', new T.Uint16BufferAttribute(new Uint16Array(16), 4));
  geometry.setAttribute(
    'skinWeight',
    new T.Float32BufferAttribute(Array(4).fill([1, 0, 0, 0]).flat(), 4),
  );
  const mesh = new T.SkinnedMesh(geometry),
    bone = new T.Bone();
  mesh.bind(new T.Skeleton([bone]));
  const previous = { clip: new T.Matrix4() };
  let uniforms;
  const renderer = {
    setRenderTarget() {},
    render(s) {
      if (s === scene) depth[observeDraw](mesh, geometry, T.FrontSide);
      else uniforms = s.children[0].material.uniforms;
    },
  };
  const frame = (prev) => tracker.capture(renderer, scene, null, depth, prev, true);
  assert.equal(frame(null), null);
  bone.matrixWorld.makeTranslation(5, 0, 0);
  frame(previous);
  assert.equal(uniforms.priorBones.value[12], 0);
  assert.equal(uniforms.bones.value[12], 5);
  assert.equal(frame(previous), null);
  geometry.attributes.skinWeight.needsUpdate = true;
  frame(previous);
  assert.ok(uniforms.previousClipFromLocal.value.elements.every((x) => !x));
  mesh.bind(new T.Skeleton(Array.from({ length: 129 }, () => new T.Bone())));
  assert.equal(frame(previous), null);
  assert.equal(tracker.unsupported, true);
  tracker.dispose();
});
