// Read the pinned upstream entry in memory. The test host supplies a silent
// AudioEngine boundary. The optional native mode produces a private local QA bundle.
import { nativeGeometryCore } from '../native/geometry-core.mjs';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { join, resolve, relative } from 'node:path';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { launch } from '../../compare/browser.mjs';
const { build } = createRequire(new URL('../../campus/package.json', import.meta.url))('esbuild');
const rev = '20e5ca2299e95b0a99a01241e7b14db5e5786836';
const [folder, ...modes] = process.argv.slice(2);
const repo = resolve(folder || '../ox-alpha-3d-game');
const out = resolve(process.env.TIDE_JS_OUT || 'target/reference/ox');
const sdk = resolve(process.env.TIDE_SDK || 'target/tide3d-three');
assert(relative(repo, out).startsWith('..'), 'Keep generated files outside the game');
const git = (...args) => execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8' });
const check = () => {
  assert.equal(git('rev-parse', 'HEAD').trim(), rev);
  assert.equal(git('status', '--porcelain'), '');
};
check();
await mkdir(out, { recursive: true });
const base = 'http://127.0.0.1:8049';
const index = git('show', 'HEAD:index.html'),
  css = git('show', 'HEAD:src/style.css');
const native = modes.length === 1 && modes[0] === 'native';
const host = resolve('tools/three/native');
const browser = native ? null : await launch();
async function probe(mode) {
  assert.ok(native || ['tide', 'three'].includes(mode));
  const tide = native || mode === 'tide';
  const capture = !native && tide && process.env.TIDE_CAPTURE === '1';
  const fixed = process.env.TIDE_FIXED !== '0';
  const { installCapture, saveCapture } = capture ? await import('./pass-capture.mjs') : {};
  const renderer = tide
    ? join(sdk, 'index.js')
    : resolve('tools/campus/node_modules/three/build/three.module.js');
  const module = await build({
    entryPoints: [join(repo, 'src/main.ts')],
    format: native ? 'iife' : 'esm',
    ...(native
      ? {
          banner: { js: '/* tide3d:large-scene */' },
          inject: [
            resolve('tools/three/text-decoder.js'),
            resolve('tools/three/reference/ox-drive.js'),
          ],
        }
      : {}),
    bundle: true,
    write: false,
    metafile: true,
    target: 'es2022',
    plugins: [
      {
        name: 'local-only',
        setup(api) {
          if (native) {
            api.onLoad({ filter: /\/three\.core\.js$/, namespace: 'file' }, async ({ path }) => ({
              contents: nativeGeometryCore(await readFile(path)),
              loader: 'js',
            }));
            api.onResolve({ filter: /^\.\/backend\.js$/ }, ({ resolveDir }) =>
              resolveDir === sdk ? { path: join(host, 'binding.js') } : null,
            );
            api.onResolve({ filter: /^qa:markup$/ }, () => ({
              path: 'index',
              namespace: 'markup',
            }));
            api.onLoad({ filter: /.*/, namespace: 'markup' }, () => ({
              contents: index,
              loader: 'text',
            }));
          }
          if (capture)
            api.onLoad({ filter: /backend\.js$/ }, async ({ path }) => ({
              contents:
                (await readFile(path, 'utf8')) + '\nglobalThis.__recordPass(Backend.prototype);',
              loader: 'js',
            }));
          api.onResolve({ filter: /^three$/ }, () => ({ path: renderer }));
          api.onResolve({ filter: /^\.\/core\/audio$/ }, () => ({
            path: 'audio',
            namespace: 'silent',
          }));
          api.onLoad({ filter: /.*/, namespace: 'silent' }, () => ({
            contents:
              'export class AudioEngine{init(){} update(){} beep(){} horn(){} crash(){} trickArp(){} ding(){} thump(){}}',
          }));
        },
      },
    ],
  });
  if (native) {
    const code = module.outputFiles[0].contents;
    const sha256 = createHash('sha256').update(code).digest('hex');
    check();
    const manifest = {
      rev,
      width: 640,
      height: 400,
      frames: 36,
      warmup: 6,
      excluded: ['src/core/audio.ts'],
      cases: [{ name: 'entry', sha256 }],
    };
    await writeFile(join(out, 'manifest.json'), JSON.stringify(manifest, null, 2));
    await writeFile(join(out, 'entry.js'), code);
    await writeFile(join(out, 'THREE-LICENSE.txt'), await readFile(join(sdk, 'THREE-LICENSE.txt')));
    console.log(manifest);
    return;
  }
  const files = new Map([
    ['/', ['text/html', index]],
    ['/src/style.css', ['text/css', css]],
    ['/src/main.ts', ['text/javascript', Buffer.from(module.outputFiles[0].contents)]],
  ]);
  if (tide)
    files.set('/src/backend_bg.wasm', [
      'application/wasm',
      await readFile(join(sdk, 'backend_bg.wasm')),
    ]);
  const page = await browser.newPage({
    viewport: { width: 800, height: 500 },
    serviceWorkers: 'block',
  });
  const errors = [];
  const onError = (e) => {
    if (errors.length < 5) {
      errors.push(e);
      console.error(e.slice(0, 1100));
    }
  };
  page.on('pageerror', (e) => onError(e.stack ?? e.message));
  page.on('console', (m) => {
    if (m.type() === 'error') onError(m.text());
  });
  await page.route('**/*', (r) => {
    const u = new URL(r.request().url()),
      item = files.get(u.pathname);
    if (u.origin !== base || !item) return r.abort();
    return r.fulfill({ body: item[1], contentType: item[0] });
  });
  if (capture) await installCapture(page);
  if (fixed)
    await page.addInitScript(() => {
      // The app's documented recording hook advances one simulation tick
      // per step, and suppresses dynamic pixel-ratio changes.
      window.__DEMO_FIXED_STEP = true;
      let state = 42;
      Math.random = () => (state = (Math.imul(1664525, state) + 1013904223) >>> 0) / 4294967296;
    });
  await page.goto(base, { waitUntil: 'commit', timeout: 90000 });
  try {
    await page.waitForFunction(() => window.__game?.state === 'menu', {}, { timeout: 60000 });
    await page.evaluate(async () => {
      const game = window.__game;
      await game.renderer.ready;
      const renderer = game.renderer,
        render = renderer.render;
      window.__samples = [];
      renderer.render = function (...args) {
        const start = performance.now();
        const result = render.apply(this, args);
        if (!this.getRenderTarget())
          window.__samples.push({
            now: performance.now(),
            size: [this.domElement.width, this.domElement.height],
            state: game.state,
            x: game.playerBike.pos.x,
            z: game.playerBike.pos.z,
            passMs: performance.now() - start,
            frame: this.info.render.frame,
          });
        return result;
      };
      if (window.__DEMO_FIXED_STEP) {
        let racing = 0;
        function next() {
          game.stepDemoFrame();
          if (game.state === 'racing' && ++racing === 96) return;
          requestAnimationFrame(next);
        }
        requestAnimationFrame(next);
      }
    });
    await page.waitForFunction(() => window.__samples.length >= 3);
    await page.screenshot({ path: join(out, mode + '-menu.png') });
    await page.locator('#btn-start').click();
    await page.keyboard.down('w');
    await page.waitForFunction(
      () => window.__samples.some((s) => s.state === 'racing'),
      {},
      { timeout: 90000 },
    );
    await page.waitForFunction(
      () => window.__samples.filter((s) => s.state === 'racing').length >= 96,
      {},
      { timeout: 90000 },
    );
    await page.screenshot({ path: join(out, mode + '-racing.png') });
    if (capture) await saveCapture(page, join(out, 'view.tide'));
    await page.keyboard.up('w');
    const result = await page.evaluate(() => {
      const list = window.__samples.filter((s) => s.state === 'racing');
      const rows = list.slice(35, 96);
      const a = list[0],
        b = rows.at(-1);
      const intervals = rows.slice(1).map((r, i) => r.now - rows[i].now);
      return {
        state: window.__game.state,
        displacement: Math.hypot(b.x - a.x, b.z - a.z),
        sizes: [...new Set(rows.map((r) => r.size.join('x')))],
        submittedHz: (1000 * intervals.length) / (b.now - rows[0].now),
        intervals,
        backend: window.__game.renderer.info.tide?.adapter,
        passesPerFrame: (b.frame - rows[0].frame) / intervals.length,
      };
    });
    check();
    const report = {
      mode,
      rev,
      capture,
      fixed,
      unchanged: true,
      excluded: ['src/core/audio.ts'],
      browser: browser.version(),
      modules: Object.keys(module.metafile.inputs).filter((s) => s.endsWith('.ts')).length,
      ...result,
      errors,
    };
    await writeFile(join(out, mode + '.json'), JSON.stringify(report, null, 2) + '\n');
    console.log(JSON.stringify(report));
    assert.ok(result.displacement > 0.1 && result.passesPerFrame === 8 && errors.length === 0);
    if (fixed) assert.deepEqual(result.sizes, ['800x500']);
  } finally {
    await page.close();
  }
}
try {
  for (const mode of modes.length ? modes : ['three', 'tide']) await probe(mode);
} finally {
  await browser?.close();
}
