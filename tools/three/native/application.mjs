// Package an existing trusted local Vite application's entry for native QA.
// HTML nodes and canvas textures are live. No CSS painting, inline scripts,
// network, audio or disk-backed browser storage.
import { nativeGeometryCore } from './geometry-core.mjs';
import { readFile, mkdir, writeFile, copyFile, readdir } from 'node:fs/promises';
import { join, resolve, relative, basename, extname } from 'node:path';
import { createHash } from 'node:crypto';
import { build } from 'esbuild';
import woff from 'wawoff2';
import assert from 'node:assert/strict';

const [folder, flag] = process.argv.slice(2);
assert(
  folder && (!flag || flag === '--walk'),
  'Expected an application folder and optional --walk',
);
const out = resolve(process.env.TIDE_JS_OUT || 'target/app-probe'),
  dep = resolve('tools/campus/node_modules'),
  app = resolve(folder);
const kit = resolve('packages/three');
const here = resolve('tools/three/native');
const entry = join(app, 'src/main.ts');
const html = await readFile(join(app, 'index.html'), 'utf8');
assert(html.includes('./src/main.ts') && relative(app, out).startsWith('..'));
const bytes = await readFile(entry);
const hash = (x) => createHash('sha256').update(x).digest('hex');
const fontDir = join(app, 'src/fonts');
const fonts = (await readdir(fontDir).catch(() => []))
  .filter((name) => /\.(ttf|woff2)$/i.test(name))
  .sort();
const bootstrap = [
  "import {installDocument} from './document.js'",
  ...fonts.map((name, i) => 'import f' + i + ' from ' + JSON.stringify('font:' + name)),
  'installDocument(' +
    JSON.stringify(html) +
    ',[' +
    fonts
      .map((name, i) => '[' + JSON.stringify(basename(name, extname(name))) + ',f' + i + ']')
      .join(',') +
    '],"?inspect",true)',
].join('\n');
// Only the native application packager uses this loader. Unpack bytes in
// Rust in one call per resource instead of executing the JS base64 loop.
function binary(data) {
  const base64 = Buffer.from(data).toString('base64');
  return { contents: 'export default __native.unpack("' + base64 + '")', loader: 'js' };
}
const excluded = new Set();
const result = await build({
  entryPoints: [entry],
  nodePaths: [dep],
  bundle: true,
  format: 'iife',
  platform: 'browser',
  target: 'es2022',
  write: false,
  metafile: true,
  define: { 'import.meta.env.DEV': 'true' },
  banner: { js: '/* tide3d:large-scene */' },
  inject: [
    resolve('tools/three/text-decoder.js'),
    join(here, 'bootstrap.js'),
    ...(flag ? [resolve('tools/campus/native-walk.js')] : []),
  ],
  plugins: [
    {
      name: 'native-runtime-probe',
      setup(api) {
        api.onLoad({ filter: /\/three\.core\.js$/, namespace: 'file' }, async ({ path }) => ({
          contents: nativeGeometryCore(await readFile(path)),
          loader: 'js',
        }));
        api.onResolve({ filter: /\/bootstrap\.js$/ }, (a) =>
          a.path === join(here, 'bootstrap.js') ? { path: a.path, namespace: 'bootstrap' } : null,
        );
        api.onLoad({ filter: /.*/, namespace: 'bootstrap' }, () => ({
          contents: bootstrap,
          resolveDir: here,
        }));
        api.onResolve({ filter: /^font:/ }, (a) => ({ path: a.path.slice(5), namespace: 'font' }));
        api.onLoad({ filter: /.*/, namespace: 'font' }, async (a) => {
          assert(fonts.includes(a.path));
          const data = await readFile(join(fontDir, a.path));
          return binary(a.path.endsWith('.woff2') ? await woff.decompress(data) : data);
        });
        api.onResolve({ filter: /^three$/ }, () => ({ path: join(kit, 'index.js') }));
        api.onResolve({ filter: /^\.\/three\.core\.js$/ }, () => ({
          path: resolve('target/tide3d-three/three.core.js'),
        }));
        api.onResolve({ filter: /^\.\/backend\.js$/ }, (a) =>
          a.resolveDir === kit ? { path: join(here, 'binding.js') } : null,
        );
        api.onResolve({ filter: /\?raw$/ }, (a) => ({
          path: a.path.endsWith('three/LICENSE?raw')
            ? join(dep, 'three/LICENSE')
            : resolve(a.resolveDir, a.path.slice(0, -4)),
          namespace: 'text',
        }));
        api.onLoad({ filter: /.*/, namespace: 'text' }, async (a) => ({
          loader: 'text',
          contents: await readFile(a.path, 'utf8'),
        }));
        api.onResolve({ filter: /\.(mp3|ogg|aac|wav|m4a|css)$/i }, (a) => {
          if (!a.path.endsWith('.css')) excluded.add(basename(a.path));
          return { path: a.path, namespace: 'static-url' };
        });
        api.onLoad({ filter: /.*/, namespace: 'static-url' }, () => ({
          contents: 'export default "data:,"',
        }));
        api.onResolve({ filter: /\.webp$/i }, (a) => {
          const path = resolve(a.resolveDir, a.path);
          assert(!relative(app, path).startsWith('..'));
          return { path, namespace: a.namespace === 'asset' ? 'bytes' : 'asset' };
        });
        api.onLoad({ filter: /.*/, namespace: 'asset' }, (a) => {
          const name = JSON.stringify(relative(app, a.path));
          return {
            contents:
              'import data from ' +
              JSON.stringify(a.path) +
              '; (globalThis.__tideAssets??={})[' +
              name +
              ']=data; export default ' +
              name,
          };
        });
        api.onLoad({ filter: /.*/, namespace: 'bytes' }, async (a) =>
          binary(await readFile(a.path)),
        );
      },
    },
  ],
});
const code = result.outputFiles[0].contents;
const config = {
  width: 640,
  height: 400,
  warmup: 6,
  frames: 36,
  modules: Object.keys(result.metafile.inputs).filter((f) => f.endsWith('.ts')).length,
  excluded: [...excluded].sort(),
  walk: !!flag,
  cases: [{ name: 'entry', sourceHash: hash(bytes), sha256: hash(code) }],
};
console.log(config);
await mkdir(out, { recursive: true });
await writeFile(join(out, 'manifest.json'), JSON.stringify(config, null, 2));
await copyFile('target/tide3d-three/THREE-LICENSE.txt', join(out, 'THREE-LICENSE.txt'));
await writeFile(join(out, 'entry.js'), code);
