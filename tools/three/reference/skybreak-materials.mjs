// Compare identical poses of the in-game GLB on the offscreen native host.
// One change per case. No game logic, scripted edits or screenshots in the shipped game.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { bundleGame } from '../native/game-bundle.mjs';
import { png } from '../../compare/frame-metrics.mjs';

const root = mkdtempSync(resolve('target/skybreak-materials-'));
console.log(root);
const source = `
import {clone} from 'three/addons/utils/SkeletonUtils.js';
import * as T from '@tide3d/three';
import {daylight} from '../../examples/skybreak/world';
import {parseGLB} from '../../tools/three/native/model-loader.js';
import bytes from '../../examples/skybreak/aviator.glb';
const scene = new T.Scene(), camera = new T.PerspectiveCamera(42,1.6,.01,100);
daylight(scene);
scene.remove(...scene.children.filter(o=>!o.isLight));
scene.background=new T.Color(0x27394e);
camera.position.set(1.28,1.16,2.45);
camera.lookAt(0,.86,0);
const renderer = new T.WebGLRenderer();
parseGLB(bytes.buffer).then(({scene:pilot,animations})=>{
 const mixer=new T.AnimationMixer(pilot);
 mixer.clipAction(T.AnimationClip.findByName(animations,'Idle')).play();
 mixer.setTime(.25);
 pilot.scale.setScalar(1.13);
 const other=clone(pilot);
 for(const side of [-1,1]){
  const root=side<0?pilot:other;
  root.position.set(.63*side,0,-.33*side);
  root.rotation.y=side<0?1:3.4;scene.add(root);
 }
 pilot.traverse(o=>{
  if(!o.isSkinnedMesh)return;
  const m=o.material;
  if(!m.map||!m.normalMap||!m.roughnessMap||!m.metalnessMap)throw Error('Expected all PBR maps');
  if(mode==='flat')m.normalMap=null;
  if(mode==='uniform')m.roughnessMap=m.metalnessMap=null;
 });
 if(mode==='unlitEnvironment')scene.environmentIntensity=0;
});
renderer.setAnimationLoop(()=>renderer.render(scene,camera));
`;
const path = join(root, 'check.js');
writeFileSync(path, source);
const { bundle } = await bundleGame(path);
const modes = ['full', 'flat', 'uniform', 'unlitEnvironment'];
for (const mode of modes)
  writeFileSync(join(root, mode + '.js'), 'const mode="' + mode + '";\n' + bundle);
writeFileSync(
  join(root, 'manifest.json'),
  JSON.stringify({ cases: modes.map((name) => ({ name })) }),
);
execFileSync(process.env.TIDE_JS_BIN || resolve('target/release/tide-js'), [root]);
const dir = join(
  root,
  'results',
  { darwin: 'macos', win32: 'windows' }[process.platform] ?? process.platform,
);
let full;
const results = {};
for (const mode of modes) {
  const pixels = readFileSync(join(dir, mode + '.rgba'));
  writeFileSync(join(dir, mode + '.png'), png(pixels, 640, 400));
  const report = JSON.parse(readFileSync(join(dir, mode + '.json')));
  const pass = report.trace.at(-1).passes[0];
  assert.ok(pass.gpuSkins >= 1 && pass.surfaceBatches > 0);
  full ??= pixels;
  let count = 0;
  for (let i = 0; i < pixels.length; i += 4)
    if (full.readUInt32LE(i) !== pixels.readUInt32LE(i)) count++;
  results[mode] = { changedPixels: count, skins: pass.gpuSkins, batches: pass.surfaceBatches };
  if (mode !== 'full') assert.ok(count > 200, mode);
}
console.log(results);
writeFileSync(join(dir, 'comparisons.json'), JSON.stringify(results, null, 2));
