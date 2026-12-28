// Launch only from a trusted local checkout. Never edit or fetch upstream.
import { execFileSync } from 'node:child_process';
import { createServer } from 'node:http';
import { existsSync } from 'node:fs';
import { readFile, writeFile, copyFile, mkdir, mkdtemp } from 'node:fs/promises';
import { join, resolve, relative } from 'node:path';
import { pathToFileURL } from 'node:url';
import assert from 'node:assert/strict';
import { bundleGame } from '../native/game-bundle.mjs';

const revision = 'd96aff341aef9ce7e31f3fe7f741f42d114af35a';
const here = import.meta.dirname;
export async function buildHill(repo, dir, test = false) {
  repo = resolve(repo);
  const git = (...args) => execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8' }).trim();
  const check = () => {
    assert.equal(git('rev-parse', 'HEAD'), revision, 'Select the pinned local Hillclimb checkout');
    assert.equal(git('status', '--porcelain'), '', 'Use a clean game checkout');
  };
  check();
  assert(relative(repo, dir).startsWith('../'), 'Write bundles outside upstream');
  const src = join(repo, 'src');
  let hooks = 0;
  const plugin = {
    name: 'hillclimb-local',
    setup(api) {
      if (test === 'fast') api.initialOptions.banner = { js: 'globalThis.__fastTour=true;' };
      api.initialOptions.define = { 'process.env.NODE_ENV': '"production"' };
      api.onResolve({ filter: /^@\/game\// }, ({ path }) =>
        api.resolve(join(src, path.slice(2)), { kind: 'import-statement', resolveDir: src }),
      );
      api.onLoad({ filter: /\/terrain\/heightField\.ts$/ }, async ({ path }) => {
        const code = await readFile(path, 'utf8');
        const target = 'const index = buildRoadIndex(spline, 1);';
        assert.equal(code.split(target).length, 2, 'Review the upstream terrain adapter');
        hooks++;
        return {
          loader: 'ts',
          contents: code.replace(
            target,
            'const tideBaseIndex = buildRoadIndex(spline, 1); const index = globalThis.__hillIndex?.(tideBaseIndex, spline.getAllSamples(), hit) ?? tideBaseIndex;',
          ),
        };
      });
    },
  };
  const { bundle, buildId, license } = await bundleGame(join(here, 'hill-game.ts'), {
    before: test ? [join(here, 'race-tour.js')] : [],
    plugins: [plugin],
  });
  check();
  assert.equal(hooks, 1);
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, 'hill.js'), bundle, { mode: 0o600 });
  await writeFile(join(dir, 'THREE-LICENSE.txt'), license);
  const meta = { revision, buildId, test, hooks };
  await writeFile(join(dir, 'build.json'), JSON.stringify(meta, null, 2));
  console.log('Hillclimb · ' + (test ? 'verification' : 'interactive') + ' · ' + buildId);
  return meta;
}
export function desktopBin() {
  if (process.env.TIDE_VIEW_BIN) return resolve(process.env.TIDE_VIEW_BIN);
  execFileSync(
    'cargo',
    ['build', '--locked', '--release', '-p', 'tide3d-js', '--bin', 'tide-view'],
    { stdio: 'inherit' },
  );
  return resolve('target/release/tide-view');
}
export async function serveHill(dir, port = 0) {
  const sdk = resolve('target/tide3d-three');
  if (!existsSync(join(sdk, 'backend_bg.wasm')))
    execFileSync(process.execPath, ['tools/three/build.mjs'], { stdio: 'inherit' });
  await copyFile(join(here, 'hill-play.html'), join(dir, 'index.html'));
  for (const f of ['backend.js', 'backend_bg.wasm']) await copyFile(join(sdk, f), join(dir, f));
  const allowed = new Map([
    ['/', 'text/html; charset=utf-8'],
    ['/hill.js', 'text/javascript'],
    ['/backend.js', 'text/javascript'],
    ['/backend_bg.wasm', 'application/wasm'],
    ['/THREE-LICENSE.txt', 'text/plain'],
  ]);
  const server = createServer(async (req, res) => {
    const type = allowed.get(req.url);
    if (!type || req.method !== 'GET') return res.writeHead(404).end();
    try {
      const bytes = await readFile(join(dir, req.url === '/' ? 'index.html' : req.url.slice(1)));
      res.writeHead(200, { 'Content-Type': type, 'Cache-Control': 'no-store' }).end(bytes);
    } catch {
      res.writeHead(500).end();
    }
  });
  await new Promise((ok, fail) => server.once('error', fail).listen(port, '127.0.0.1', ok));
  const url = 'http://127.0.0.1:' + server.address().port;
  return { url, server };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [mode, repo = process.env.TIDE_HILL_DIR || '../hillclimb'] = process.argv.slice(2);
  if (!['web', 'macos'].includes(mode))
    throw Error('Usage: node tools/three/reference/hill-play.mjs web|macos [local-checkout]');
  const root = resolve('target/reference/hill/play');
  await mkdir(root, { recursive: true });
  const dir = await mkdtemp(join(root, mode + '-'));
  await buildHill(repo, dir);
  if (mode === 'web') {
    const { url } = await serveHill(dir, Number(process.env.PORT ?? 0));
    console.log('Hillclimb · ' + url);
  } else {
    execFileSync(desktopBin(), [join(dir, 'hill.js')], {
      stdio: 'inherit',
      env: { ...process.env, TIDE_SAVE_DIR: process.env.TIDE_SAVE_DIR || join(root, 'saves') },
    });
  }
}
