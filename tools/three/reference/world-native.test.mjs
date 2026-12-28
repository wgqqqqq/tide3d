// Compare the default native packet path and the SDK fallback on the same GPU.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, readFile, rm } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { bundleGame } from '../native/game-bundle.mjs';

const scene = `
import * as T from 'three';
const renderer=new T.WebGLRenderer(), world=new T.Scene(), camera=new T.PerspectiveCamera(60,1.6,0.1,50);
camera.position.z=5;
const tiles=new T.Group(), geo=new T.BoxGeometry(.35,.35,.35);
for(let i=0;i<48;i++){
 const box=new T.Mesh(geo,new T.MeshBasicMaterial({color:0x0088ff}));
 box.position.set((i%8-3.5)*.78,(Math.floor(i/8)-2.5)*.72,0);
 tiles.add(box);
}
world.add(tiles);
const points=new Float32Array(3*28);
for(let i=0;i<28;i++){points[i*3]=i*.13-1.8;points[i*3+1]=i<14?1:-1;points[i*3+2]=i>25?8:1;}
const p=new T.BufferGeometry();
p.setAttribute('position',new T.BufferAttribute(points,3));
const map=new T.DataTexture(new Uint8Array([255,64,0,255,0,255,80,255]),2,1);
map.needsUpdate=true;
const stars=new T.Points(p,new T.PointsMaterial({map,size:.23}));
world.add(stars);
let tick=0;
renderer.setAnimationLoop(()=>{
  if(tick===6) tiles.children[3].position.y+=.35;
  if(tick===9) tiles.children[4].material.color.setHex(0xffff00);
  if(tick===12) tiles.rotation.z=.23;
  if(tick===14) world.add(tiles.children[2]);
  if(tick===15) tiles.children[8].matrixWorld.elements[12]=91;
  if(tick===18) stars.material.sizeAttenuation=false;
  if(tick===21) stars.material.size=14;
  if(tick===22) map.flipY=true;
  if(tick===24) map.offset.x=.5;
  if(tick===26) tiles.children[3].position.x=19;
  if(tick===27) tiles.children[4].visible=false;
  if(tick===29) tiles.children[4].visible=true;
  if(tick===30) tiles.children[2].material.color.setHex(0x00ff00);
  renderer.render(world,camera);tick++;
});
`;
test('native scene updates, per-instance tints and textured point quads match the reference', async () => {
  const root = await mkdtemp(resolve('target/world-smoke-'));
  try {
    const file = join(root, 'scene.js');
    await writeFile(file, scene);
    const { bundle } = await bundleGame(file);
    const modes = ['direct', 'native'];
    await writeFile(join(root, 'native.js'), bundle);
    await writeFile(
      join(root, 'direct.js'),
      Buffer.concat([
        Buffer.from('delete __native.createTransformTree;delete __native.preparePoints;\n'),
        bundle,
      ]),
    );
    await writeFile(
      join(root, 'manifest.json'),
      JSON.stringify({ cases: modes.map((name) => ({ name })) }),
    );
    execFileSync(process.env.TIDE_JS_BIN || resolve('target/release/tide-js'), [root]);
    const out = join(
      root,
      'results',
      process.platform === 'darwin'
        ? 'macos'
        : process.platform === 'win32'
          ? 'windows'
          : process.platform,
    );
    const [a, b] = await Promise.all(
      modes.map(async (k) => JSON.parse(await readFile(join(out, k + '.json'), 'utf8'))),
    );
    assert.equal(a.draws, b.draws);
    assert.equal(a.instances, b.instances);
    const stats = b.trace.map((t) => t.passes[0]);
    assert.equal(stats[0].matrixFullPasses, 1);
    assert.ok(stats[1].worldSkipped > 0);
    assert.equal(stats[1].nativePoints, 26);
    assert.equal(stats[1].nativeQuadBytes, 26 * 152);
    assert.equal(stats[6].matrixSparsePasses, 1);
    assert.ok(stats[6].worldInstances > 0);
    assert.ok(stats[9].worldInstances > 0);
    assert.equal(stats[12].matrixBitsetPasses, 1);
    assert.equal(stats[14].matrixFullPasses, 1);
    assert.equal(a.trace[1].passes[0].nativePoints, 0);
    for (const suffix of ['-5', '']) {
      const [x, y] = await Promise.all(modes.map((k) => readFile(join(out, k + suffix + '.rgba'))));
      assert.ok(x.equals(y), 'native and reference pixels differ at ' + (suffix || 'last tick'));
      assert.ok(new Set(x).size > 4);
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
