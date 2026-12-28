// Local launch and acceptance for trusted, pinned checkouts. No upstream edits.
// The two hosts use exactly the same game script. Web keeps its own DOM.
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { createServer } from 'node:http';
import { readFile, writeFile, mkdir, mkdtemp, readdir } from 'node:fs/promises';
import { realpathSync, existsSync } from 'node:fs';
import { resolve, join, relative } from 'node:path';
import { pathToFileURL } from 'node:url';
import assert from 'node:assert/strict';
import { bundleGame } from '../native/game-bundle.mjs';
import { desktopBin } from './hill-play.mjs';
import { launch } from '../../compare/browser.mjs';
import { png } from '../../compare/frame-metrics.mjs';

const here = import.meta.dirname;
const requireNative = createRequire(new URL('../native/package.json', import.meta.url));
const config = {
  city: {
    name: '求是之城',
    rev: '4e04504aff259f905a7be6004753080e827ae1d7',
    root: 'game',
    hook: 'installCity',
    audio: './client/sound',
  },
  ox: {
    name: 'OX Alpha',
    rev: '20e5ca2299e95b0a99a01241e7b14db5e5786836',
    root: '.',
    hook: 'installOx',
    audio: './core/audio',
  },
};

export async function pack(name, repo, dir, verify = false) {
  repo = realpathSync(repo);
  const profile = config[name];
  const git = (...args) => execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8' });
  const check = () => {
    assert.equal(git('rev-parse', 'HEAD').trim(), profile.rev, 'Expected pinned local revision');
    assert.equal(git('status', '--porcelain'), '', 'Use a clean, trusted checkout');
  };
  check();
  assert(relative(repo, dir).startsWith('../'), 'Keep bundles outside upstream');
  const app = resolve(repo, profile.root),
    main = join(app, 'src/main.ts');
  const index = git('show', 'HEAD:' + relative(repo, join(app, 'index.html')))
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '')
    .replace(/<link\b[^>]*\brel="stylesheet"[^>]*>/gi, '');
  const adapter = join(here, name + '-live.js');
  const search = name === 'city' ? '?inspect' : '';
  const fonts = [];
  if (name === 'city') {
    const dir = join(app, 'src/fonts');
    for (const file of (await readdir(dir)).sort()) {
      if (!/\.(ttf|woff2)$/.test(file)) continue;
      let data = await readFile(join(dir, file));
      if (file.endsWith('.woff2')) data = await requireNative('wawoff2').decompress(data);
      fonts.push([file.split('.')[0], Buffer.from(data).toString('base64')]);
    }
  }
  const setup =
    `
    import {installDocument} from '../native/document.js';
    const root=globalThis;
    root.__tideHost.game=true;
    root.__tideHost.captureEscape=true;
    if(root.__tideHost.native){
      const fonts=` +
    JSON.stringify(fonts) +
    `.map(([family,bytes])=>[family,__native.unpack(bytes)]);
      installDocument(` +
    JSON.stringify(index) +
    `,fonts,` +
    JSON.stringify(search) +
    `,true);
    }
    ` +
    (verify ? "import {installCapture} from './play-capture.js'; installCapture();" : '');
  const before = ['play:host', 'play:adapter'];
  let replaced = 0;
  const plugin = {
    name: 'trusted-app',
    setup(api) {
      Object.assign(api.initialOptions, {
        outfile: join(dir, 'app.js'),
        define: { 'import.meta.env.DEV': 'true' },
        banner: { js: '/* tide3d:large-scene */' },
      });
      Object.assign(api.initialOptions.loader, {
        '.ttf': 'dataurl',
        '.woff2': 'dataurl',
        '.webp': 'dataurl',
      });
      api.onResolve({ filter: /play:(host|adapter)$/ }, ({ path }) => ({
        path: path.slice(path.lastIndexOf('/') + 1),
        namespace: 'play',
      }));
      api.onLoad({ filter: /.*/, namespace: 'play' }, ({ path }) => ({
        resolveDir: here,
        contents:
          path === 'play:host'
            ? setup
            : 'import {' +
              profile.hook +
              '} from "./' +
              name +
              '-live.js";' +
              profile.hook +
              '();' +
              (verify
                ? 'import {installTest} from "./' + name + '-live-test.js";installTest();'
                : ''),
      }));
      api.onResolve({ filter: /\/(sound|audio)$/ }, (a) => {
        if (a.importer === main && a.path === profile.audio) {
          replaced++;
          return { path: adapter };
        }
      });
      api.onResolve({ filter: /\?raw$/ }, (a) => ({
        path: a.path.endsWith('three/LICENSE?raw')
          ? resolve('tools/campus/node_modules/three/LICENSE')
          : resolve(a.resolveDir, a.path.slice(0, -4)),
        namespace: 'text',
      }));
      api.onLoad({ filter: /.*/, namespace: 'text' }, async ({ path }) => ({
        loader: 'text',
        contents: await readFile(path),
      }));
      api.onResolve({ filter: /\.(mp3|ogg|aac|wav|m4a|flac)$/i }, () => ({
        path: 'disabled',
        namespace: 'no-audio',
      }));
      api.onLoad({ filter: /.*/, namespace: 'no-audio' }, () => ({
        contents: 'export default "data:,"',
      }));
      api.onResolve({ filter: /\.webp$/i }, (a) => {
        if (a.kind === 'url-token') return;
        const path = resolve(a.resolveDir, a.path);
        assert(!relative(app, path).startsWith('..'));
        return { path, namespace: 'image' };
      });
      api.onLoad({ filter: /.*/, namespace: 'image' }, async ({ path }) => {
        const key = JSON.stringify(relative(app, path)),
          bytes = JSON.stringify((await readFile(path)).toString('base64'));
        return {
          contents:
            'const data=' +
            bytes +
            ',key=' +
            key +
            '; const native=globalThis.__tideHost.native; if(native)(globalThis.__tideAssets??={})[key]=__native.unpack(data);export default native?key:"data:image/webp;base64,"+data;',
        };
      });
    },
  };
  const { bundle, license, buildId, css } = await bundleGame(main, { before, plugins: [plugin] });
  assert.equal(replaced, 1, 'Review upstream audio boundary');
  check();
  const meta = {
    name,
    revision: profile.rev,
    buildId,
    verify,
    sourceEdits: 0,
    audio: 'Tide3D effects',
  };
  await writeFile(join(dir, name + '.js'), bundle, { mode: 0o600 });
  await writeFile(join(dir, 'build.json'), JSON.stringify(meta, null, 2));
  await writeFile(join(dir, 'THREE-LICENSE.txt'), license);
  console.log('Built', name, buildId);
  const page = index
    .replace(
      '</head>',
      '<link rel="stylesheet" href="/app.css"><link rel="icon" href="data:,"></head>',
    )
    .replace('</body>', '<script type="module" src="/boot.js"></script></body>');
  return { meta, search, page, bundle, css: css ?? (await readFile(join(here, 'ox-shell.css'))) };
}

