// One entry, one bundle. The platform only chooses a host.
import { parseArgs } from 'node:util';
import { basename, dirname, extname, join, resolve, relative } from 'node:path';
import { execFileSync } from 'node:child_process';
import { mkdir, writeFile, copyFile, readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { createHash } from 'node:crypto';
import { bundleGame } from './game-bundle.mjs';
import { stageAssetPack } from './asset-pack.mjs';

const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: {
    device: { type: 'boolean' },
    platform: { type: 'string', default: 'web' },
    help: { type: 'boolean' },
  },
});
const [command, source = 'examples/alpha-1/main.ts'] = positionals;
const platform = values.platform;
const help =
  'cargo tide play [ENTRY.js|ENTRY.ts] [--platform web|desktop|macos|ios|android]\ncargo tide build --platform web|desktop|macos|ios|android [ENTRY.js|ENTRY.ts] [--device]\n--device builds a physical iOS or Android package without installing it.';
if (values.help) {
  console.log(help);
  process.exit(0);
}
if (
  !['play', 'build'].includes(command) ||
  positionals.length > 2 ||
  (values.device && (command !== 'build' || !['ios', 'android'].includes(platform))) ||
  !['desktop', 'macos', 'web', 'ios', 'android'].includes(platform) ||
  !/\.[cm]?[jt]s$/i.test(source)
)
  throw Error(help);
if (platform === 'macos' && process.platform !== 'darwin')
  throw Error('The macos target requires macOS');
const launch = command === 'play';
const entry = resolve(source);
const stem = basename(entry, extname(entry));
const title = stem === 'main' ? basename(dirname(entry)) : stem;
const slug = title.replace(/[^a-z0-9_-]/gi, '_').slice(0, 60) || 'game';
const key = createHash('sha256').update(relative(process.cwd(), entry)).digest('hex').slice(0, 12);
// A Web build must never contain a native executable or desktop saves.
const project = resolve('target/games', slug + '-' + key);
const out = platform === 'web' ? join(project, 'web') : project;
const js = join(out, 'game.js');
const { bundle, buildId, license } = await bundleGame(entry);
await mkdir(out, { recursive: true });
await writeFile(js, bundle);
const assetPack = await stageAssetPack(entry, out);
// Keep author-supplied asset notices with the license on all four hosts.
const credits = await readFile(join(dirname(entry), 'CREDITS.md'), 'utf8').catch((error) => {
  if (error.code !== 'ENOENT') throw error;
  return '';
});
await writeFile(join(out, 'THREE-LICENSE.txt'), credits ? license + '\n\n' + credits : license);
console.log('Tide3D · ' + source + ' · ' + buildId);
console.log(js);
const exec = (bin, args, env = {}) =>
  execFileSync(bin, args, { stdio: 'inherit', env: { ...process.env, ...env } });
if (platform === 'ios' || platform === 'android') {
  exec(process.execPath, [
    'tools/three/native/mobile-game.mjs',
    platform,
    js,
    ...(launch ? [] : [values.device ? '--device-build' : '--build-only']),
  ]);
} else if (platform === 'web') {
  exec(process.execPath, ['tools/three/build.mjs']);
  for (const file of ['backend.js', 'backend_bg.wasm'])
    await copyFile(join('target/tide3d-three', file), join(out, file));
  await copyFile('tools/three/native/game.html', join(out, 'index.html'));
  if (launch) {
    // Serve an allowlist only. Refreshing rebuilds the authored JS/TS.
    const types = new Map([
      ['/', 'text/html'],
      ['/backend.js', 'text/javascript'],
      ['/backend_bg.wasm', 'application/wasm'],
      ['/game.js', 'text/javascript'],
      ['/THREE-LICENSE.txt', 'text/plain'],
    ]);
    if (assetPack) {
      types.set('/asset-manifest.json', 'application/json');
      for (const item of assetPack.manifest.entries) {
        const mime = item.path.endsWith('.png')
          ? 'image/png'
          : item.path.endsWith('.glb')
            ? 'model/gltf-binary'
            : item.path.endsWith('.json')
              ? 'application/json'
              : 'application/octet-stream';
        types.set('/' + item.path, mime);
      }
    }
    const server = createServer(async (req, res) => {
      res.setHeader('Cache-Control', 'no-store');
      const type = types.get(req.url);
      if (!type || !['GET', 'HEAD'].includes(req.method)) return res.writeHead(404).end();
      try {
        const data =
          req.url === '/game.js'
            ? (await bundleGame(entry)).bundle
            : await readFile(join(out, req.url === '/' ? 'index.html' : req.url.slice(1)));
        res.writeHead(200, { 'Content-Type': type }).end(data);
      } catch (e) {
        console.error(e);
        res.writeHead(500).end();
      }
    });
    server.listen(Number(process.env.PORT ?? 0), '127.0.0.1', () => {
      console.log('Tide3D · http://127.0.0.1:' + server.address().port);
    });
  } else console.log(join(out, 'index.html'));
} else {
  const bin = 'tide-view' + (process.platform === 'win32' ? '.exe' : '');
  exec(process.env.CARGO || 'cargo', [
    'build',
    '--locked',
    '--release',
    '--target-dir',
    'target',
    '-p',
    'tide3d-js',
    '--bin',
    'tide-view',
  ]);
  const viewer = join(out, bin);
  await copyFile(join('target/release', bin), viewer);
  if (launch)
    exec(viewer, [js], { TIDE_SAVE_DIR: process.env.TIDE_SAVE_DIR || join(out, 'saves') });
  else console.log(viewer + ' ' + js);
}
