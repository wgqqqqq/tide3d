import { readFile, writeFile } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';
import { difference, png } from '../../compare/frame-metrics.mjs';
const root = resolve(process.env.TIDE_JS_OUT || 'target/three-native');
const { width, height, cases } = JSON.parse(await readFile(join(root, 'manifest.json'), 'utf8'));
const hosts = process.argv.length > 2 ? process.argv.slice(2) : ['macos', 'ios', 'android', 'web'];
const path = (host, name) => join(root, 'results', host, name);
for (const { name, sha256 } of cases) {
  assert.equal(
    createHash('sha256')
      .update(await readFile(join(root, name + '.js')))
      .digest('hex'),
    sha256,
  );
  const late = await readFile(path('macos', name + '.rgba'));
  const early = await readFile(path('macos', name + '-5.rgba'));
  for (const host of hosts) {
    const base = path(host, name);
    const run = JSON.parse(await readFile(base + '.json', 'utf8'));
    assert.equal(run.sha256 ?? run.bundleSHA256, sha256, 'Stale ' + base);
    const a = await readFile(base + '-5.rgba'),
      b = await readFile(base + '.rgba');
    const mae = difference(late, b).mae,
      mae5 = difference(early, a).mae;
    const motion = difference(a, b).changed;
    assert.equal(run.width, width);
    assert.equal(run.height, height);
    assert.equal(b.length, width * height * 4);
    assert(run.draws > 0 && run.instances > 0 && new Set(b).size > 32, 'Empty frame ' + base);
    if (
      ['gltf', 'pbr', 'geometry_cube', 'interactive_cubes', 'interactive_cubes_ortho'].includes(
        name,
      )
    )
      assert(motion > 100, 'Scene did not animate ' + base);
    await writeFile(base + '.png', png(b, width, height));
    await writeFile(base + '-5.png', png(a, width, height));
    await writeFile(
      base + '.json',
      JSON.stringify({ ...run, sha256, mae, mae5, motion }, null, 2) + '\n',
    );
    console.log(
      name,
      host,
      run.median.toFixed(2),
      run.p95.toFixed(2),
      run.draws,
      mae.toFixed(3),
      mae5.toFixed(3),
      motion,
    );
    assert(mae < 10 && mae5 < 10, 'Inspect diverging frames ' + base);
  }
}
