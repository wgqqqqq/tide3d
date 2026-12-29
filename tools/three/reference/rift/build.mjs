// One production bundle per author. The replay import exists only in measurement builds.
import { readFileSync as read, writeFileSync as write, mkdirSync, copyFileSync } from 'node:fs';
import { join, resolve, dirname } from 'node:path';
import { bundleGame } from '../../native/game-bundle.mjs';
import { strict } from '../relay/compiler.mjs';

const here = import.meta.dirname;
export const out = resolve(process.env.RIFT_OUT || 'target/rift');
export function source(pure) {
  return resolve(pure ? join(here, 'vanilla') : 'examples/rift-rush');
}
export const html = (pure) =>
  pure
    ? '<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>裂隙飞驰 · three.js</title><style>html,body{margin:0;background:#081220;overflow:hidden}canvas{display:block}</style><body><script src="./game.js"></script></body></html>'
    : read('tools/three/native/game.html', 'utf8').replace(
        '<title>Tide3D</title>',
        '<title>裂隙飞驰 · Tide3D</title>',
      );

export function check(pure) {
  const error = strict(join(source(pure), 'main.ts'));
  if (error) throw Error(error);
}
export function build(pure, commands) {
  const entry = join(source(pure), 'main.ts');
  const observer = {
    name: 'rift-replay',
    setup(api) {
      api.onLoad({ filter: /main\.ts$/ }, ({ path }) => {
        if (path !== entry) return;
        // Game.start() can create the renderer lazily. Resolve it after startup.
        const bind = pure
          ? 'renderer,step,draw'
          : 'renderer:game.renderer,step:()=>game.step(),draw:()=>game.render()';
        const extra =
          typeof commands === 'function'
            ? '\n;(' + commands.toString() + ')(scene);'
            : '\n;import {observe as observeRift} from ' +
              JSON.stringify(join(here, 'probe.mjs')) +
              ';\nobserveRift({scene,camera,' +
              bind +
              '},' +
              JSON.stringify(commands) +
              ');';
        return { contents: read(entry, 'utf8') + extra, loader: 'ts', resolveDir: dirname(path) };
      });
    },
  };
  return bundleGame(entry, {
    reference: pure,
    standalone: pure,
    plugins: commands ? [observer] : [],
  });
}
export async function publish(pure, dir) {
  const { bundle, license, buildId } = await build(pure);
  mkdirSync(dir, { recursive: true });
  write(join(dir, 'game.js'), bundle);
  write(join(dir, 'THREE-LICENSE.txt'), license);
  write(join(dir, 'index.html'), html(pure));
  if (!pure)
    for (const name of ['backend.js', 'backend_bg.wasm'])
      copyFileSync(join('target/tide3d-three', name), join(dir, name));
  return buildId;
}
