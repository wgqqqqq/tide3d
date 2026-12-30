// Run via the offscreen QuickJS host. The two readbacks in each replay
// are taken at ticks 5 and 35, outside the measured rendering interval.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { bundleGame } from '../native/game-bundle.mjs';

const source = `
import * as T from '@tide3d/three';
const renderer = new T.WebGLRenderer();
const scene = new T.Scene();
const camera = new T.OrthographicCamera(-3.2, 3.2, 2, -2, 0.1, 20);
camera.position.z = 4;
// A red patch around +Z in a blue panorama. No other light sources.
const bytes = new Uint8Array(64 * 32 * 4);
for (let y = 0; y < 32; y++) {
  for (let x = 0; x < 64; x++) {
    const red = Math.abs(x - 47.5) < 2 && Math.abs(y - 15.5) < 2;
    bytes.set(red ? [255, 0, 0, 255] : [0, 0, 255, 255], (y * 64 + x) * 4);
  }
}
const env = new T.DataTexture(bytes, 64, 32);
env.mapping = T.EquirectangularReflectionMapping;
env.needsUpdate = true;
const plane = new T.PlaneGeometry(0.9, 0.9);
function tile(x, material) {
  const mesh = new T.Mesh(plane, material);
  mesh.position.x = x;
  scene.add(mesh);
}
tile(-2.4, new T.MeshBasicMaterial({color: 0x00ff00}));
tile(-1.2, new T.MeshStandardMaterial({metalness: 0, roughness: 0.08}));
tile(0, new T.MeshStandardMaterial({metalness: 1, roughness: 0.08}));
tile(1.2, new T.MeshStandardMaterial({metalness: 1, roughness: 1}));
// The last plane gets matching specular factors through a shared G/B map
// and a normal texture on the standard four-weight GPU skinning path.
const surface = new T.DataTexture(new Uint8Array([0, 20, 255, 255]), 1, 1);
const g = plane.clone();
g.setAttribute('skinIndex', new T.Uint16BufferAttribute(new Uint16Array(16), 4));
g.setAttribute('skinWeight', new T.Float32BufferAttribute(Array(4).fill([1,0,0,0]).flat(), 4));
const skin = new T.SkinnedMesh(g, new T.MeshStandardMaterial({
  metalness: 1, metalnessMap: surface, roughnessMap: surface,
  normalMap: new T.DataTexture(new Uint8Array([128,128,255,255]), 1, 1),
}));
skin.position.x = 2.4;
const bone = new T.Bone();
skin.add(bone);
skin.bind(new T.Skeleton([bone]));
scene.add(skin);
// Reuse the two-color probe for three isolated physical material checks.
let paint,glass,mask;
if (mode === 'physical') {
  scene.clear();
  const pixel=(...channels)=>new T.DataTexture(new Uint8Array(channels),1,1);
  paint=new T.MeshPhysicalMaterial({
    color:0, metalness:1,clearcoat:1,
    clearcoatNormalMap:pixel(255,128,255,255),
    clearcoatNormalScale:new T.Vector2(0,0),
  });
  glass=new T.MeshPhysicalMaterial({
    transmission:1, roughness:0, attenuationDistance:1, attenuationColor:0xff0000,
    transmissionMap:pixel(255,0,0,255), thicknessMap:pixel(0,255,0,255)
  });
  mask=pixel(255,255,255,255);
  tile(-1.2,paint);
  // The in-frame transmission source is the opaque pass. Use a blue
  // backplate for absorption, and a distinct blue emitter to check alpha
  // independently over black where hiding a pane cannot expose blue.
  const backplate = new T.Mesh(plane, new T.MeshBasicMaterial({color:0x0000ff}));
  backplate.position.z = -2;
  scene.add(backplate);
  tile(0,glass);
  tile(1.2,new T.MeshPhysicalMaterial({
    transparent:true,alphaMap:mask,transmission:1,roughness:0,emissive:0x0000ff
  }));
}
let tick = 0;
renderer.setAnimationLoop(() => {
  const late = tick++ > 5;
  scene.environment = (mode === 'on' && !late) || (mode === 'off' && late) ? null : env;
  if (mode === 'physical' && tick === 7) {
    paint.clearcoatNormalScale.x=1;
    glass.thickness=1;
    mask.image.data[1]=0;
    mask.needsUpdate=true;
  }
  if (mode === 'off') scene.environmentIntensity = 0.25;
  if (mode === 'view' && tick === 1) renderer.compile(scene, camera);
  if (mode === 'view' && late) {
    camera.position.x = 2;
    camera.lookAt(0, 0, 0);
  }
  if (mode === 'rotate') {
    scene.environmentRotation.y = late ? Math.PI / 2 : 0;
    scene.environmentIntensity = late ? 1 : 0;
  }
  renderer.render(scene, camera);
});
`;

