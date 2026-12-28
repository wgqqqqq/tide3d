// The exact same bytes run on the QuickJS and WebGPU game hosts.
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';
import { createRequire } from 'node:module';
const requireNative = createRequire(import.meta.url);
const revision = '9f75186752b0f456519e854f49f326e368bfa956';

export async function bundleGame(entry, { before = [], after = [] } = {}) {
  const { build } = process.env.ESBUILD
    ? await import(process.env.ESBUILD)
    : requireNative('esbuild');
  const git = (file) =>
    execFileSync(
      'git',
      ['-C', resolve(process.env.THREE_DIR || '../three.js'), 'show', revision + ':' + file],
      { maxBuffer: 4 << 20 },
    );
  const core = git('build/three.core.js');
  const result = await build({
    stdin: {
      contents: [...before, entry, ...after]
        .map((path) => 'import ' + JSON.stringify(resolve(path)) + ';')
        .join('\n'),
      resolveDir: process.cwd(),
    },
    bundle: true,
    platform: 'neutral',
    format: 'iife',
    target: 'es2022',
    minify: true,
    write: false,
    inject: [resolve('tools/three/text-decoder.js')],
    loader: { '.glb': 'binary', '.bin': 'binary' },
    plugins: [
      {
        name: 'tide-game',
        setup(api) {
          api.onResolve({ filter: /^(three|@tide3d\/three)$/ }, () => ({
            path: resolve('packages/three/index.js'),
          }));
          api.onResolve({ filter: /^@tide3d\/engine$/ }, () => ({
            path: resolve('packages/engine/index.js'),
          }));
          const sdk = resolve('packages/three');
          api.onResolve({ filter: /^\.\/three\.core\.js$/ }, ({ resolveDir }) => {
            if (resolveDir === sdk) return { path: 'r188', namespace: 'core' };
          });
          api.onLoad({ filter: /.*/, namespace: 'core' }, () => ({ contents: core }));
          api.onResolve({ filter: /^\.\/backend\.js$/ }, ({ resolveDir }) => {
            if (resolveDir === sdk) return { path: resolve('tools/three/native/binding.js') };
          });
        },
      },
    ],
  });
  const bundle = Buffer.from(result.outputFiles[0].contents);
  return {
    bundle,
    license: git('LICENSE'),
    buildId: createHash('sha256').update(bundle).digest('hex'),
  };
}
