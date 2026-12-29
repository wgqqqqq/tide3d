import { createRequire } from 'node:module';
import { resolve, join, dirname } from 'node:path';
import {
  readFileSync as read,
  writeFileSync as write,
  copyFileSync as copy,
  mkdirSync,
} from 'node:fs';
import { bundleGame } from '../../native/game-bundle.mjs';
const ts = createRequire(resolve('tools/campus/package.json'))('typescript');
export const root = resolve('examples/relay-station');
export const html = read('tools/three/native/game.html', 'utf8').replace(
  '<title>Tide3D</title>',
  '<title>雾岬中继站 · Tide3D</title>',
);
export function strict(entry) {
  const sdk = resolve('target/tide3d-three');
  const program = ts.createProgram([resolve(entry)], {
    strict: true,
    noEmit: true,
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    baseUrl: process.cwd(),
    skipLibCheck: true,
    paths: {
      '@tide3d/three': [sdk + '/index.d.ts'],
      '@tide3d/engine': [resolve('packages/engine/index.d.ts')],
      '@tide3d/engine/compute': [resolve('packages/engine/gpu-kernel.d.ts')],
      three: [sdk + '/node_modules/@types/three/index.d.ts'],
    },
  });
  const diags = ts.getPreEmitDiagnostics(program);
  return ts.formatDiagnostics(diags, {
    getCanonicalFileName: (x) => x,
    getCurrentDirectory: () => dirname(resolve(entry)),
    getNewLine: () => '\n',
  });
}
export async function build(entry, script = '') {
  entry = resolve(entry);
  const observer = {
    name: 'observe-relay',
    setup(api) {
      api.onLoad({ filter: /\.ts$/ }, ({ path }) => {
        if (path !== entry) return;
        return {
          contents: read(path, 'utf8') + '\n;' + script,
          loader: 'ts',
          resolveDir: dirname(path),
        };
      });
    },
  };
  return bundleGame(entry, { plugins: script ? [observer] : [] });
}
export async function publish(entry, dir) {
  mkdirSync(dir, { recursive: true });
  const { bundle, license, buildId } = await build(entry);
  write(join(dir, 'game.js'), bundle);
  write(join(dir, 'index.html'), html);
  write(join(dir, 'THREE-LICENSE.txt'), license);
  for (const file of ['backend.js', 'backend_bg.wasm'])
    copy('target/tide3d-three/' + file, join(dir, file));
  return buildId;
}