test('QuickJS filters a scene panorama for static and GPU-skinned materials', async () => {
  const root = await mkdtemp(resolve('target/environment-smoke-'));
  const modes = ['on', 'off', 'view', 'rotate', 'physical'];
  try {
    const input = join(root, 'test.js');
    await writeFile(input, source);
    const { bundle } = await bundleGame(input);
    for (const mode of modes)
      await writeFile(join(root, mode + '.js'), 'const mode = "' + mode + '";\n' + bundle);
    await writeFile(
      join(root, 'manifest.json'),
      JSON.stringify({ cases: modes.map((name) => ({ name })) }),
    );
    execFileSync(process.env.TIDE_JS_BIN || resolve('target/release/tide-js'), [root]);
    const platform = { darwin: 'macos', win32: 'windows' }[process.platform] ?? process.platform;
    const out = join(root, 'results', platform);
    const read = (name) => readFile(join(out, name + '.rgba'));
    const [dark, lit, faint, restored, still, turned, zero, rotated, start, edited] =
      await Promise.all(modes.flatMap((mode) => [read(mode + '-5'), read(mode)]));
    assert(restored.equals(dark) && zero.equals(dark));
    assert(still.equals(lit));
    const sample = (image, x) => {
      const offset = 4 * (200 * 640 + x);
      return [...image.subarray(offset, offset + 3)];
    };
    const [basic, matte, mirror, rough, skin] = [80, 200, 320, 440, 560].map((x) => sample(lit, x));
    assert.deepEqual(basic, [0, 255, 0]);
    assert.deepEqual(sample(dark, 80), basic);
    assert.deepEqual(sample(dark, 320), [0, 0, 0]);
    // The 0.08 minimum roughness blends the sharp and first filtered levels.
    assert(mirror[0] > 230 && mirror[2] < 60, String(mirror));
    assert(matte[2] > 200 && rough[2] > 160 && rough[0] < 150);
    assert(
      skin.every((v, i) => Math.abs(v - mirror[i]) < 5),
      String(skin),
    );
    assert(Math.abs(sample(faint, 320)[0] - 137) < 5);
    for (const image of [turned, rotated]) {
      const [red, , blue] = sample(image, 320);
      assert(red < 60 && blue > 230);
    }
    // A tilted coat reflects blue instead of the red highlight. A red
    // volume absorbs blue transmission. A zero green channel hides glass.
    const coat = sample(start, 200),
      tilt = sample(edited, 200);
    assert(coat[0] > 35 && coat[2] < 20 && tilt[2] > 35 && tilt[0] < 20, String([coat, tilt]));
    for (const x of [320, 440]) {
      const before = sample(start, x),
        after = sample(edited, x);
      assert(before[2] > 200 && after[2] < 40, String([x, before, after]));
    }
    for (const mode of modes) {
      const report = JSON.parse(await readFile(join(out, mode + '.json'), 'utf8'));
      const passes = report.trace.map((row) => row.passes[0]);
      // The view case bakes once during compile(), before the recorded passes.
      assert.equal(
        passes.reduce((bakes, p) => bakes + p.environmentBakes, 0),
        mode === 'view' ? 0 : 1,
      );
      if (mode === 'physical') {
        assert(passes.every((p) => p.surfaceBatches === 3));
        assert.equal(passes[6].surfaceEdits, 3);
        assert.equal(passes[6].textureBytes, 8); // thickness and revised alpha
        assert(passes.slice(7).every((p) => p.surfaceEdits === 0));
        continue;
      }
      assert(passes.every((p) => p.gpuSkins === 1 && p.surfaceBatches === 1));
      assert(passes.slice(1).every((p) => p.geometryUploads === 0));
      assert.equal(passes[6].textureBytes, mode === 'on' ? 64 * 32 * 4 : 0);
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
