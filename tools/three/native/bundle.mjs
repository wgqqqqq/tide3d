// Compile the entry *once*. Every host gets the very same JS bytes. Only
// __tideHost (renderer binding) and the platform event loop are injected.
import { nativeGeometryCore } from './geometry-core.mjs';
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join, basename, extname, resolve, dirname } from 'node:path';
import { execFileSync } from 'node:child_process';
import assert from 'node:assert/strict';
const { build } = await import(process.env.ESBUILD || 'esbuild');
const root = resolve(process.env.TIDE_JS_OUT || 'target/three-native');
const three = resolve(process.env.THREE_DIR || '../three.js');
const revision = '9f75186752b0f456519e854f49f326e368bfa956';
const git = (file) =>
  execFileSync('git', ['-C', three, 'show', revision + ':' + file], { maxBuffer: 4 << 20 });
const sha = (data) => createHash('sha256').update(data).digest('hex');
const out = (file, data) => writeFile(join(root, file), data);
await mkdir(join(root, 'textures'), { recursive: true });
const kit = resolve('packages/three');
const bindings = resolve('tools/three/native');
const entries = process.argv.slice(2).filter((a) => !a.startsWith('--asset='));
const assets = new Map();
for (const arg of process.argv.slice(2).filter((a) => a.startsWith('--asset='))) {
  const m = arg.match(/^--asset=([^=]+)=(.+)$/);
  assert(
    m && entries.length,
    'Expected a script followed by --asset=logical/path.glb=local/file.glb',
  );
  const [, name, file] = m;
  assert(
    name.split('/').every((part) => /^[a-zA-Z0-9_-][\w.-]*$/.test(part)) &&
      /\.(glb|gif)$/.test(name) &&
      !assets.has(name),
    'Expected a unique relative GLB or GIF path',
  );
  assets.set(name, resolve(file));
  await mkdir(dirname(join(root, name)), { recursive: true });
  await out(name, await readFile(file));
}
const scenes = entries.length
  ? entries
  : [
      'geometry_cube',
      'gltf',
      'pbr',
      'interactive_cubes',
      'interactive_cubes_ortho',
      'instancing_raycast',
    ];
const manifest = { revision, width: 640, height: 400, frames: 36, warmup: 6, cases: [] };
const core = git('build/three.core.js').toString();
await out('THREE-LICENSE.txt', git('LICENSE'));
if (!entries.length) await out('textures/crate.gif', git('examples/textures/crate.gif'));

for (const scene of scenes) {
  const name = basename(scene, extname(scene));
  assert(
    !['backend', 'manifest', 'index', 'serve'].includes(name) &&
      /^[\w-]+$/.test(name) &&
      !manifest.cases.some((c) => c.name === name),
    'Invalid or duplicate entry name',
  );
  const original = !entries.length && !['gltf', 'pbr'].includes(scene);
  const file = entries.length ? resolve(scene) : resolve('tools/three/' + name + '.js');
  const upstream = original ? 'examples/webgl_' + name + '.html' : null;
  const source = original
    ? git(upstream)
        .toString()
        .match(/<script type="module">([\s\S]*?)<\/script>/)[1]
    : await readFile(file, 'utf8');
  const prepared = await build({
    stdin: {
      contents: source,
      sourcefile: name + extname(file),
      resolveDir: dirname(file),
      loader: extname(file) === '.ts' ? 'ts' : 'js',
    },
    bundle: true,
    platform: 'neutral',
    format: 'iife',
    target: 'es2022',
    minify: true,
    write: false,
    inject: [
      join(bindings, '../text-decoder.js'),
      ...(!entries.length ? [join(bindings, 'seed.js')] : []),
      ...(!entries.length && name === 'geometry_cube' ? [join(bindings, 'crate.js')] : []),
      ...(assets.size ? [join(bindings, 'assets.js')] : []),
    ],
    plugins: [
      {
        name: 'tide-host',
        setup(api) {
          api.onResolve({ filter: /^tide:assets$/ }, () => ({
            path: 'registry',
            namespace: 'registry',
          }));
          api.onLoad({ filter: /.*/, namespace: 'registry' }, () => {
            const names = [...assets.keys()];
            const imports = names
              .map(
                (name, i) =>
                  'import file' + i + ' from ' + JSON.stringify('asset:' + assets.get(name)) + ';',
              )
              .join('\n');
            return {
              contents:
                imports +
                'export default {' +
                names.map((name, i) => JSON.stringify(name) + ':file' + i).join(',') +
                '};',
            };
          });
          api.onResolve({ filter: /^(three|@tide3d\/three)$/ }, () => ({
            path: join(kit, 'index.js'),
          }));
          api.onResolve({ filter: /^\.\/three\.core\.js$/ }, () => ({
            path: 'r188',
            namespace: 'core',
          }));
          api.onLoad({ filter: /.*/, namespace: 'core' }, () => ({
            contents: nativeGeometryCore(core),
          }));
          api.onResolve({ filter: /^\.\/backend\.js$/ }, (arg) =>
            arg.resolveDir === kit ? { path: join(bindings, 'binding.js') } : null,
          );
          // Browser-only developer overlays are excluded on all replay targets.
          api.onResolve(
            { filter: /^three\/addons\/libs\/(stats\.module|lil-gui\.module\.min)\.js$/ },
            () => ({ path: join(bindings, 'overlay.js') }),
          );
          api.onResolve({ filter: /^three\/addons\// }, (arg) => ({
            path: join(three, 'examples/jsm', arg.path.slice(13)),
          }));
          api.onLoad({ filter: /\.js$/ }, (arg) => {
            if (!arg.path.startsWith(join(three, 'examples/jsm/'))) return;
            return {
              contents: git(arg.path.slice(three.length + 1)).toString(),
              resolveDir: dirname(arg.path),
            };
          });
          api.onResolve({ filter: /\.glb$/, namespace: 'file' }, (arg) => ({
            path:
              file === resolve('tools/three/gltf.js') && arg.path === './reef-crowd.glb'
                ? resolve('examples/data/reef-crowd.glb')
                : resolve(arg.resolveDir, arg.path),
            namespace: 'glb',
          }));
          api.onLoad({ filter: /.*/, namespace: 'glb' }, (arg) => ({
            contents:
              'import bytes from ' +
              JSON.stringify('asset:' + arg.path) +
              ';export default bytes.buffer;',
          }));
          api.onResolve({ filter: /^asset:/ }, (arg) => ({
            path: arg.path === 'asset:crate' ? join(root, 'textures/crate.gif') : arg.path.slice(6),
            namespace: 'bytes',
          }));
          api.onLoad({ filter: /.*/, namespace: 'bytes' }, async (arg) => ({
            contents: await readFile(arg.path),
            loader: 'binary',
          }));
        },
      },
    ],
  });
  const bytes = prepared.outputFiles[0].contents;
  await out(name + '.js', bytes);
  manifest.cases.push({
    name,
    upstream,
    sourceHash: sha(source),
    sha256: sha(bytes),
    lines: source.trim().split('\n').length,
  });
  console.log(name, bytes.length, sha(bytes).slice(0, 12));
}
await out('manifest.json', JSON.stringify(manifest, null, 2) + '\n');
