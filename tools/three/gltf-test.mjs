// Node 22.15+, after checking out Three.js r188 at ../three.js or THREE_DIR.
// Observe the actual JS -> renderer boundary, without a browser or a GPU.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const checkout = resolve(process.env.THREE_DIR || '../three.js');
const upstream = (file) => pathToFileURL(resolve(checkout, file)).href;
registerHooks({
  resolve(name, context, next) {
    if (name === 'three' || name === './three.core.js')
      return { shortCircuit: true, url: upstream('build/three.core.js') };
    return next(name, context);
  },
});

// Exercise the minimal native host dependencies, including non-ASCII GLB JSON.
delete globalThis.atob;
delete globalThis.TextDecoder;
delete globalThis.AbortController;
await import('./text-decoder.js');
const alphabet = Uint8Array.from({ length: 256 }, (_, i) => i);
const encoded = Buffer.from(alphabet).toString('base64');
assert.deepEqual(new Uint8Array(Array.from(atob(encoded), (c) => c.charCodeAt(0))), alphabet);
assert.equal(atob('Y Q'), 'a');
assert.equal(atob('YQ=='), 'a');
for (const bad of ['Z', 'YQ=', 'Y=Q=', 'YW!j'])
  assert.throws(() => atob(bad), { name: 'InvalidCharacterError' });
const T = await import('three');
const { GLTFLoader } = await import(upstream('examples/jsm/loaders/GLTFLoader.js'));
const { clone } = await import(upstream('examples/jsm/utils/SkeletonUtils.js'));
const { SceneSync } = await import('../../packages/three/scene.js');
const source = readFileSync(new URL('../../examples/data/reef-crowd.glb', import.meta.url));
const model = await new GLTFLoader().parseAsync(
  source.buffer.slice(source.byteOffset, source.byteOffset + source.byteLength),
  '',
);
assert.match(model.asset.generator, /Tide3D •/);
const fish = model.scene;
const still = clone(fish);
const meshes = [];
fish.traverse((o) => {
  if (o.isSkinnedMesh) meshes.push(o);
});
assert.equal(meshes.length, 3);
assert.equal(meshes[0].skeleton.bones.length, 5);
const rest = meshes.map((m) => m.geometry.attributes.position.array.slice());
const mixer = new T.AnimationMixer(fish);
mixer.clipAction(model.animations[0]).play();
const sync = new SceneSync();
const scene = new T.Scene();
scene.add(fish, still);
const camera = new T.PerspectiveCamera();
camera.position.z = 6;
const uploads = new Map();
const backend = {
  upload(id, data) {
    uploads.set(id, data.slice());
  },
  sync() {
    return 0;
  },
  remove() {},
  render() {
    return false;
  },
};
function render() {
  uploads.clear();
  sync.draw(backend, scene, camera, 640, 400, 0, {});
  return [...uploads.values()];
}
let vertices = 0;
const expected = new T.Vector3();
function comparePose(data) {
  assert.equal(data.length, meshes.length);
  for (const [i, m] of meshes.entries()) {
    const p = m.geometry.attributes.position;
    assert.deepEqual(p.array, rest[i]);
    for (let j = 0; j < p.count; j++) {
      vertices++;
      m.getVertexPosition(j, expected);
      assert(expected.distanceTo(new T.Vector3().fromArray(data[i], 8 * j)) < 1e-5);
      m.getVertexAttribute('normal', j, expected).normalize();
      assert(expected.distanceTo(new T.Vector3().fromArray(data[i], 8 * j + 3)) < 1e-5);
    }
  }
}
const initial = render();
assert.equal(initial.length, 6, 'independently posed meshes may share their unmodified geometry');
comparePose(initial.slice(0, 3));
camera.position.x += 1;
assert.equal(render().length, 0, 'camera motion must retain vertices');
for (const t of [0.13, 0.37, 0.8, 1.45]) {
  mixer.setTime(t);
  const moved = render();
  comparePose(moved);
  assert.notDeepEqual(moved[0], initial[0]);
  assert.equal(render().length, 0, 'stopped pose must not re-upload');
}
scene.clear();

// Shared, relative morph targets should stay independent too.
const g = new T.BufferGeometry();
g.setAttribute('position', new T.Float32BufferAttribute([0, 0, 0, 1, 0, 0, 0, 1, 0], 3));
const target = new T.Float32BufferAttribute([0, 0, 1, 0, 0, 0, 0, 0, 0], 3);
g.morphTargetsRelative = true;
g.morphAttributes.position = [target];
const a = new T.Mesh(g, new T.MeshStandardMaterial());
const b = a.clone();
b.morphTargetInfluences[0] = 0.25;
scene.add(a, b);
assert.deepEqual(
  render().map((d) => d[2]),
  [0, 0.25],
);
b.morphTargetInfluences[0] = 0.5;
assert.deepEqual(
  render().map((d) => d[2]),
  [0.5],
);
target.setZ(0, 2);
target.needsUpdate = true;
assert.deepEqual(
  render().map((d) => d[2]),
  [0, 1],
);
assert.equal(render().length, 0);
console.log(
  'r' + T.REVISION,
  '• GLTFLoader / AnimationMixer •',
  vertices,
  'positions and normals, 5 poses, shared skins, morphs, pose caching',
);