export async function serve(app, port = 0) {
  const sdk = resolve('target/tide3d-three');
  if (!existsSync(join(sdk, 'backend_bg.wasm')))
    execFileSync(process.execPath, ['tools/three/build.mjs'], { stdio: 'inherit' });
  const boot = `
    import init, {connect,Simulation} from './backend.js';
    try{
      if(!navigator.gpu)throw Error('WebGPU unavailable on this browser');
      await init();
      globalThis.__tideHost={init(){},connect,createSimulation:()=>new Simulation()};
      try {globalThis.__tideStorage=localStorage;}catch{}
      await import('./app.js');
    }catch(error){
      const msg=document.createElement('pre');
      msg.style.cssText='display:block!important;position:fixed;inset:0;color:white;background:#171b22;padding:32px;z-index:9999;white-space:pre-wrap';
      msg.textContent=String(error); document.body.append(msg); throw error;
    }`;
  const routes = new Map([
    ['/', ['text/html; charset=utf-8', app.page]],
    ['/app.js', ['text/javascript', app.bundle]],
    ['/app.css', ['text/css; charset=utf-8', app.css]],
    ['/boot.js', ['text/javascript', boot]],
    ['/backend.js', ['text/javascript', await readFile(join(sdk, 'backend.js'))]],
    ['/backend_bg.wasm', ['application/wasm', await readFile(join(sdk, 'backend_bg.wasm'))]],
  ]);
  const server = createServer((req, res) => {
    const path = req.url.split('?')[0];
    if (req.method !== 'GET' || !routes.has(path)) return res.writeHead(404).end();
    if (path === '/' && app.search && !req.url.includes(app.search))
      return res.writeHead(302, { Location: '/' + app.search }).end();
    const [type, body] = routes.get(path);
    res
      .writeHead(200, {
        'Content-Type': type,
        'Cache-Control': 'no-store',
        'Content-Security-Policy':
          "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; connect-src 'self' data: blob:; base-uri 'none'; object-src 'none'; frame-ancestors 'none'",
      })
      .end(body);
  });
  await new Promise((ok, fail) => server.once('error', fail).listen(port, '127.0.0.1', ok));
  return { server, url: 'http://127.0.0.1:' + server.address().port + '/' + app.search };
}

