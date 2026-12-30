// The exact same bytes run on the QuickJS and WebGPU game hosts.
import { nativeGeometryCore } from './geometry-core.mjs';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';
import { createRequire } from 'node:module';
const requireNative = createRequire(import.meta.url);
const engine = requireNative('../../../packages/engine/package.json');
const revision = '9f75186752b0f456519e854f49f326e368bfa956';

// The TypeScript starter derives its Uint8Array modules from this same list.
export const binaryExtensions = ['.glb', '.bin', '.ttf', '.otf', '.wav'];

export async function bundleGame(
  entry,
  { before = [], after = [], reference = false, standalone = false, plugins = [] } = {},
) {
  if (standalone && !reference) throw Error('Standalone comparisons require upstream three.js');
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
    inject: standalone ? [] : [resolve('tools/three/text-decoder.js')],
    loader: Object.fromEntries(binaryExtensions.map((ext) => [ext, 'binary'])),
    plugins: [
      ...plugins,
      {
        name: 'tide-game',
        setup(api) {
          if (standalone)
            api.onResolve({ filter: /^@tide3d\// }, () => {
              throw Error('The upstream control cannot use the Tide3D SDK');
            });
          // Only games using Models need a glTF decoder. Keep the dependency
          // visible to tree shaking instead of installing a host global.
          api.onResolve({ filter: /^\.\/decode\.js$/ }, ({ resolveDir }) => {
            if (resolveDir === resolve('packages/engine'))
              return { path: resolve('tools/three/native/model-loader.js') };
          });
          // The benchmark swaps the renderer only. Both builds share the
          // same Three core, GLTFLoader, game logic and simulation protocol.
          api.onResolve({ filter: /^(three|@tide3d\/three)$/ }, () =>
            reference
              ? { namespace: 'reference', path: 'entry' }
              : { path: resolve('packages/three/index.js') },
          );
          if (reference) {
            api.onLoad({ namespace: 'reference', filter: /^entry$/ }, () => ({
              contents:
                "export * from './three.module.js'; export { WebGLRenderer as TideRenderer } from './three.module.js';",
            }));
            api.onResolve({ namespace: 'reference', filter: /^\.\/three\.module\.js$/ }, () => ({
              namespace: 'reference',
              path: 'module',
            }));
            api.onLoad({ namespace: 'reference', filter: /^module$/ }, () => ({
              contents: git('build/three.module.js'),
            }));
            api.onResolve({ namespace: 'reference', filter: /^\.\/three\.core\.js$/ }, () => ({
              namespace: 'core',
              path: 'r188',
            }));
          }
          // Resolve the same public entry points that a packaged app imports.
          api.onResolve({ filter: /^@tide3d\/engine(\/|$)/ }, ({ path }) => {
            const key = path.replace(engine.name, '.');
            if (reference && key === './composer') return;
            const entry = engine.exports[key];
            if (entry) return { path: resolve('packages/engine', entry.import) };
          });
          if (!reference) {
            api.onResolve({ filter: /^(?:three|@tide3d\/three)\/(?:webgpu|tsl)$/ }, () => ({
              path: resolve('packages/three/webgpu.js'),
            }));
            api.onResolve(
              {
                filter:
                  /^three\/addons\/tsl\/display\/(GaussianBlurNode|SMAANode|SSRNode|ReprojectedBeautyNode)\.js$/,
              },
              () => ({ path: resolve('packages/three/webgpu.js') }),
            );
            api.onResolve(
              {
                filter:
                  /^three\/addons\/postprocessing\/(EffectComposer|RenderPass|AfterimagePass|BokehPass|UnrealBloomPass|OutputPass|ShaderPass|FXAAPass)\.js$/,
              },
              () => ({ path: resolve('packages/engine/composer.js') }),
            );
          }
          // The pinned r188 loaders, objects and their utility modules
          // import 'three' through the same alias as the rest of the game.
          api.onResolve(
            {
              filter:
                /^three\/(?:addons|examples\/jsm)\/(?:loaders\/(?:GLTFLoader|SVGLoader|HDRCubeTextureLoader|HDRLoader)|objects\/MarchingCubes|environments\/(?:DebugEnvironment|RoomEnvironment)|textures\/FlakesTexture)\.js$/,
            },
            ({ path }) => ({
              namespace: 'gltf',
              path: path.replace(/^three\/(addons|examples\/jsm)\//, 'examples/jsm/'),
            }),
          );
          api.onResolve(
            { namespace: 'gltf', filter: /^\.\.\/utils\/(BufferGeometryUtils|SkeletonUtils)\.js$/ },
            ({ path }) => ({ namespace: 'gltf', path: 'examples/jsm/' + path.slice(3) }),
          );
          api.onResolve(
            {
              filter:
                /^three\/(addons|examples\/jsm)\/utils\/(?:BufferGeometryUtils|SkeletonUtils)\.js$/,
            },
            ({ path }) => ({
              namespace: 'gltf',
              path: path.replace(/^three\/(addons|examples\/jsm)\//, 'examples/jsm/'),
            }),
          );
          api.onResolve({ namespace: 'gltf', filter: /^\.\.\/loaders\/HDRLoader\.js$/ }, () => ({
            namespace: 'gltf',
            path: 'examples/jsm/loaders/HDRLoader.js',
          }));
          api.onLoad({ namespace: 'gltf', filter: /.*/ }, ({ path }) => ({ contents: git(path) }));
          const sdk = resolve('packages/three');
          api.onResolve({ filter: /^\.\/three\.core\.js$/ }, ({ resolveDir }) => {
            if (resolveDir === sdk) return { path: 'r188', namespace: 'core' };
          });
          api.onLoad({ filter: /.*/, namespace: 'core' }, () => ({
            contents: reference ? core : nativeGeometryCore(core),
          }));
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
    css: result.outputFiles.find((f) => f.path.endsWith('.css'))?.contents,
    license: git('LICENSE'),
    buildId: createHash('sha256').update(bundle).digest('hex'),
  };
}
