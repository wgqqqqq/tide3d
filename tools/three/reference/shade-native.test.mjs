// Explicit device test. Build tide-js first, then run this test from the
// repository root with a desktop GPU. Ordinary JS-only tests need no device.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { bundleGame } from '../native/game-bundle.mjs';

const source = `
import * as T from 'three';
const renderer=new T.WebGLRenderer();
renderer.shaderPolicy='legacy'; // Exercise the opt-in compute/bake adapter.

const camera = new T.PerspectiveCamera(50,1,0.01,10);
camera.position.z=2;
const scene = new T.Scene();
const tint = { value:new T.Vector3(1,0,0) };
const image = new T.DataTexture(new Uint8Array([255,255,255,255]),1,1);
const mat = new T.ShaderMaterial({
  uniforms:{image:{value:image},tint},
  vertexShader:'varying vec2 t; void main(){ t=uv; gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.); }',
  fragmentShader:'varying vec2 t; uniform sampler2D image; uniform vec3 tint; void main(){gl_FragColor=vec4(texture2D(image,t).rgb*tint,1.);}',
});
scene.add(new T.Mesh(new T.PlaneGeometry(2,2),mat));
let frames=0, changes=0;
renderer.setAnimationLoop(()=>{
  if(++frames===18)tint.value.set(0,1,0);
  renderer.render(scene,camera);
  changes += renderer.info.tide.gpuShaderUpdates;
  globalThis.__tideReplayProbe={frames,changes};
});
`;
test('QuickJS keeps the colored vertex buffer resident and applies uniform edits', async () => {
  const root = await mkdtemp(resolve('target/shade-smoke-'));
  try {
    const input = join(root, 'test.js');
    await writeFile(input, source);
    const { bundle } = await bundleGame(input);
    await writeFile(join(root, 'shade.js'), bundle);
    await writeFile(join(root, 'manifest.json'), JSON.stringify({ cases: [{ name: 'shade' }] }));
    execFileSync(process.env.TIDE_JS_BIN || resolve('target/release/tide-js'), [root]);
    const path = join(
      root,
      'results',
      process.platform === 'darwin'
        ? 'macos'
        : process.platform === 'win32'
          ? 'windows'
          : process.platform,
      'shade',
    );
    const result = JSON.parse(await readFile(path + '.json', 'utf8'));
    assert.deepEqual(result.probe, { frames: 36, changes: 2 });
    assert.equal(result.draws, 1);
    const offset =
      (Math.floor(result.height / 2) * result.width + Math.floor(result.width / 2)) * 4;
    for (const [suffix, expected] of [
      ['-5', [255, 0, 0, 255]],
      ['', [0, 255, 0, 255]],
    ]) {
      const pixels = await readFile(path + suffix + '.rgba');
      assert.deepEqual([...pixels.subarray(offset, offset + 4)], expected);
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
