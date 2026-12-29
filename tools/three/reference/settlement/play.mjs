// Playable builds do not contain the input script, capture hooks or accelerated steps.
import {
  mkdirSync,
  writeFileSync as write,
  copyFileSync as copy,
  readFileSync as read,
  existsSync,
} from 'node:fs';
import { join, resolve } from 'node:path';
import { bundleGame } from '../../native/game-bundle.mjs';
const root = resolve(process.argv[2] || 'target/settlement/play');
for (const [sample, name, image] of [
  ['nightport-storm', '夜港 · 暴雨断航', 'storm'],
  ['outpost', '赤峡 · 沙暴前哨', 'hero'],
]) {
  const { bundle, license, buildId } = await bundleGame('examples/' + sample + '/main.ts');
  const dir = join(root, sample);
  mkdirSync(dir, { recursive: true });
  write(join(dir, 'game.js'), bundle);
  write(join(dir, 'THREE-LICENSE.txt'), license);
  write(
    join(dir, 'index.html'),
    read('tools/three/native/game.html', 'utf8').replace(
      '<title>Tide3D',
      '<title>' + name + ' · Tide3D',
    ),
  );
  for (const file of ['backend.js', 'backend_bg.wasm'])
    copy(join('target/tide3d-three', file), join(dir, file));
  const frame = join('target/settlement', sample, '100/web', image + '.png');
  if (existsSync(frame)) copy(frame, join(root, sample + '.png'));
  console.log(sample, buildId);
}
copy('tools/three/reference/settlement/play.html', join(root, 'index.html'));
