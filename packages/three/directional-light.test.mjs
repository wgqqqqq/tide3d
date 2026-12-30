// Exercise the same SceneSync view submitted by the Web and native adapters.
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { resolve } from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';

const checkout = resolve(process.env.THREE_DIR || '../three.js');
const core = pathToFileURL(resolve(checkout, 'build/three.core.js')).href;
registerHooks({
  resolve(name, context, next) {
    if (name === './three.core.js') return { shortCircuit: true, url: core };
    return next(name, context);
  },
});
const T = await import(core);
const { SceneSync } = await import('./scene.js');

function fixture() {
  const sync = new SceneSync();
  const scene = new T.Scene();
  const camera = new T.OrthographicCamera(-1, 1, 1, -1, 0.1, 100);
  camera.position.z = 5;
  const shadowMap = { enabled: true };
  const fill = new T.DirectionalLight(0x759aff, 0.5);
  const sun = new T.DirectionalLight(0xffdcba, 2);
  fill.name = 'Fill';
  sun.name = 'Sun';
  fill.position.set(-2, 0, 0);
  sun.position.set(0, 0, 4);
  sun.castShadow = true;
  sun.shadow.mapSize.set(1024, 1024);
  sun.shadow.bias = -0.001;
  sun.shadow.normalBias = 0.05;
  sun.shadow.intensity = 0.75;
  const rig = new T.Group().add(sun);
  const aim = new T.Group().add(sun.target);
  rig.position.set(1, 2, 3);
  aim.position.copy(rig.position);
  scene.add(fill, rig, aim);
  let frame;
  const backend = {
    upload() {},
    remove() {},
    projector_image() {},
    sync: () => 0,
    render(width, height, view, palette) {
      frame = { view, palette };
      return false;
    },
    target_scene(target, view, palette) {
      frame = { view, palette };
      return false;
    },
  };
  const draw = (target = 0, renderer = null) => {
    sync.draw(
      backend,
      scene,
      camera,
      64,
      48,
      0,
      null,
      shadowMap,
      false,
      null,
      target,
      'error',
      null,
      null,
      undefined,
      1,
      false,
      renderer,
    );
    return frame;
  };
  return { scene, shadowMap, sun, fill, rig, aim, draw, backend, camera };
}

test('the nested shadow caster owns the same view in either traversal order', () => {
  const { scene, fill, rig, aim, draw } = fixture();
  const { view } = draw();
  assert.deepEqual(view.slice(22, 27), [0xffdcba, 2, 0, 0, 1]);
  assert.deepEqual(view.slice(33, 37), [1024, -0.001, 0.05, 0.75]);
  assert.deepEqual(view.slice(56), [0x759aff, 0.5, -1, 0, 0, -2]);
  assert.deepEqual(scene.children, [fill, rig, aim]);
  assert.deepEqual(draw(1).view, Float32Array.from([...view, -4, 0]));
  scene.add(fill);
  assert.deepEqual(draw().view, view);
  aim.position.x -= 3;
  const moved = draw().view;
  assert.deepEqual(Float32Array.from(moved.slice(24, 27)), Float32Array.of(0.6, 0, 0.8));
  assert.notDeepEqual(moved.slice(37, 53), view.slice(37, 53));
});

test('shadow ownership, visibility, camera layers and disabled shadows are evaluated per draw', () => {
  const { fill, sun, rig, shadowMap, draw } = fixture();
  const original = draw().view;
  sun.castShadow = false;
  const fallback = draw().view;
  assert.deepEqual(fallback.slice(22, 27), [0x759aff, 0.5, -1, 0, 0]);
  assert.deepEqual(fallback.slice(33, 53), Array(20).fill(0));
  assert.deepEqual(fallback.slice(56), [0xffdcba, 2, 0, 0, 1, -2]);
  fill.castShadow = true;
  assert.equal(draw().view[33], 512);
  sun.castShadow = true;
  const both = draw().view;
  assert.equal(both[33], 512);
  assert.deepEqual(both.slice(-24, -16), [16777216, 1, 1, 1024, -0.001, 0.05, 0.75, 1]);
  assert.deepEqual(both.slice(-16), original.slice(37, 53));
  shadowMap.enabled = false;
  assert.deepEqual(draw().view, fallback);
  shadowMap.enabled = true;
  rig.visible = false;
  assert.equal(draw().view.length, 56);
  rig.visible = true;
  fill.layers.set(1);
  assert.equal(draw().view[33], 1024);
  fill.layers.set(0);
  fill.castShadow = false;
  assert.deepEqual(draw().view, original);
  sun.shadow.mapSize.y = 512;
  assert.throws(draw, /positive square shadow map/);
});

