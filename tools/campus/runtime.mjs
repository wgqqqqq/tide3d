// In-memory, local-only startup probe for an existing Vite application.
// Do not write a modified app, an app bundle or assets to the file system.
import assert from 'node:assert/strict';
import { resolve, basename, dirname, join, relative } from 'node:path';
import { createHash } from 'node:crypto';
import { readFile, mkdir, writeFile } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { installWalk } from './walk-clock.js';
import { launch } from '../compare/browser.mjs';
const here = dirname(fileURLToPath(import.meta.url));
const [folder, ...modes] = process.argv.slice(2);
assert(folder && modes.length, 'Expected an existing app root and renderer(s)');
const app = resolve(folder);
const dir = resolve(process.env.TIDE_JS_OUT || 'target/compatibility');
const walk = process.env.TIDE_WALK === '1';
const samples = Number(process.env.TIDE_SAMPLES || 30);
assert(Number.isSafeInteger(samples) && samples >= 30 && samples <= 600);
if (walk) assert.equal(samples, 30);
const fixed = process.env.TIDE_FIXED === '1';
assert(!walk || !fixed, 'Use TIDE_WALK or TIDE_FIXED separately');
const dep = join(here, 'node_modules');
const bindings = resolve(process.env.TIDE_BINDINGS || 'target/tide3d-three');
const git = (...args) => execFileSync('git', ['-C', app, ...args], { encoding: 'utf8' }).trim();
const rev = git('rev-parse', 'HEAD');
const initial = git('status', '--porcelain');
const hash = (data) => createHash('sha256').update(data).digest('hex');
await mkdir(dir, { recursive: true });
const html = await readFile(join(app, 'index.html'), 'utf8');
const entry = 'src/main.ts';
assert(html.includes('./' + entry));
const pageHtml = html.replace('</head>', '<link rel="stylesheet" href="/src/main.css"></head>');
const base = 'http://127.0.0.1:8039';
const browser = await launch();
async function probe(mode) {
  assert(['three', 'strict', 'diagnostic'].includes(mode));
  const capture = mode === 'strict' && process.env.TIDE_CAPTURE === '1';
  const tide = mode !== 'three';
  const renderer = tide ? join(bindings, 'index.js') : join(dep, 'three/build/three.module.js');
  const assets = new Map(),
    excluded = new Set();
  const result = await build({
    entryPoints: [join(app, entry)],
    platform: 'browser',
    format: 'esm',
    bundle: true,
    target: 'es2022',
    write: false,
    metafile: true,
    outfile: join(dir, 'main.js'),
    nodePaths: [dep],
    define: {
      'import.meta.env.DEV': 'true',
      __TIDE_CAPTURE__: JSON.stringify(capture),
      __TIDE_DIAGNOSTIC__: JSON.stringify(mode === 'diagnostic'),
    },
    plugins: [
      {
        name: 'probe',
        setup(api) {
          api.onResolve({ filter: /\?raw$/ }, (a) => {
            const name = a.path.slice(0, -4);
            return {
              path: name.endsWith('/node_modules/three/LICENSE')
                ? join(dep, 'three/LICENSE')
                : resolve(a.resolveDir, name),
              namespace: 'license',
            };
          });
          api.onLoad({ filter: /.*/, namespace: 'license' }, async (a) => ({
            contents: await readFile(a.path, 'utf8'),
            loader: 'text',
          }));
          api.onResolve({ filter: /^probe:packet$/ }, () =>
            capture
              ? { path: join(here, '../three/packet.js') }
              : { path: 'empty', namespace: 'empty' },
          );
          api.onLoad({ filter: /.*/, namespace: 'empty' }, () => ({
            contents: 'export function prepare(){}',
          }));
          if (capture)
            api.onResolve({ filter: /^\.\/three\.core\.js$/ }, () => ({
              path: join(bindings, 'three.core.js'),
            }));
          api.onResolve({ filter: /^three$/ }, () => ({ path: join(here, 'observe.js') }));
          api.onResolve({ filter: /^probe:renderer$/ }, () => ({ path: renderer }));
          api.onResolve({ filter: /\.(mp3|ogg|wav|aac|m4a)$/i }, ({ path }) => {
            excluded.add(basename(path));
            return { path, namespace: 'offline' };
          });
          api.onLoad({ filter: /.*/, namespace: 'offline' }, () => ({
            contents: 'export default "data:,"',
          }));
          api.onResolve({ filter: /\.(webp|ttf|woff2)$/ }, (a) => {
            const file = resolve(a.resolveDir, a.path);
            assert(!relative(app, file).startsWith('..'));
            const path = '/' + relative(app, file);
            assets.set(path, file);
            return {
              path,
              external: a.kind === 'url-token',
              namespace: a.kind === 'url-token' ? 'file' : 'asset',
            };
          });
          api.onLoad({ filter: /.*/, namespace: 'asset' }, ({ path }) => ({
            contents: 'export default ' + JSON.stringify(path),
          }));
        },
      },
    ],
  });
  const resources = new Map([['/', ['text/html;charset=utf-8', pageHtml]]]);
  for (const file of result.outputFiles) {
    const js = file.path.endsWith('.js');
    resources.set('/src/main.' + (js ? 'ts' : 'css'), [
      js ? 'text/javascript' : 'text/css',
      Buffer.from(file.contents),
    ]);
  }
  if (tide)
    resources.set('/src/backend_bg.wasm', [
      'application/wasm',
      await readFile(join(bindings, 'backend_bg.wasm')),
    ]);
  const page = await browser.newPage({
    viewport: walk ? { width: 640, height: 400 } : { width: 800, height: 500 },
    serviceWorkers: 'block',
  });
  if (walk) await page.addInitScript(installWalk);
  const errors = [],
    blocked = [];
  const note = (e) => {
    const msg = String(e).slice(0, 620);
    if (!errors.includes(msg) && errors.length < 12) errors.push(msg);
  };
  page.on('pageerror', (e) => note(e.stack ?? e));
  page.on('console', (m) => {
    if (m.type() === 'error') note(m.text());
  });
  await page.route('**/*', async (route) => {
    const u = new URL(route.request().url());
    if (u.origin === base) {
      const path = decodeURIComponent(u.pathname);
      if (resources.has(path)) {
        const [contentType, body] = resources.get(path);
        return route.fulfill({ contentType, body });
      }
      if (assets.has(path)) return route.fulfill({ path: assets.get(path) });
    }
    blocked.push(u.pathname.slice(0, 100));
    return route.abort();
  });
  await page.addInitScript((fixed) => {
    if (fixed && window === window.top)
      localStorage.setItem(
        'yuquan.v1.options',
        JSON.stringify({ quality: 'high', autoTime: false, clock: 9.3, music: false }),
      );
    window.__samples = [];
    window.__attempts = 0;
    window.__times = [];
    window.__failures = [];
    window.__ends = [];
    window.__total = 0;
    const log = (e) => {
      if (window.__failures.length < 4) window.__failures.push(String(e?.stack ?? e).slice(0, 640));
    };
    const old = console.error;
    console.error = (...args) => {
      log(args[0]);
      old(...args);
    };
    window.addEventListener('error', (e) => log(e.error));
    window.addEventListener('unhandledrejection', (e) => log(e.reason));
  }, fixed);
  try {
    await page.goto(base + '/?inspect', { waitUntil: 'domcontentloaded', timeout: 90000 });
    await page
      .waitForFunction(
        () =>
          window.__failures.length ||
          document.querySelector('#load.error') ||
          (window.__times.length >= 12 && window.client?.mode?.() === 'title'),
        null,
        { timeout: 65000, polling: 150 },
      )
      .catch((e) => note(e.message));
    if (
      await page.evaluate(
        () =>
          !window.__failures.length &&
          window.client?.mode?.() === 'title' &&
          window.__times.length > 0,
      )
    ) {
      await page.screenshot({ path: join(dir, mode + '-title.png') });
      if (walk) {
        await page.evaluate(() => window.__walk());
        await page.screenshot({ path: join(dir, mode + '-game.png') });
        await page.evaluate(() => {
          const canvas = window.__testRenderer.domElement;
          canvas.setAttribute('data-capture', 'main');
          document.body.appendChild(canvas);
          canvas.style.cssText =
            'position:fixed!important;inset:0!important;display:block!important;visibility:visible!important;z-index:2147483647!important;width:640px!important;height:400px!important';
        });
        await page.screenshot({ path: join(dir, mode + '-canvas.png') });
      } else {
        await page.keyboard.press('Enter');
        await page
          .waitForFunction(
            () => window.client?.mode?.() === 'game' || window.__failures.length,
            null,
            { timeout: 10000 },
          )
          .catch((e) => note(e.message));
        const entered = await page.evaluate(() => window.__times.length);
        await page.waitForFunction(
          (n) => window.__times.length >= n + 15 || window.__failures.length,
          entered,
          { timeout: 20000 },
        );
        await page.screenshot({ path: join(dir, mode + '-idle.png') });
        if (capture) {
          // Read chunks locally, avoiding network or a second application build.
          const size = await page.evaluate(() => {
            window.__packet = window.__prepare();
            return window.__packet.size;
          });
          const chunk = 1024 * 1024;
          const file = join(dir, 'view.tide');
          for (let i = 0; i < size; i += chunk) {
            const encoded = await page.evaluate(
              async ([offset, len]) => {
                const buf = new Uint8Array(
                  await window.__packet.slice(offset, offset + len).arrayBuffer(),
                );
                let str = '';
                for (let j = 0; j < buf.length; j += 16384)
                  str += String.fromCharCode(...buf.subarray(j, j + 16384));
                return btoa(str);
              },
              [i, chunk],
            );
            await writeFile(file, Buffer.from(encoded, 'base64'), { flag: i ? 'a' : 'w' });
          }
          await page.evaluate(() => {
            window.__packet = null;
          });
        }
        await page.evaluate(() => {
          window.__start = window.__times.length;
          window.__from = { x: client.g.p.x, z: client.g.p.z };
        });
        await page.keyboard.down('w');
        await page
          .waitForFunction(
            (samples) =>
              window.__times.length - window.__start > samples + 12 || window.__failures.length,
            samples,
            { timeout: Math.max(26000, samples * 450) },
          )
          .catch((e) => note(e.message));
        await page.keyboard.up('w');
      }
      if (!walk) await page.screenshot({ path: join(dir, mode + '-game.png') });
    }
    const state = await page.evaluate((samples) => {
      const r = window.__testRenderer;
      const p = window.client?.g?.p;
      const displacement =
        window.__from && p ? Math.hypot(p.x - window.__from.x, p.z - window.__from.z) : null;
      const first = (window.__start ?? window.__times.length) + (window.__walkCpu ? 5 : 10);
      const times = window.__ends.slice(first - 1, first + samples);
      const intervals = times.slice(1).map((n, i) => n - times[i]);
      return {
        walkCpu: window.__walkCpu,
        trace: window.__samples.slice(first, first + samples),
        displacement,
        intervals,
        renderHz:
          intervals.length === samples
            ? (samples * 1000) / intervals.reduce((a, b) => a + b, 0)
            : null,
        canvas: [r?.domElement.width, r?.domElement.height],
        gameMs: window.__times.slice(first, first + samples),
        draw: window.__draw,
        tide: r?.isTideRenderer ?? false,
        backendReady: !!window.__ready,
        info: r?.info?.tide,
        firstInfo: window.__firstInfo,
        attempts: window.__attempts,
        frame: r?.info?.render?.frame,
        renderMs: window.__times.slice(0, 12),
        gameState: window.client?.mode?.(),
        load: document.getElementById('load')?.className,
        phase: document.getElementById('phase')?.innerText,
        failures: window.__failures,
      };
    }, samples);
    // V8 endpoint counters, not process RSS, Wasm total or GPU residency.
    const session = await page.context().newCDPSession(page);
    const heap = await session.send('Runtime.getHeapUsage');
    await session.detach();
    const report = {
      heap,
      mode,
      fixed,
      walk,
      rev,
      entryHash: hash(await readFile(join(app, entry))),
      sourceModules: Object.keys(result.metafile.inputs).filter((n) => n.endsWith('.ts')).length,
      audioImportsExcluded: excluded.size,
      browser: browser.version(),
      ...state,
      errors,
      blocked,
      unchanged: initial === git('status', '--porcelain'),
    };
    console.log(JSON.stringify({ ...report, trace: undefined }).slice(0, 1200));
    await writeFile(join(dir, mode + '.json'), JSON.stringify(report, null, 2) + '\n');
    assert.equal(report.unchanged, true);
    assert.equal(report.tide, tide);
    assert.equal(blocked.length, 0);
    if (mode !== 'strict' || process.env.TIDE_REQUIRE_GAME === '1') {
      assert.deepEqual(errors, []);
      assert.deepEqual(state.failures, []);
      assert.equal(state.gameState, 'game');
      assert(state.displacement > 0);
      assert.equal(state.intervals.length, samples);
      assert.equal(state.trace.length, samples);
      if (walk) {
        assert.equal(state.walkCpu.length, 30);
        assert(state.trace.every(({ width, height }) => width === 640 && height === 400));
      } else if (fixed)
        assert(state.trace.every(({ width, height }) => width === 800 && height === 500));
      if (tide) assert(state.info?.instances > 0 && state.info.adapter.startsWith('WebGPU'));
      if (mode === 'strict') assert(!state.info?.diagnostics);
    }
  } finally {
    await page.close();
  }
}
try {
  for (const mode of modes) await probe(mode);
} finally {
  await browser.close();
}
