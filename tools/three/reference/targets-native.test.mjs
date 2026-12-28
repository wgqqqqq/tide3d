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
const scene=new T.Scene(),post=new T.Scene(),camera=new T.OrthographicCamera(-1,1,1,-1,0,10);
camera.position.z=2;
const target=new T.WebGLRenderTarget(56,32,{type:T.HalfFloatType});
const geo=new T.PlaneGeometry(2,2);
geo.deleteAttribute("normal"); // Exercise the native zero-filled column.
const mesh=new T.Mesh(geo,new T.MeshBasicMaterial({color:0xff0000}));
scene.add(mesh);
post.add(new T.Mesh(geo,new T.MeshBasicMaterial({map:target.texture})));
let frames=0,draws=0,edits=0,bytes=0,expanded=0;
function accumulate() {
  const stats=renderer.info.tide;
  draws+=stats.passDraws;
  edits+=stats.passEdits;
  bytes+=stats.passBytes;
  expanded+=stats.passExpandedBytes;
}
renderer.setAnimationLoop(()=>{
  if(++frames===18){
    target.setSize(40,24);
    mesh.material.color.setHex(0x00ff00);
  }
  renderer.setRenderTarget(target);
  renderer.render(scene,camera);
  accumulate();
  renderer.setRenderTarget(null);
  renderer.render(post,camera);
  accumulate();
  globalThis.__tideReplayProbe={frames,submitted:renderer.info.render.frame,draws,edits,bytes,expanded};
  if(frames===36)target.dispose();
});
`;
test('QuickJS samples a resized, per-frame render target before disposal', async () => {
  const root = await mkdtemp(resolve('target/target-smoke-'));
  try {
    const input = join(root, 'test.js');
    await writeFile(input, source);
    const { bundle } = await bundleGame(input);
    await writeFile(join(root, 'passes.js'), bundle);
    await writeFile(join(root, 'manifest.json'), JSON.stringify({ cases: [{ name: 'passes' }] }));
    execFileSync(process.env.TIDE_JS_BIN || resolve('target/release/tide-js'), [root]);
    const path = join(
      root,
      'results',
      process.platform === 'darwin'
        ? 'macos'
        : process.platform === 'win32'
          ? 'windows'
          : process.platform,
      'passes',
    );
    const result = JSON.parse(await readFile(path + '.json', 'utf8'));
    assert.deepEqual(result.probe, {
      frames: 36,
      submitted: 72,
      draws: 72,
      edits: 4,
      bytes: 25800,
      expanded: 47664,
    });
    assert.equal(result.draws, 2);
    assert.equal(result.path, 'ShaderPass');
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
