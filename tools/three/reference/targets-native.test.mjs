// Explicit device test. Build tide-js first, then run this test from the
// repository root with a desktop GPU. Ordinary JS-only tests need no device.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { bundleGame } from '../native/game-bundle.mjs';

const source = (exposeMatrices) => `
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
if (${exposeMatrices}) {
  void mesh.modelViewMatrix;
  void post.children[0].modelViewMatrix;
}
let frames=0,draws=0,edits=0,bytes=0,expanded=0,transfers=0,matrices=0;
function accumulate() {
  const stats=renderer.info.tide;
  draws+=stats.passDraws;
  edits+=stats.passEdits;
  bytes+=stats.passBytes;
  expanded+=stats.passExpandedBytes;
  transfers+=stats.transferCalls;
  matrices+=stats.passNativeMatrices;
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
  globalThis.__tideReplayProbe={frames,submitted:renderer.info.render.frame,draws,edits,bytes,expanded,transfers,matrices};
  if(frames===36)target.dispose();
});
`;
test('QuickJS samples a resized target with compact and batched matrices before disposal', async () => {
  const root = await mkdtemp(resolve('target/target-smoke-'));
  try {
    const cases = [{ name: 'compact' }, { name: 'batched' }];
    for (const { name } of cases) {
      const input = join(root, name + '-input.js');
      await writeFile(input, source(name === 'compact'));
      const { bundle } = await bundleGame(input);
      await writeFile(join(root, name + '.js'), bundle);
    }
    await writeFile(join(root, 'manifest.json'), JSON.stringify({ cases }));
    execFileSync(process.env.TIDE_JS_BIN || resolve('target/release/tide-js'), [root]);
    const results = join(
      root,
      'results',
      process.platform === 'darwin'
        ? 'macos'
        : process.platform === 'win32'
          ? 'windows'
          : process.platform,
    );
    async function check(name, bytes) {
      const path = join(results, name);
      const result = JSON.parse(await readFile(path + '.json', 'utf8'));
      const { transfers, ...probe } = result.probe;
      assert.deepEqual(
        probe,
        { frames: 36, submitted: 72, draws: 72, matrices: 72, edits: 4, bytes, expanded: 47664 },
        name,
      );
      assert.equal(result.draws, 2);
      assert.equal(result.path, 'ShaderPass');
      const offset =
        (Math.floor(result.height / 2) * result.width + Math.floor(result.width / 2)) * 4;
      for (const [suffix, expected] of [
        ['-5', [255, 0, 0, 255]],
        ['', [0, 255, 0, 255]],
      ]) {
        const pixels = await readFile(path + suffix + '.rgba');
        assert.deepEqual([...pixels.subarray(offset, offset + 4)], expected, name);
      }
      return transfers;
    }
    // R63 batches unexposed view/model inputs (32 f64s) with the draw.
    // Exposed matrices still need one immediate call and 41 f32s per draw.
    const compact = await check('compact', 25800);
    const batched = await check('batched', 25800 + 72 * (32 * 8 - 41 * 4));
    assert.equal(compact - batched, 72);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

// One full-screen texture read with nearest sampling leaves fractional red
// values only at partially covered pixels resolved from the 4x color buffer.
test('QuickJS resolves resized 4x HDR, keeps canvas depth and blends additive color', async () => {
  const root = await mkdtemp(resolve('target/msaa-smoke-'));
  try {
    const input = join(root, 'input.js');
    await writeFile(
      input,
      `
import * as T from 'three';
const r = new T.WebGLRenderer();
const camera = new T.OrthographicCamera(-1, 1, 1, -1, 0.1, 10);
camera.position.z = 3;
const scene = new T.Scene(), post = new T.Scene();
const target = new T.WebGLRenderTarget(320, 200, {
  type:T.HalfFloatType, samples:4, magFilter:T.NearestFilter, minFilter:T.NearestFilter,
});
const plane = new T.PlaneGeometry(0.2, 0.2);
const triangle = new T.BufferGeometry();
triangle.setAttribute('position',new T.Float32BufferAttribute([-1,-1,0, 1,-1,0, -1,1,0],3));
const vertexShader = 'varying vec2 coord; void main(){coord=uv;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.0);}';
function solid(color,options={}) {
  return new T.ShaderMaterial({
    vertexShader,
    fragmentShader:'void main(){gl_FragColor=vec4('+color+');}',
    ...options
  });
}
scene.add(new T.Mesh(triangle,solid('1.0,0.0,0.0,1.0')));
post.add(new T.Mesh(new T.PlaneGeometry(2,2),new T.ShaderMaterial({
  vertexShader,
  uniforms:{image:{value:target.texture}},
  fragmentShader:'varying vec2 coord; uniform sampler2D image; void main(){gl_FragColor=texture2D(image,coord);}'
})));
function add(x,z,order,material) {
  const mesh = new T.Mesh(plane,material);
  mesh.position.set(x,0,z);
  mesh.renderOrder=order;
  post.add(mesh);
}
add(-0.5,0.6,1,solid('1.0,1.0,1.0,1.0',{colorWrite:false}));
add(-0.5,0.3,2,solid('0.0,0.0,1.0,1.0'));
add(-0.25,0.6,1,solid('1.0,1.0,1.0,1.0',{colorWrite:false,depthTest:false}));
add(-0.25,0.3,2,solid('0.0,0.0,1.0,1.0'));
add(-0.75,0.3,3,solid('0.0,1.0,0.0,0.5',{transparent:true,blending:T.AdditiveBlending}));
let frames=0;
r.setAnimationLoop(()=>{
  if(++frames===18) target.setSize(640,400);
  r.setRenderTarget(target);
  r.render(scene,camera);
  r.setRenderTarget(null);
  r.render(post,camera);
  globalThis.__tideReplayProbe={frames,width:target.width};
});
`,
    );
    const { bundle } = await bundleGame(input);
    await writeFile(join(root, 'msaa.js'), bundle);
    await writeFile(join(root, 'manifest.json'), JSON.stringify({ cases: [{ name: 'msaa' }] }));
    execFileSync(process.env.TIDE_JS_BIN || resolve('target/release/tide-js'), [root]);
    const path = join(
      root,
      'results',
      process.platform === 'darwin'
        ? 'macos'
        : process.platform === 'win32'
          ? 'windows'
          : process.platform,
      'msaa',
    );
    const { width, height, probe } = JSON.parse(await readFile(path + '.json', 'utf8'));
    assert.deepEqual(probe, { frames: 36, width: 640 });
    for (const suffix of ['-5', '']) {
      const pixels = await readFile(path + suffix + '.rgba');
      const rgb = (x) => {
        const at = (Math.floor(height / 2) * width + Math.floor(width * x)) * 4;
        return [...pixels.subarray(at, at + 3)];
      };
      assert.deepEqual(rgb(0.25), [255, 0, 0], 'color mask must still write depth');
      assert.deepEqual(rgb(0.375), [0, 0, 255], 'depthTest:false must skip depth writes');
      const [r, g, b] = rgb(0.125);
      assert.ok(r === 255 && Math.abs(g - 128) <= 1 && b === 0, 'red + half green');
      assert.deepEqual(rgb(0.75), [0, 0, 0]);
      let partial = 0;
      for (let i = 0; i < pixels.length; i += 4) if (pixels[i] > 0 && pixels[i] < 255) partial++;
      assert.ok(partial > 64, 'expected fractional coverage along the diagonal');
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
