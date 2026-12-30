import {
  readFileSync as read,
  writeFileSync as write,
  mkdirSync,
  copyFileSync as copy,
  existsSync,
} from 'node:fs';
import { resolve, dirname, join } from 'node:path';
import { bundleGame } from '../../native/game-bundle.mjs';
import { strict } from '../relay/compiler.mjs';

const here = import.meta.dirname,
  dir = resolve('target/city'),
  entry = resolve('examples/pocket-city/main.ts');
const errors = strict(entry);
if (errors) throw Error(errors);
const palette = resolve('packages/engine/district.js');
// The reference uses the exact same seeded art generator with upstream math
// and batches. Its graph solver and movement have no Tide3D dependency.
const reference = {
  name: 'upstream-city',
  setup(api) {
    api.onLoad({ filter: /\.(ts|js)$/ }, ({ path }) => {
      if (dirname(path) !== dirname(entry) && path !== palette) return;
      const contents = read(path, 'utf8')
        .replaceAll("'@tide3d/three'", "'three'")
        .replaceAll(
          "'@tide3d/engine/kits'",
          JSON.stringify(path.endsWith('/city.ts') ? palette : join(here, 'network.js')),
        );
      return { contents, loader: 'ts', resolveDir: dirname(path) };
    });
  },
};
for (const pure of [true, false]) {
  const { bundle, license, buildId } = await bundleGame(entry, {
    reference: pure,
    standalone: pure,
    plugins: pure ? [reference] : [],
    before: [join(here, 'trial.js')],
  });
  const out = join(dir, 'site', pure ? 'three' : 'web');
  mkdirSync(out, { recursive: true });
  write(join(out, 'game.js'), bundle);
  write(join(out, 'THREE-LICENSE.txt'), license);
  const canvas = 'canvas{display:block;width:100vw!important;height:100vh!important}';
  if (pure) {
    const shell =
      '<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=1"><title>掌上城市</title><style>body{margin:0;overflow:hidden;background:#0b2332}' +
      canvas +
      '</style><body><script>/*initial*/</script><script src="game.js"></script></body></html>';
    write(join(out, 'index.html'), shell);
    const js = Buffer.from(bundle)
      .toString()
      .replaceAll(/<\/script/gi, '<\\/script');
    write(
      join(dir, 'three.html'),
      shell.replace('<script src="game.js"></script>', () => '<script>' + js + '</script>'),
    );
  } else {
    write(
      join(out, 'index.html'),
      read('tools/three/native/game.html', 'utf8').replace('canvas { display: block; }', canvas),
    );
    for (const file of ['backend.js', 'backend_bg.wasm'])
      copy(join('target/tide3d-three', file), join(out, file));
    write(join(dir, 'native.js'), bundle);
  }
  console.log(out, buildId, bundle.length);
}
if (existsSync(join(here, 'index.html')))
  copy(join(here, 'index.html'), join(dir, 'site/index.html'));