test('directional shadows coexist with independent spotlight maps and shadows', () => {
  const { scene, sun, shadowMap, draw } = fixture();
  const spot = new T.SpotLight();
  scene.add(spot);
  spot.castShadow = true;
  const both = draw().view;
  assert.equal(both[33], 1024);
  assert.deepEqual(both.slice(-24, -20), [16777216, 2, 1, 512]);
  spot.castShadow = false;
  spot.map = new T.DataTexture(new Uint8Array(4), 1, 1);
  const mapped = draw().view;
  assert.equal(mapped[33], -8192);
  assert.deepEqual(mapped.slice(-24, -20), [16777216, 0, 1, 1024]);
  assert.deepEqual(mapped.slice(-16), both.slice(37, 53));
  shadowMap.enabled = false;
  assert.equal(draw().view[33], -8192, 'a projected map remains active without shadows');
  spot.map = null;
  spot.castShadow = true;
  assert.equal(draw().view[33], 0);
  shadowMap.enabled = true;
  sun.castShadow = false;
  assert.equal(draw().view[33], -512);
});

test('the fill shares eight slots with points and spots even when the sun comes last', () => {
  const { scene, rig, draw } = fixture();
  for (let i = 0; i < 6; i++) scene.add(new T.PointLight());
  scene.add(new T.SpotLight(), rig);
  const { view } = draw();
  assert.equal(view.length, 56 + 7 * 6 + 12);
  assert.equal(view[33], 1024);
  const extra = new T.PointLight();
  scene.add(extra);
  assert.throws(draw, /at most 8.*directional/i);
  extra.visible = false;
  assert.deepEqual(draw().view, view);
  scene.add(new T.DirectionalLight());
  assert.throws(draw, /at most 8.*directional/i);
});

test('only the active shadow camera retains offscreen casters', () => {
  const { scene, sun, draw } = fixture();
  const box = new T.Mesh(new T.BoxGeometry(), new T.MeshStandardMaterial());
  box.position.x = 3;
  box.castShadow = true;
  scene.add(box);
  assert.equal(draw().palette.length, 8);
  sun.castShadow = false;
  assert.equal(draw().palette.length, 0);
  sun.castShadow = true;
  assert.equal(draw().palette.length, 8);
});

test('mixed shadow slots follow packed lights and independently retain offscreen casters', () => {
  const { scene, sun, draw } = fixture();
  const spot = new T.SpotLight();
  const point = new T.PointLight(0xff0000, 4, 8);
  point.position.set(-15, 1, 0);
  point.shadow.mapSize.setScalar(128);
  point.shadow.radius = 10;
  point.shadow.bias = -0.005;
  point.castShadow = spot.castShadow = true;
  scene.add(spot, point);
  const box = new T.Mesh(new T.BoxGeometry(), new T.MeshStandardMaterial());
  box.position.copy(point.position);
  box.castShadow = true;
  scene.add(box);
  const { view, palette } = draw();
  assert.equal(palette.length, 8);
  assert.equal(view[33], 1024);
  assert.deepEqual(view.slice(-36, -32), [16777216, 3, 1, 512]);
  assert.deepEqual(view.slice(-12), [16777216, 2, 6, 128, -0.005, 0, 1, 10, 0.5, 8, 0, 0]);
  scene.add(spot);
  assert.deepEqual(draw().view.slice(-24, -20), [16777216, 3, 1, 512]);
  point.position.x = 0;
  assert.equal(draw().palette.length, 0);
  point.position.x = -15;
  point.intensity = 0;
  assert.equal(draw().palette.length, 0);
  point.intensity = 4;
  sun.castShadow = spot.castShadow = false;
  assert.equal(draw().palette.length, 8);
  point.shadow.camera.near = 8;
  assert.throws(draw, /near < far/);
});

test('multiple point lights reserve six faces each and release them when disabled', () => {
  const { scene, sun, draw } = fixture();
  const a = new T.PointLight(),
    b = new T.PointLight();
  a.castShadow = b.castShadow = true;
  scene.add(a, b);
  assert.throws(draw, /at most 12 shadow layers.*13.*6/);
  sun.castShadow = false;
  assert.equal(draw().view.length, 56 + 3 * 6 + 2 * 12);
  b.shadow.intensity = 0;
  assert.equal(draw().view.length, 56 + 3 * 6 + 12);
  a.shadow.mapSize.setScalar(4096);
  assert.throws(draw, /2048/);
  a.shadow.mapSize.setScalar(128);
  scene.remove(a, b);
  assert.equal(draw().view.length, 56 + 6);
});

