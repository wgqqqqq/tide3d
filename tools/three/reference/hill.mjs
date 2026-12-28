// Build the pinned upstream client in memory. No Next API server, network,
// server-side rendering, source edits, or persistent application bundle.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { createHash } from 'node:crypto';
import { resolve, join, relative } from 'node:path';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { launch } from '../../compare/browser.mjs';

const [repoPath, ...selected] = process.argv.slice(2);
const repo = resolve(repoPath || '../hillclimb');
const dep = resolve('target/hill-deps/node_modules');
const sdk = resolve(process.env.TIDE_HILL_SDK || 'target/tide3d-three');
const output = resolve(process.env.TIDE_HILL_OUT || 'target/reference/hill');
const rev = 'd96aff341aef9ce7e31f3fe7f741f42d114af35a';
assert(relative(repo, output).startsWith('..'), 'Keep generated files outside the game');
const git = (...args) => execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8' });
const verify = () => {
  assert.equal(git('rev-parse', 'HEAD').trim(), rev);
  assert.equal(git('status', '--porcelain'), '');
};
verify();
await mkdir(output, { recursive: true });
const { build, transform } = createRequire(new URL('../../campus/package.json', import.meta.url))(
  'esbuild',
);
const require = createRequire(join(dep, '../package.json'));
const postcss = require('postcss');
const tw = require('tailwindcss');
const entry = git('show', rev + ':app/page.tsx');
const styles = git('show', rev + ':app/globals.css');
const theme = git('show', rev + ':tailwind.config.ts');
const hash = (s) => createHash('sha256').update(s).digest('hex');
assert.equal(hash(theme), 'adecc5aa5ab880efce9aef1b3b3df016865665ca446b561f789a796a7883a1a7');
const es = await transform(theme, { loader: 'ts', format: 'esm' });
const { default: config } = await import(
  'data:text/javascript;base64,' + Buffer.from(es.code).toString('base64')
);
const { css } = await postcss([
  tw({ ...config, content: [{ raw: entry, extension: 'tsx' }, join(repo, 'src/**/*.{ts,tsx}')] }),
]).process(styles, { from: undefined });
const origin = 'http://127.0.0.1:8092';
async function client(mode) {
  assert.ok(['three', 'tide'].includes(mode));
  const three = mode === 'three' ? join(dep, 'three/build/three.module.js') : join(sdk, 'index.js');
  const capture = mode === 'tide' && process.env.TIDE_CAPTURE === '1';
  const built = await build({
    stdin: {
      contents: `import React from 'react';import {createRoot} from 'react-dom/client';
      import Home from 'upstream-page';
      ${capture ? "import {prepare} from 'probe:packet';window.__makePacket=prepare;" : ''}
      createRoot(document.getElementById('root')).render(React.createElement(Home));`,
      resolveDir: repo,
    },
    bundle: true,
    format: 'esm',
    platform: 'browser',
    target: 'es2022',
    write: false,
    metafile: true,
    nodePaths: [dep],
    alias: { '@': join(repo, 'src') },
    jsx: 'automatic',
    define: { 'process.env.NODE_ENV': '"development"' },
    plugins: [
      {
        name: 'client',
        setup(api) {
          if (capture) {
            api.onResolve({ filter: /^probe:packet$/ }, () => ({
              path: resolve('tools/three/packet.js'),
            }));
            api.onResolve({ filter: /^probe:renderer$/ }, () => ({ path: three }));
            api.onResolve({ filter: /^\.\/three\.core\.js$/ }, () => ({
              path: join(sdk, 'three.core.js'),
            }));
          }
          api.onResolve({ filter: /^three$/ }, () => ({ path: three }));
          api.onResolve({ filter: /^(next\/dynamic|upstream-page)$/ }, ({ path }) => ({
            path,
            namespace: 'test',
          }));
          api.onLoad({ filter: /.*/, namespace: 'test' }, ({ path }) => ({
            contents:
              path === 'upstream-page'
                ? entry
                : `import React from 'react';
          export default function dynamic(load, { loading: Loading }) {
            const Component=React.lazy(load);
            return props=>React.createElement(React.Suspense,{fallback:React.createElement(Loading)},React.createElement(Component,props))
          }`,
            loader: 'tsx',
            resolveDir: repo,
          }));
        },
      },
    ],
  });
  const files = new Map([
    [
      '/',
      [
        'text/html',
        '<!doctype html><meta charset=utf-8><meta name=viewport content="width=device-width,initial-scale=1"><style>#root{height:100%;width:100%}' +
          css +
          '</style><div id=root></div><script type=module src="/main.js"></script>',
      ],
    ],
    ['/main.js', ['text/javascript', Buffer.from(built.outputFiles[0].contents)]],
  ]);
  if (mode === 'tide')
    files.set('/backend_bg.wasm', [
      'application/wasm',
      await readFile(join(sdk, 'backend_bg.wasm')),
    ]);
  return {
    files,
    sources:
      Object.keys(built.metafile.inputs).filter((k) =>
        resolve(k).startsWith(join(repo, 'src') + '/'),
      ).length + 1,
  };
}
const browser = await launch();
try {
  for (const mode of selected.length ? selected : ['three', 'tide']) {
    const { files, sources } = await client(mode);
    const page = await browser.newPage({
      viewport: { width: 960, height: 600 },
      serviceWorkers: 'block',
    });
    const errors = [],
      warnings = [];
    const result = {
      mode,
      rev,
      sources,
      entryHash: hash(entry),
      browser: browser.version(),
      errors,
      warnings,
    };
    page.on('pageerror', (e) => {
      errors.push(e.message.slice(0, 320));
      console.error(e.stack?.slice(0, 700));
    });
    page.on('console', (m) => {
      if (['warning', 'error'].includes(m.type()) && warnings.length < 6)
        warnings.push(m.text().slice(0, 160));
    });
    await page.route('**/*', (route) => {
      const url = new URL(route.request().url());
      if (url.origin !== origin || !files.has(url.pathname)) {
        if (url.origin === origin && url.pathname === '/api/run/start')
          result.offlineRunToken = true;
        else (result.blocked ??= []).push(url.pathname);
        return route.abort();
      }
      const [contentType, body] = files.get(url.pathname);
      return route.fulfill({ contentType, body });
    });
    try {
      await page.goto(origin, { waitUntil: 'domcontentloaded', timeout: 60000 });
      await page.waitForFunction(() => window.__vbRenderer?.renderer.info.render.frame >= 3, null, {
        timeout: 60000,
      });
      await page.screenshot({ path: join(output, mode + '-start.png') });
      const state = () =>
        page.evaluate(() => {
          const engine = window.__vbEngine,
            r = window.__vbRenderer.renderer;
          return {
            timer: engine.timer.state,
            speed: engine.vehicle.state.speedMs,
            position: { ...engine.vehicle.state.pos },
            revision: window.__vbThree.REVISION,
            frame: r.info.render.frame,
            canvas: [r.domElement.width, r.domElement.height],
            backend: r.info.tide?.adapter ?? (r.isWebGLRenderer ? 'WebGL' : null),
            info: r.info.tide,
          };
        });
      result.before = await state();
      assert.ok(result.before.canvas.every((x) => x > 0));
      if (mode === 'tide' && process.env.TIDE_CAPTURE === '1') {
        const pending = page.waitForEvent('download', { timeout: 60000 });
        result.packetBytes = await page.evaluate(() => {
          const blob = window.__makePacket(
            window.__vbScene,
            window.__vbCamera,
            window.__vbRenderer.renderer,
          );
          const link = document.createElement('a');
          link.href = URL.createObjectURL(blob);
          link.download = 'view.tide';
          link.click();
          return blob.size;
        });
        await (await pending).saveAs(join(output, 'view.tide'));
      }
      await page.keyboard.down('ArrowUp');
      await page.waitForFunction(() => window.__vbEngine.vehicle.state.speedMs > 3, null, {
        timeout: 30000,
      });
      result.intervals = await page.evaluate(
        () =>
          new Promise((resolve) => {
            const r = window.__vbRenderer.renderer,
              intervals = [];
            let prev = 0;
            const render = r.render;
            r.render = function (...args) {
              const n = r.info.render.frame;
              const result = render.apply(r, args);
              if (r.info.render.frame > n) {
                const now = performance.now();
                if (prev) intervals.push(now - prev);
                prev = now;
                if (intervals.length === 60) {
                  r.render = render;
                  resolve(intervals);
                }
              }
              return result;
            };
            setTimeout(() => resolve(intervals), 20000);
          }),
      );
      result.after = await state();
      await page.keyboard.up('ArrowUp');
      await page.screenshot({ path: join(output, mode + '-driving.png') });
      result.hz = (1000 * result.intervals.length) / result.intervals.reduce((a, b) => a + b, 0);
      assert.equal(result.after.timer, 'running');
      assert.ok(result.after.canvas.every((x) => x > 0));
      assert.notDeepEqual(result.after.position, result.before.position);
      assert.ok(result.after.speed > result.before.speed);
      assert.equal(result.intervals.length, 60);
      assert.equal(errors.length, 0);
      if (mode === 'tide') assert.equal(result.after.backend, 'WebGPU');
      await page.keyboard.press('r');
      await page.waitForFunction(() => window.__vbEngine.timer.state === 'ready');
      result.reset = await state();
      assert.equal(result.reset.speed, 0);
      result.passed = true;
    } catch (e) {
      result.passed = false;
      result.reason = String(e);
      process.exitCode = 1;
    } finally {
      await page.close();
      verify();
      result.unchanged = true;
      await writeFile(join(output, mode + '.json'), JSON.stringify(result, null, 2));
      console.log(JSON.stringify({ ...result, intervals: result.intervals?.length }));
    }
  }
} finally {
  await browser.close();
}