async function web(app, frames) {
  const { url, server } = await serve(app);
  let browser, page;
  try {
    browser = await launch();
    page = await browser.newPage({
      viewport: { width: 1152, height: 720 },
      serviceWorkers: 'block',
    });
    const errors = [];
    page.on('pageerror', (e) => {
      errors.push(e);
      console.error(String(e.stack || e).slice(0, 800));
    });
    page.on('console', (m) => {
      if (['error', 'warning'].includes(m.type())) console.log(m.text().slice(0, 300));
    });
    await page.goto(url, { timeout: 120000, waitUntil: 'domcontentloaded' });
    await page.keyboard.press('F9');
    const records = {};
    let last = Date.now(),
      unlocked = false;
    while (Date.now() - last < 180000) {
      if (errors.length) throw errors[0];
      const { state, ready, size } = await page.evaluate(() => {
        const canvas = document.getElementById('game');
        return {
          state: globalThis.__tideReplayProbe,
          ready: !!(globalThis.client || globalThis.__game),
          size: [canvas?.width, canvas?.height],
        };
      });
      if (ready && !unlocked) {
        await page.keyboard.press('F9');
        unlocked = true;
      }
      if (!state) {
        await page.waitForTimeout(55);
        continue;
      }
      const key = state.capture;
      assert.match(key, /^[A-Za-z0-9-]{1,64}$/);
      const record = { state, size, backend: 'WebGPU', viewport: [1152, 720] };
      const file = join(frames, key);
      await writeFile(file + '.json', JSON.stringify(record, null, 2));
      // A paused JS frame does not stop a CSS menu transition. Capture the
      // settled panel so labels and result text are legible in the report.
      await page.screenshot({
        path: file + '.png',
        animations: state.panel || state.mode === 'title' ? 'disabled' : 'allow',
      });
      records[key] = record;
      console.log('Captured', key);
      if (state.done) return { records, browser: browser.version() };
      await page.evaluate(() => globalThis.__captureAck());
      last = Date.now();
    }
    throw Error('Timed out waiting for next stage');
  } catch (e) {
    if (page)
      await page.screenshot({ path: join(frames, 'error.png'), timeout: 6000 }).catch(() => {});
    throw e;
  } finally {
    await browser?.close();
    server.close();
  }
}

async function desktop(script, frames, saves) {
  const env = { ...process.env, TIDE_SAVE_DIR: saves };
  delete env.TIDE_VIEW_RECORD;
  if (frames) {
    env.TIDE_VIEW_RECORD = frames;
    delete env.TIDE_FRAME_LIMIT;
  }
  execFileSync(desktopBin(), [script], {
    env,
    stdio: 'inherit',
    ...(frames ? { timeout: 900000 } : {}),
  });
  if (!frames) return;
  const records = {};
  for (const f of await readdir(frames)) {
    if (!f.endsWith('.json')) continue;
    const key = f.slice(0, -5),
      file = join(frames, key);
    const rec = JSON.parse(await readFile(file + '.json', 'utf8'));
    assert.equal(rec.state.capture, key);
    records[key] = rec;
    await writeFile(file + '.png', png(await readFile(file + '.rgba'), ...rec.size));
  }
  return { records };
}
export async function run([name, platform, folder, task]) {
  if (
    !Object.hasOwn(config, name) ||
    !['web', 'macos'].includes(platform) ||
    (task && task !== 'verify')
  )
    throw Error('Usage: node tools/three/reference/play.mjs city|ox web|macos [checkout] [verify]');
  let repo = resolve(
    folder ||
      (name === 'city'
        ? process.env.TIDE_CITY_DIR || '../qiushi-city'
        : process.env.TIDE_OX_DIR || '../ox-alpha-3d-game'),
  );
  if (name === 'city' && existsSync(join(repo, '../.git')) && existsSync(join(repo, 'src/main.ts')))
    repo = resolve(repo, '..');
  repo = realpathSync(repo);
  const root = resolve(process.env.TIDE_PLAY_OUT || 'target/reference/play');
  assert(relative(repo, root).startsWith('../'), 'Use output outside game checkout');
  await mkdir(root, { recursive: true });
  const dir = await mkdtemp(join(root, name + '-' + platform + '-'));
  console.log('Local files:', dir);
  const app = await pack(name, repo, dir, !!task);
  const script = join(dir, name + '.js');
  if (!task) {
    if (platform === 'macos')
      return desktop(script, null, process.env.TIDE_SAVE_DIR || join(root, 'saves', name));
    const { url } = await serve(app, Number(process.env.PORT ?? (name === 'city' ? 47836 : 47837)));
    console.log(config[name].name, '· Tide3D ·', url);
    return;
  }
  const frames = join(dir, 'frames');
  await mkdir(frames);
  const report =
    platform === 'macos'
      ? await desktop(script, frames, join(dir, 'saves'))
      : await web(app, frames);
  const events = Object.values(report.records)
    .map((r) => r.state)
    .sort((a, b) => a.sequence - b.sequence);
  assert.ok(events.length >= 3 && events.at(-1).done === true, 'Missing final gameplay checkpoint');
  for (const [i, state] of events.entries()) assert.equal(state.sequence, i + 1);
  const result = {
    meta: { ...app.meta, platform },
    order: events.map((r) => r.capture),
    ...report,
  };
  await writeFile(join(dir, 'verified.json'), JSON.stringify(result, null, 2));
  console.log('Passed', name, platform, result.order.join(' → '));
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  await run(process.argv.slice(2));
