// Stage two copies of each upstream page. Only the URL bound to "three" changes.
import { execFileSync } from 'node:child_process';
import { copyFile, cp, mkdir, writeFile, readFile } from 'node:fs/promises';
import { resolve, join, dirname } from 'node:path';
import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';

const revision = '9f75186752b0f456519e854f49f326e368bfa956';
const upstream = resolve(process.env.THREE_DIR || '../three.js');
const root = resolve('target/three-examples');
const bytes = (file) =>
  execFileSync('git', ['-C', upstream, 'show', revision + ':' + file], { maxBuffer: 4 << 20 });
const put = async (file, data) => {
  const p = join(root, file);
  await mkdir(dirname(p), { recursive: true });
  await writeFile(p, data);
};
const sha = (data) => createHash('sha256').update(data).digest('hex');
const kit = 'target/tide3d-three';
assert.equal(
  sha(await readFile(kit + '/three.core.js')),
  sha(bytes('build/three.core.js')),
  'Core revision mismatch',
);
await cp(kit, join(root, 'tide3d-three'), { recursive: true });
for (const file of [
  'LICENSE',
  'build/three.core.js',
  'build/three.module.js',
  'examples/main.css',
  'examples/textures/crate.gif',
  'examples/jsm/libs/stats.module.js',
  'examples/jsm/libs/lil-gui.module.min.js',
  'examples/jsm/controls/OrbitControls.js',
])
  await put(file, bytes(file));
const cases = {};
const script = (s) => s.match(/<script type="module">([\s\S]*?)<\/script>/)[1];
for (const name of [
  'geometry_cube',
  'instancing_raycast',
  'interactive_cubes',
  'interactive_cubes_ortho',
]) {
  const file = 'examples/webgl_' + name + '.html',
    original = bytes(file).toString();
  const changed = original.replace('"../build/three.module.js"', '"../tide3d-three/index.js"');
  assert.notEqual(changed, original);
  assert.equal(script(changed), script(original));
  await put(file, original);
  await put('examples/tide_' + name + '.html', changed);
  cases[name] = {
    source: file,
    adapted: 'examples/tide_' + name + '.html',
    moduleSHA256: sha(script(original)),
    lines: script(original).trim().split('\n').length,
  };
}
await put('sources.json', JSON.stringify({ revision, cases }, null, 2) + '\n');
await copyFile('tools/three/serve.mjs', join(root, 'serve.mjs'));
await cp('tools/three/starter', join(root, 'starter'), { recursive: true });
const tarball = execFileSync(
  process.platform === 'win32' ? 'npm.cmd' : 'npm',
  ['pack', './' + kit, '--silent', '--pack-destination', root],
  { encoding: 'utf8' },
).trim();
await put(
  'starter/package.json',
  JSON.stringify(
    {
      name: 'tide3d-three-starter',
      private: true,
      type: 'module',
      scripts: { dev: 'vite', build: 'tsc --noEmit && vite build' },
      dependencies: { '@tide3d/three': 'file:../' + tarball },
      devDependencies: { typescript: '5.9.3', vite: '6.4.1' },
    },
    null,
    2,
  ) + '\n',
);
console.log('Staged ' + Object.keys(cases).length + ' unchanged example scripts in ' + root);
