import { createHash } from 'node:crypto';
import {
  readFileSync as read,
  writeFileSync as write,
  copyFileSync as copy,
  mkdirSync,
} from 'node:fs';
import { join, resolve, dirname } from 'node:path';
import { bundleGame } from '../../native/game-bundle.mjs';
import { strict } from '../relay/compiler.mjs';
export const out = resolve(process.env.MOTION_OUT || 'target/mobility');
export const hosts = ['three', 'web', 'webkit', 'metal'];
export const names = { solara: '日落飞驰', warehouse: '自动化物流仓库' };
export const upstream = (host) => host === 'three' || host === 'webkit';
const here = import.meta.dirname;
// The ordinary game hash excludes the Rust binary and the WKWebView launcher.
export function runtimeFiles(host) {
  const paths = {
    metal: ['target/release/tide-view'],
    web: ['target/tide3d-three/backend.js', 'target/tide3d-three/backend_bg.wasm'],
    webkit: [process.env.RIFT_WEBKIT || 'target/rift-wk/Rift-WebKit'],
    three: [],
  };
  return paths[host].map((path) => createHash('sha256').update(read(path)).digest('hex'));
}

export function html(name, pure) {
  const title = names[name] + ' · ' + (pure ? 'three.js' : 'Tide3D');
  return pure
    ? '<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>' +
        title +
        '</title><body style="margin:0;overflow:hidden;background:#081220"><script src="./game.js"></script></body></html>'
    : read('tools/three/native/game.html', 'utf8')
        .replace('lang="en"', 'lang="zh-CN"')
        .replace('<title>Tide3D</title>', '<title>' + title + '</title>')
        .replace(
          'canvas { display: block; }',
          'canvas { display: block; width:min(100vw,160vh) !important; height:min(100vh,62.5vw) !important; }',
        );
}
export function check(name) {
  const err = strict(resolve('examples', name, 'main.ts'));
  if (err) throw Error(err);
}
export async function build(name, pure, probe = false) {
  const entry = resolve('examples', name, 'main.ts');
  const plugin = {
    name: 'mobility',
    setup(api) {
      // The standalone build still rejects all @tide3d imports outside these game files.
      api.onLoad({ filter: /\.ts$/ }, ({ path }) => {
        if (dirname(path) !== dirname(entry)) return;
        let code = read(path, 'utf8');
        if (pure)
          code = code
            .replaceAll("'@tide3d/three'", "'three'")
            .replaceAll(/'@tide3d\/engine(?:\/kits)?'/g, JSON.stringify(join(here, 'reference.js')));
        if (probe && path === entry)
          code +=
            '\n;import { replay } from ' +
            JSON.stringify(join(here, 'probe.js')) +
            ';replay(game, scene, camera, ' +
            JSON.stringify(name) +
            (name === 'warehouse' ? ', () => shift.flow.agents' : '') +
            ');';
        return { contents: code, resolveDir: dirname(entry), loader: 'ts' };
      });
    },
  };
  return bundleGame(entry, { reference: pure, standalone: pure, plugins: [plugin] });
}
export async function publish(name, pure, dir) {
  const { bundle, license, buildId } = await build(name, pure);
  mkdirSync(dir, { recursive: true });
  write(join(dir, 'index.html'), html(name, pure));
  write(join(dir, 'game.js'), bundle);
  write(join(dir, 'THREE-LICENSE.txt'), license);
  if (!pure)
    for (const file of ['backend.js', 'backend_bg.wasm'])
      copy(join('target/tide3d-three', file), join(dir, file));
  return buildId;
}
