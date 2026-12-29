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
  const draw = (target = 0) => {
    sync.draw(backend, scene, camera, 64, 48, 0, null, shadowMap, false, null, target);
    return frame;
  };
  return { scene, shadowMap, sun, fill, rig, aim, draw };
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
  assert.throws(draw, /only one directional light.*Fill.*Sun/i);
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

test('directional shadows share the single camera with spotlight maps and shadows', () => {
  const { scene, sun, shadowMap, draw } = fixture();
  const spot = new T.SpotLight();
  scene.add(spot);
  spot.castShadow = true;
  assert.throws(draw, /only one spotlight projection/);
  spot.castShadow = false;
  spot.map = new T.DataTexture(new Uint8Array(4), 1, 1);
  assert.throws(draw, /only one spotlight projection/);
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
