// Use a single JavaScript or TypeScript entry without platform-specific edits.
import { execFileSync } from 'node:child_process';
import { copyFile } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { serve } from '../serve.mjs';

const [host, ...entries] = process.argv.slice(2);
if (!['web', 'macos', 'ios', 'android'].includes(host))
  throw Error(
    'Usage: node tools/three/native/run.mjs web|macos|ios|android [scene.js | scene.ts ...]',
  );
const root = resolve(
  process.env.TIDE_JS_OUT || (entries.length ? 'target/three-app' : 'target/three-native'),
);
const env = { ...process.env, TIDE_JS_OUT: root, TIDE_SCENE: 'js' };
const run = (tool, ...args) => execFileSync(tool, args, { stdio: 'inherit', env });
const node = (...args) => run(process.execPath, ...args);
node('tools/three/native/bundle.mjs', ...entries);
if (host === 'macos') {
  run(
    env.CARGO || 'cargo',
    'run',
    '--locked',
    '--release',
    '-p',
    'tide3d-js',
    '--bin',
    'tide-view',
    '--',
    root,
  );
} else if (host === 'web') {
  node('tools/three/build.mjs');
  for (const f of ['backend.js', 'backend_bg.wasm'])
    await copyFile('target/tide3d-three/' + f, join(root, f));
  await copyFile('tools/three/native/index.html', join(root, 'index.html'));
  const server = await serve(root, Number(env.PORT || 8050));
  console.log(server.url);
} else {
  const device = host === 'ios' ? env.SIM : env.ANDROID_SERIAL;
  if (host === 'android' && device?.startsWith('emulator-')) env.TIDE_ANDROID_EMULATOR = '1';
  run('sh', 'examples/mobile/build-' + host + '.sh');
  if (device && (host === 'ios' || device.startsWith('emulator-'))) {
    env.TIDE_JS_LIVE = '1';
    node('examples/mobile/js.mjs', host, device);
  } else
    console.log(
      'Built in target/mobile. To run locally select a booted simulator or emulator via ' +
        (host === 'ios' ? 'SIM' : 'ANDROID_SERIAL') +
        '.',
    );
}
