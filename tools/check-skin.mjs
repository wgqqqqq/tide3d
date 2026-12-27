// Generate CPU reference poses. The Rust test can run without Node or three.js.
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { homedir } from 'node:os';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const root = process.argv[2] || resolve(homedir(), 'workspace/three.js');
const load = (name) => import(pathToFileURL(resolve(root, name)));
// The checkout's bundled build can lag its source revision. Resolve addon
// imports against the same local source tree used by the scene exporter.
registerHooks({
  resolve(name, context, next) {
    if (name === 'three') {
      return { shortCircuit: true, url: pathToFileURL(resolve(root, 'src/Three.js')).href };
    }
    return next(name, context);
  },
});
const { AnimationMixer, LoopOnce, REVISION, Vector3 } = await load('src/Three.js');
const { GLTFLoader } = await load('examples/jsm/loaders/GLTFLoader.js');

// Node has no browser bitmap decoder. Only the image upload is stubbed.
// The loader, animation mixer, bone matrices and vertex skinning run in three.js.
globalThis.self = globalThis;
globalThis.createImageBitmap = async () => ({ width: 1, height: 1, close() {} });
const source = readFileSync(new URL('../examples/data/reef.glb', import.meta.url));
const { scene, animations } = await new GLTFLoader().parseAsync(
  source.buffer.slice(source.byteOffset, source.byteOffset + source.byteLength),
  '',
);
const meshes = [];
scene.traverse((obj) => {
  if (obj.isSkinnedMesh) meshes.push(obj);
});
assert(meshes.length && animations.length, 'Expected an animated skinned mesh');
const mixer = new AnimationMixer(scene);
const clip = animations[0];
const action = mixer.clipAction(clip);
action.setLoop(LoopOnce, 1);
action.clampWhenFinished = true;
action.play();

// Cover the full extent of every primitive, including the tail, plus vertices
// influenced by nearby bones. Use fractional times between authored keys.
const vertices = [];
for (const [part, mesh] of meshes.entries()) {
  const position = mesh.geometry.getAttribute('position');
  const weights = mesh.geometry.getAttribute('skinWeight');
  const ids = Array.from({ length: position.count }, (_, i) => i);
  const min = (f) => ids.reduce((i, j) => (f(i) <= f(j) ? i : j));
  const chosen = new Set([
    min((i) => position.getX(i)),
    min((i) => -position.getX(i)),
    min((i) => Math.abs(weights.getX(i) - 0.5)),
    min((i) => -position.getZ(i)),
  ]);
  for (const id of chosen) vertices.push([part, id]);
}
const samples = [0, 11 / 128, 31 / 128, 77 / 128, 1].map((fraction) => {
  const time = fraction * clip.duration;
  mixer.setTime(time);
  scene.updateMatrixWorld(true);
  for (const mesh of meshes) mesh.skeleton.update();
  const positions = vertices.map(([part, id]) => {
    const m = meshes[part];
    const p = m.getVertexPosition(id, new Vector3()).applyMatrix4(m.matrixWorld);
    assert(p.toArray().every(Number.isFinite));
    return p.toArray();
  });
  return [time, positions];
});
assert.notDeepEqual(samples[0][1], samples[1][1], 'Animation did not move any vertices');
const data = { three: REVISION, clip: clip.name, duration: clip.duration, vertices, samples };
writeFileSync(new URL('../tests/skin.json', import.meta.url), JSON.stringify(data) + '\n');
console.log('three.js', REVISION, vertices.length, 'vertices across', samples.length, 'poses');
