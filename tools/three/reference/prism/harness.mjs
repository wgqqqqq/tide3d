import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { readFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { engineTypes } from '../../engine-types.mjs';
import { bundleGame } from '../../native/game-bundle.mjs';
import { captureWeb, native } from '../capture-run.mjs';
import { launch } from '../../../compare/browser.mjs';
import { revision } from '../../official/assets.mjs';
import assert from 'node:assert/strict';

const read = (f) => readFileSync(f, 'utf8');
const ts = createRequire(resolve('tools/campus/package.json'))('typescript');
const sdk = resolve('target/tide3d-three');
export function types(entry, pure) {
  const program = ts.createProgram([entry], {
    strict: true,
    noEmit: true,
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    skipLibCheck: true,
    paths: pure
      ? {
          'three/webgpu': [sdk + '/node_modules/@types/three/build/three.webgpu.d.ts'],
        }
      : { '@tide3d/three': [sdk + '/index.d.ts'], ...engineTypes },
  });
  const errors = ts.getPreEmitDiagnostics(program);
  if (errors.length)
    throw Error(
      ts.formatDiagnostics(errors, {
        getCanonicalFileName: (x) => x,
        getCurrentDirectory: process.cwd,
        getNewLine: () => '\n',
      }),
    );
}
const webHTML = (pure) =>
  pure
    ? '<!doctype html><style>body{margin:0}canvas{display:block}</style><body><script type="module" src="/game.js"></script></body>'
    : read('tools/three/native/game.html');
const upstream = (name) =>
  execFileSync(
    'git',
    ['-C', resolve(process.env.THREE_DIR || '../three.js'), 'show', revision + ':build/' + name],
    { maxBuffer: 8 << 20 },
  ).toString();

// An unmodified r188 WebGPU build in Chrome. The native adapter is an
// independent experiment: name it explicitly and count it separately.
export async function build(entry, mode, commands, smoke = false) {
  const pure = mode === 'three';
  const adapter = mode === 'adapter' || mode === 'port-web';
  const file = resolve(entry);
  const launchCode = [
    'import * as app from ' + JSON.stringify(file) + ';',
    commands
      ? 'import { replay } from ' + JSON.stringify(join(import.meta.dirname, 'probe.js')) + ';'
      : '',
    '(async()=>{',
    pure ? 'await app.renderer.init();' : 'await app.renderer.ready;',
    'app.start();',
    commands
      ? 'replay(app,' + JSON.stringify(commands) + ');'
      : smoke
        ? 'globalThis.trialApp=app;'
        : '',
    '})();',
  ].join('\n');
  const plugins = [
    {
      name: 'prism',
      setup(api) {
        api.onResolve({ filter: /prism-bootstrap-entry\.mjs$/ }, () => ({
          namespace: 'workshop',
          path: 'boot',
        }));
        api.onLoad({ filter: /.*/, namespace: 'workshop' }, () => ({
          contents: launchCode,
          resolveDir: process.cwd(),
        }));
        if (pure || adapter) {
          api.onResolve({ filter: /^three\/webgpu$/ }, () => ({
            namespace: 'upstream',
            path: adapter ? 'adapter' : 'three.webgpu.js',
          }));
          api.onResolve(
            { filter: /^\.\/three\.(nodes|core)\.js$/, namespace: 'upstream' },
            ({ path }) => ({ namespace: 'upstream', path: path.slice(2) }),
          );
          api.onLoad({ filter: /.*/, namespace: 'upstream' }, ({ path }) => ({
            contents:
              path === 'adapter' ? read(join(import.meta.dirname, 'adapter.js')) : upstream(path),
            resolveDir: process.cwd(),
          }));
        }
      },
    },
  ];
  return bundleGame('prism-bootstrap-entry.mjs', { reference: pure, standalone: pure, plugins });
}
export async function smoke(entry, mode, dir) {
  const pure = mode === 'three';
  mkdirSync(dir, { recursive: true });
  types(entry, pure);
  const { bundle, buildId } = await build(entry, mode, null, true);
  const browser = await launch();
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    const errors = [],
      warnings = [];
    page.on('pageerror', (e) => errors.push(e.message));
    page.on('console', (m) => {
      if (m.type() === 'error') errors.push(m.text().slice(0, 300));
      if (m.type() === 'warning') warnings.push(m.text().slice(0, 300));
    });
    const assets = {
      '/': ['text/html', webHTML(pure)],
      '/game.js': ['text/javascript', bundle],
      '/backend.js': ['text/javascript', readFileSync(join(sdk, 'backend.js'))],
      '/backend_bg.wasm': ['application/wasm', readFileSync(join(sdk, 'backend_bg.wasm'))],
    };
    await page.route('http://127.0.0.1/**', (r) => {
      const f = assets[new URL(r.request().url()).pathname];
      return r.fulfill(f ? { contentType: f[0], body: f[1] } : { status: 204 });
    });
    try {
      await page.goto('http://127.0.0.1/');
      await page.waitForFunction(
        () => globalThis.trialApp?.scene.userData.trial?.phase === 'play',
        null,
        { timeout: 6500 },
      );
      const browserBackend = await page.evaluate(() => {
        const r = globalThis.trialApp.renderer;
        return {
          w: r.domElement.width,
          h: r.domElement.height,
          gpu: !!r.domElement.getContext('webgpu'),
          upstream: !!r.backend?.isWebGPUBackend,
        };
      });
      assert.deepEqual(browserBackend, { w: 1280, h: 800, gpu: true, upstream: pure });
      await page.keyboard.down('ArrowRight');
      await page.waitForFunction(() => globalThis.trialApp.scene.userData.trial.x > 0.25, null, {
        timeout: 4000,
      });
      await page.keyboard.up('ArrowRight');
      await page.screenshot({ path: join(dir, 'start.png') });
      const state = await page.evaluate(() => globalThis.trialApp.scene.userData.trial);
      assert(state.remaining > 0 && state.remaining < 45);
      assert(!errors.length, errors.join('\n'));
      return { buildId, browserBackend, state, errors, warnings };
    } catch (e) {
      throw Error([e.message, ...errors].join('\n').slice(0, 2400));
    }
  } finally {
    await browser.close();
  }
}
export async function visit(entry, mode, dir, profile, commands) {
  mkdirSync(dir, { recursive: true });
  const { bundle, buildId } = await build(entry, mode, commands);
  const playable = (await build(entry, mode)).buildId;
  const data =
    mode === 'tide-mac' || mode === 'adapter'
      ? native(dir, bundle, profile, commands[0][2] === 'reload')
      : await captureWeb(dir, bundle, false, profile, webHTML(mode === 'three'));
  assert.deepEqual(
    Object.keys(data.states),
    commands.flatMap((row) => (row[2] ? [row[2]] : [])),
  );
  const result = { mode, buildId, playable, ...data };
  writeFileSync(join(dir, 'result.json'), JSON.stringify(result, null, 2) + '\n');
  return result;
}
