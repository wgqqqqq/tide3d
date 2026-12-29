// Build playable versions without the replay, frame probes or synthetic inputs.
// A single file per fleet size runs on the WebGPU and desktop Metal hosts.
import { mkdirSync, writeFileSync, copyFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { build, shell } from './build.mjs';
const root = resolve(
  process.env.FREIGHT_REPORT || join(process.env.FREIGHT_OUT || 'target/freight', 'report'),
);
for (const [name, host, count] of [
  ['nightport', 'web', 48],
  ['fleet', 'web', 1280],
  ['vanilla', 'vanilla', 48],
  ['sdk', 'sdk', 48],
]) {
  const dir = join(root, name);
  const { bundle, license, buildId } = await build(host, count);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'index.html'), shell(host));
  writeFileSync(join(dir, 'game.js'), bundle);
  writeFileSync(join(dir, 'THREE-LICENSE.txt'), license);
  if (host !== 'vanilla') {
    for (const file of ['backend.js', 'backend_bg.wasm'])
      copyFileSync(join('target/tide3d-three', file), join(dir, file));
  }
  console.log(name, buildId);
}