test('direct and ambient axes remain independent of point decay and shadow slots', () => {
  const { scene, draw } = fixture();
  const point = new T.PointLight(0x11ff33, 2, 12, 0);
  point.castShadow = true;
  point.position.z = 2;
  const top = new T.HemisphereLight(0xaaf0ff, 0xaa0000, 1);
  const rear = new T.HemisphereLight(0xff0000, 0x0000ff, 0.5);
  rear.position.set(0, 0, -4);
  scene.add(point, top, rear);
  let { view } = draw();
  assert.deepEqual(view.slice(27, 30), [0xaaf0ff, 0xaa0000, 1]);
  assert.deepEqual(
    view.slice(-18),
    [16777224, 2, 0, 0, 0, 0, 16777226, 0xff0000, 0x0000ff, 0.5, 0, 0, 0, 0, -1, 0, 0, 0],
  );
  point.decay = 2;
  rear.position.set(4, 0, 0);
  view = draw().view;
  assert.equal(view.includes(16777224), false);
  assert.deepEqual(view.slice(-6), [1, 0, 0, 0, 0, 0]);
  point.decay = -1;
  assert.throws(draw, /decay/);
  point.decay = 2;
  rear.position.set(0, 0, 0);
  assert.throws(draw, /HemisphereLight/);
});

test('dynamic point lighting is opt-in and retains the canonical shadow and spot slots', () => {
  const { scene, draw } = fixture();
  const renderer = { lighting: { isDynamicLighting: true } };
  const point = new T.PointLight(0xff8800, 2, 12, 0);
  point.castShadow = true;
  point.position.z = 2;
  const spot = new T.SpotLight();
  spot.castShadow = true;
  scene.add(point, spot);
  const first = draw().view;
  const points = Array.from({ length: 64 }, () => new T.PointLight(0x22eeff, 1, 10, 2));
  scene.add(...points);
  assert.throws(draw, /at most 8 PointLight/);
  const dynamic = draw(0, renderer).view;
  assert.deepEqual(dynamic.slice(0, first.length), first);
  assert.equal(dynamic.length, first.length + 64 * 12);
  assert.deepEqual(dynamic.slice(-12), [16777228, 0x22eeff, 1, 10, 2, 0, 0, 0, 0, 0, 0, 0]);
  points.at(-1).position.x = 2;
  assert.equal(draw(0, renderer).view.at(-6), 2);
  scene.add(new T.PointLight());
  assert.throws(() => draw(0, renderer), /at most 64 unshadowed/);
});

test('native projection ignores no live light inputs and falls back for custom shadow updates', () => {
  const { sun, rig, aim, camera, backend, draw } = fixture();
  const shadow = sun.shadow;
  const ref = draw().view;
  let cached, hits = 0, prepared = 0;
  const gpu = (matrix, gl) => {
    const words = matrix.elements.slice();
    if (gl)
      for (let k = 2; k < 16; k += 4) words[k] = (words[k] + words[k+1]) * 0.5;
    return words;
  };
  backend.prepare_view = (p, v, gl, clip, planes) => {
    const matrix = new T.Matrix4().fromArray(p).multiply(new T.Matrix4().fromArray(v));
    matrix.toArray(clip);
    const f = new T.Frustum().setFromProjectionMatrix(
      matrix, gl ? T.WebGLCoordinateSystem : T.WebGPUCoordinateSystem,
    );
    f.planes.forEach((plane, i) => planes[i].copy(plane));
    prepared++;
    return gpu(matrix, gl);
  };
  backend.shadow_projection = (params, matrices, planes, gl, publish) => {
    assert.equal(params.length, 33);
    const snapshot = JSON.stringify([params, matrices, planes]);
    if (publish) cached = snapshot;
    else if (snapshot !== cached) return;
    else hits++;
    return gpu(new T.Matrix4().fromArray(matrices[0]).multiply(new T.Matrix4().fromArray(matrices[1])), gl);
  };
  assert.deepEqual(draw().view, ref);
  assert.deepEqual(draw().view, ref);
  assert.equal(hits, 1);
  sun.intensity++;
  assert.notDeepEqual(draw().view, ref);
  assert.equal(hits, 2);
  for (const edit of [
    () => rig.position.x++,
    () => aim.position.z--,
    () => shadow.camera.zoom++,
    () => shadow.camera.up.x = 0.125,
    () => shadow.camera.position.x++,
    () => shadow.camera.projectionMatrixInverse.elements[3]++,
    () => shadow.matrix.elements[8]++,
    () => shadow.getFrustum().planes[4].normal.z++,
    () => shadow.camera._reversedDepth = true,
  ]) {
    const before = hits;
    edit();
    const current = draw().view;
    assert.equal(hits, before);
    assert.deepEqual(draw().view, current);
    assert.equal(hits, before + 1);
  }
  let custom = 0;
  const original = shadow.updateMatrices;
  shadow.updateMatrices = function (light) {
    custom++;
    original.call(this, light);
  };
  draw();
  draw();
  assert.equal(custom, 2);
  const before = prepared;
  camera._reversedDepth = true;
  draw();
  camera._reversedDepth = false;
  const projection = camera.projectionMatrix;
  Object.defineProperty(camera, 'projectionMatrix', { get: () => projection });
  draw();
  assert.equal(prepared, before);
});
