// Run from the repository root after building the Wasm SDK.
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { bundleGame } from '../native/game-bundle.mjs';

const [source = 'examples/tide-vault/main.ts', dir = 'target/reference/game'] =
  process.argv.slice(2);
const out = resolve(dir);
await mkdir(out, { recursive: true });
const backend = resolve('target/tide3d-three');
const encode = async (name) => (await readFile(join(backend, name))).toString('base64');
const page = await readFile(new URL('player.html', import.meta.url), 'utf8');
for (const reference of [false, true]) {
  const { bundle, buildId, license } = await bundleGame(source, { reference });
  const name = reference ? 'three' : 'tide';
  const output = page
    .replace('BACKEND_B64', await encode('backend.js'))
    .replace('WASM_B64', await encode('backend_bg.wasm'))
    .replace('GAME_B64', bundle.toString('base64'))
    .replaceAll('RENDERER_NAME', reference ? 'three.js WebGL' : 'Tide3D WebGPU')
    .replace('GAME_HASH', buildId)
    .replace('THREE_LICENSE', license.toString());
  await writeFile(join(out, name + '.html'), output);
  await writeFile(join(out, name + '.js'), bundle);
  await writeFile(join(out, 'THREE-LICENSE.txt'), license);
  console.log(name, buildId, bundle.length, join(out, name + '.html'));
}
