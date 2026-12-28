// The two scenes differ only by the availability of the sparse palette API.
// Keep a matching camera and input clock and compare both actual GPU readbacks.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, readFile, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
import { bundleGame } from '../native/game-bundle.mjs';

const scene = `
import * as T from 'three';
const r = new T.WebGLRenderer(), world = new T.Scene();
const camera = new T.PerspectiveCamera(50, 1.6, 0.1, 50);
camera.position.z = 5;
r.toneMapping = T.ACESFilmicToneMapping;
world.add(new T.AmbientLight(0xffffff, 0.5), new T.DirectionalLight(0xffdcee, 2));
const g = new T.BoxGeometry(0.75, 0.75, 0.75);
const tiles = [];
for (let i = 0; i < 24; i++) {
  const tile = new T.Mesh(g, new T.MeshStandardMaterial({color: 0x6699cc, roughness: (i + 1) / 32}));
  tile.position.set(i % 6 - 2.5, Math.floor(i / 6) - 1.5, 0);
  tile.rotation.x = tile.rotation.y = .24;
  world.add(tile);
  tiles.push(tile);
}
let tick = 0;
r.setAnimationLoop(() => {
  if (tick === 2) tiles[1].material.color.setHex(0xff9933);
  if (tick === 3) tiles[7].material.emissive.setHex(0x008800);
  if (tick === 5) tiles[4].material.roughness = .98;
  if (tick === 7) tiles[23].visible = false;
  if (tick === 8) tiles[23].visible = true;
  if (tick === 10) tiles[0].visible = false;
  if (tick === 11) tiles[0].visible = true;
  if (tick === 14) tiles[21].material.toneMapped = false;
  if (tick === 17) tiles[5].material = tiles[1].material;
  if (tick === 21) tiles[17].material.metalness = .55;
  if (tick === 22) world.add(tiles[3]);
  if (tick === 30) tiles[21].material.emissive.setRGB(1.2, 0, .02);
  r.render(world, camera);
  tick++;
});
`;

test('native material deltas match full palettes after edits, compaction and slot reuse', async () => {
  const root = await mkdtemp(resolve('target/materials-smoke-'));
  try {
    const file = join(root, 'scene.js');
    await writeFile(file, scene);
    const { bundle } = await bundleGame(file);
    const modes = ['full', 'sparse'];
    await writeFile(join(root, 'sparse.js'), bundle);
    await writeFile(
      join(root, 'full.js'),
      Buffer.concat([Buffer.from('delete __native.render_materials;\n'), bundle]),
    );
    await writeFile(
      join(root, 'manifest.json'),
      JSON.stringify({ cases: modes.map((name) => ({ name })) }),
    );
    execFileSync(process.env.TIDE_JS_BIN || resolve('target/release/tide-js'), [root]);
    const platform = { darwin: 'macos', win32: 'windows' }[process.platform] ?? process.platform;
    const out = join(root, 'results', platform);
    const [full, sparse] = await Promise.all(
      modes.map(async (k) => JSON.parse(await readFile(join(out, k + '.json'), 'utf8'))),
    );
    assert.equal(sparse.draws, full.draws);
    assert.equal(sparse.instances, full.instances);
    const a = full.trace.map((t) => t.passes[0]);
    const b = sparse.trace.map((t) => t.passes[0]);
    assert.equal(a[1].materialBytes, 24 * 32);
    assert.equal(b[0].materialBytes, 24 * 32);
    assert.equal(b[1].materialReused, 24);
    assert.equal(b[1].materialBytes, 0);
    assert.equal(b[2].materialEdits, 0); // instance tint only
    assert.equal(b[3].materialBytes, 36);
    assert.equal(b[7].materialEdits, 0); // tail truncation needs no row payload
    assert.equal(b[8].materialEdits, 1);
    assert.equal(b[10].materialEdits, 23);
    assert.equal(b[14].materialEdits, 1);
    assert.equal(b[17].materialSlots, 23);
    assert.equal(b[21].materialEdits, 1);
    for (const [i, row] of a.entries()) {
      assert.equal(row.materialSlots, b[i].materialSlots);
      assert.equal(row.transferBytes - row.materialBytes, b[i].transferBytes - b[i].materialBytes);
    }
    const sum = (frames) => frames.reduce((n, frame) => n + frame.materialBytes, 0);
    assert.ok(sum(b) < sum(a) / 3);
    console.log('Palette bytes over 36 frames, full and sparse', sum(a), sum(b));
    for (const suffix of ['-5', '']) {
      const [x, y] = await Promise.all(modes.map((k) => readFile(join(out, k + suffix + '.rgba'))));
      assert.ok(x.equals(y) && new Set(x).size > 4);
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
