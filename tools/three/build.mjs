// Build from the repo root. Only the standalone bindings and pinned Three.js core ship.
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, readFile, copyFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import assert from 'node:assert/strict';
import { threeSource } from './native/upstream.mjs';
const upstream = threeSource();
const pkg = 'packages/three',
  out = resolve('target/tide3d-three');
const read = async (dir) => JSON.parse(await readFile(join(dir, 'package.json'), 'utf8'));
const manifest = await read(pkg);
const [metadata, core, license] = await Promise.all(
  ['package.json', 'build/three.core.js', 'LICENSE'].map(upstream),
);
const { name, version } = JSON.parse(metadata);
assert.equal(name, 'three');
assert.equal(
  version,
  manifest.dependencies['@types/three'],
  'Use the matching Three.js release for the bridge',
);
const tool = 'target/tools/wasm-bindgen' + (process.platform === 'win32' ? '.exe' : '');
const bindgen = process.env.WASM_BINDGEN || (existsSync(tool) ? tool : 'wasm-bindgen');
assert.equal(
  execFileSync(bindgen, ['--version'], { encoding: 'utf8' }).trim(),
  'wasm-bindgen 0.2.130',
);
execFileSync(
  process.env.CARGO || 'cargo',
  [
    'build',
    '--locked',
    '--release',
    '-p',
    'tide3d-three',
    ...(process.argv.includes('--frame-tape') ? ['--features', 'frame-tape'] : []),
    '--target',
    'wasm32-unknown-unknown',
    '--target-dir',
    'target',
  ],
  { stdio: 'inherit' },
);
await mkdir(out, { recursive: true });
execFileSync(
  bindgen,
  [
    '--target',
    'web',
    '--no-typescript',
    '--out-name',
    'backend',
    '--out-dir',
    out,
    'target/wasm32-unknown-unknown/release/tide3d_three.wasm',
  ],
  { stdio: 'inherit' },
);
await writeFile(join(out, 'three.core.js'), core);
await writeFile(join(out, 'THREE-LICENSE.txt'), license);
// The published manifest is also the browser module allowlist. Generated
// bindings and the pinned core above come from the build, never the source tree.
const generated = new Set(['backend.js', 'backend_bg.wasm', 'three.core.js', 'THREE-LICENSE.txt']);
for (const file of ['package.json', ...manifest.files]) {
  if (!generated.has(file)) await copyFile(join(pkg, file), join(out, file));
}
console.log('Built ' + out);
