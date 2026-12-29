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
let tick = 0;
renderer.setAnimationLoop(() => {
  const late = tick++ > 5;
  scene.environment = (mode === 'on' && !late) || (mode === 'off' && late) ? null : env;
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
  const modes = ['on', 'off', 'view', 'rotate'];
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
    const [dark, lit, faint, restored, still, turned, zero, rotated] = await Promise.all(
      modes.flatMap((mode) => [read(mode + '-5'), read(mode)]),
    );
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
    for (const mode of modes) {
      const report = JSON.parse(await readFile(join(out, mode + '.json'), 'utf8'));
      const passes = report.trace.map((row) => row.passes[0]);
      // The view case bakes once during compile(), before the recorded passes.
      assert.equal(
        passes.reduce((bakes, p) => bakes + p.environmentBakes, 0),
        mode === 'view' ? 0 : 1,
      );
      assert(passes.every((p) => p.gpuSkins === 1 && p.surfaceBatches === 1));
      assert(passes.slice(1).every((p) => p.geometryUploads === 0));
      assert.equal(passes[6].textureBytes, mode === 'on' ? 64 * 32 * 4 : 0);
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
