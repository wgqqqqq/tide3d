// Read-only SDK compatibility inventory. No npm installs in the fixture trees.
// Usage: node tools/three/reference/external.mjs DIR_WITH_THREE_CHECKOUTS
import { execFileSync } from 'node:child_process';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';

const root = resolve(process.argv[2] || '..');
const output = resolve(process.env.TIDE_JS_OUT || 'target/reference/external');
const report = [];
const pinned = [
  ['qiushi-city', '4e04504aff259f905a7be6004753080e827ae1d7', 'game/src'],
  ['hillclimb', 'd96aff341aef9ce7e31f3fe7f741f42d114af35a', 'src'],
  ['ox-alpha-3d-game', '20e5ca2299e95b0a99a01241e7b14db5e5786836', 'src'],
];
for (const [name, rev, dir] of pinned) {
  const repo = join(root, name);
  const src = join(repo, dir);
  const dest = join(output, name);
  assert.equal(
    execFileSync('git', ['-C', repo, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(),
    rev,
  );
  // A shallow sparse checkout is sufficient. Exclude audio source for OX.
  if (name === 'ox-alpha-3d-game') {
    const content = await readFile(join(src, 'render/post.ts'));
    assert.equal(
      createHash('sha256').update(content).digest('hex'),
      createHash('sha256')
        .update(execFileSync('git', ['-C', repo, 'show', 'HEAD:src/render/post.ts']))
        .digest('hex'),
    );
  }
  execFileSync(process.execPath, ['tools/campus/audit.mjs', src], {
    env: { ...process.env, TIDE_JS_OUT: dest },
  });
  const audit = JSON.parse(await readFile(join(dest, 'audit.json')));
  assert.deepEqual(audit.repository.initial, audit.repository.final);
  assert.equal(audit.repository.initial.clean, true);
  const { dependencies } = JSON.parse(await readFile(join(src, '..', 'package.json')));
  report.push({
    name,
    rev,
    dependency: dependencies.three,
    analyzedAgainst: audit.types,
    source: audit.source,
    missing: audit.missingRenderer.paths,
    missingReferences: audit.missingRenderer.references,
    firstArgumentMismatch: audit.totals.firstArgumentMismatch.references,
    imports: Object.keys(audit.addons),
    shaders: audit.constructors.ShaderMaterial?.count || 0,
  });
}
await mkdir(output, { recursive: true });
await writeFile(join(output, 'summary.json'), JSON.stringify(report, null, 2) + '\n');
console.log(report);
