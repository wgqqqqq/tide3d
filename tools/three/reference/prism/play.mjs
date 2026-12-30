// Interactive builds contain no replay driver. Keep storage isolated by author.
import { mkdirSync, writeFileSync, copyFileSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { execFileSync } from 'node:child_process';
import assert from 'node:assert/strict';
import { serve } from '../../serve.mjs';
import { build } from './harness.mjs';
const [mode = 'tide-web', version = 'v2', action = 'run'] = process.argv.slice(2);
assert.ok(['three', 'tide-web', 'tide-mac', 'port', 'port-web'].includes(mode));
assert.ok(['v1', 'v2'].includes(version));
const native = mode === 'tide-mac' || mode === 'port';
const author = mode === 'three' || mode === 'port' || mode === 'port-web' ? 'three' : 'tide';
const root = resolve(process.env.PRISM_OUT || 'target/prism');
const dir = join(root, 'play', version, mode);
mkdirSync(dir, { recursive: true });
const entry =
  mode === 'port'
    ? join(import.meta.dirname, version + '-port.js')
    : join(import.meta.dirname, version, author, 'main.ts');
const { bundle, buildId, license } = await build(entry, mode === 'port' ? 'adapter' : mode);
console.log(mode, buildId);
const file = join(dir, 'game.js');
writeFileSync(file, bundle);
writeFileSync(join(dir, 'THREE-LICENSE.txt'), license);
if (native) {
  if (action === 'run')
    execFileSync('target/release/tide-view', [file], {
      stdio: 'inherit',
      env: { ...process.env, TIDE_VIEW_SIZE: '1280x800', TIDE_SAVE_DIR: join(root, 'saves', mode) },
    });
} else {
  if (mode === 'three')
    writeFileSync(
      join(dir, 'index.html'),
      '<!doctype html><meta charset=utf-8><title>Prism · r188</title><style>body{margin:0;background:#091d31;display:grid;place-items:center;height:100dvh}</style><body><script type="module" src="./game.js"></script></body>',
    );
  else {
    copyFileSync('tools/three/native/game.html', join(dir, 'index.html'));
    for (const f of ['backend.js', 'backend_bg.wasm'])
      copyFileSync('target/tide3d-three/' + f, join(dir, f));
  }
  if (action === 'run')
    console.log(
      (await serve(dir, Number(process.env.PORT || (mode === 'three' ? 8137 : 8138)))).url,
    );
}
