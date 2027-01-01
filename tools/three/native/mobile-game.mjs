// Embed a single trusted application bundle, then start the real QuickJS event
// loop on a simulator. Keep the comparison viewer and its files separate.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { copyStagedAssetPack } from './asset-pack.mjs';

const [platform, entry, ...flags] = process.argv.slice(2);
if (
  !['ios', 'android'].includes(platform) ||
  !entry ||
  !entry.endsWith('.js') ||
  (flags.length && (flags.length !== 1 || !['--device-build', '--build-only'].includes(flags[0])))
)
  throw Error(
    'Usage: node tools/three/native/mobile-game.mjs ios|android <bundle.js> [--build-only|--device-build]',
  );

const ios = platform === 'ios';
const hardware = flags[0] === '--device-build';
const buildOnly = flags.length === 1;
const root = resolve(import.meta.dirname, '../../..');
const out = join(root, 'target/mobile');
// Opt-in long measurements get their own app and data container. A scripted
// restart must never overwrite the interactive game's checkpoint.
const timeline = process.env.TIDE_GAME_TIMELINE === '1';
const title = timeline ? 'TideSoak' : 'TideGame';
const iosPath = (hardware ? 'device/' : '') + title + '.app';
const apk = title + (hardware ? '-debug.apk' : '-emulator.apk');
const app = join(out, ios ? iosPath : apk);
const pkg = timeline ? 'dev.tide3d.soak' : 'dev.tide3d.game';
const bundle = await readFile(resolve(entry));
const license = await readFile(join(dirname(resolve(entry)), 'THREE-LICENSE.txt'));
assert(bundle.length, 'Expected a nonempty application bundle');
const sha256 = createHash('sha256').update(bundle).digest('hex');
const env = {
  ...process.env,
  TIDE_SCENE: 'game',
  ...(timeline && { TIDE_GAME_SAMPLE: '1' }),
  TIDE_IOS_DEVICE: ios && hardware ? '1' : '0',
  TIDE_ANDROID_EMULATOR: ios || hardware ? '0' : '1',
};
if (process.platform === 'darwin')
  env.DEVELOPER_DIR ||= '/Applications/Xcode.app/Contents/Developer';
const sdk = env.ANDROID_HOME || env.ANDROID_SDK_ROOT || join(homedir(), 'Library/Android/sdk');
const adb = join(sdk, 'platform-tools/adb');
const run = (command, ...args) =>
  execFileSync(command, args, {
    cwd: root,
    env,
    timeout: 90000,
    maxBuffer: Math.max(8 << 20, bundle.length + 1),
  });
const sim = (...args) =>
  run('xcrun', 'simctl', ...args)
    .toString()
    .trim();

function selectDevice() {
  let ids;
  if (ios) {
    const { devices } = JSON.parse(sim('list', 'devices', 'booted', '--json'));
    ids = Object.entries(devices)
      .filter(([os]) => os.includes('.iOS-'))
      .flatMap(([, group]) =>
        group
          .filter((device) => device.isAvailable && device.state === 'Booted')
          .map((device) => device.udid),
      );
  } else {
    ids = [
      ...run(adb, 'devices')
        .toString()
        .matchAll(/^(emulator-\d+)\s+device\b/gm),
    ].map((match) => match[1]);
  }
  const key = ios ? 'SIM' : 'ANDROID_SERIAL';
  const selected = env[key] || (ids.length === 1 && ids[0]);
  assert(
    ids.includes(selected),
    `Set ${key} to one booted ${platform} simulator. Available: ${ids.join(', ') || 'none'}`,
  );
  return selected;
}

const device = buildOnly ? null : selectDevice();
const android = (...args) =>
  run(adb, '-s', device, ...args)
    .toString()
    .trim();
if (device && !ios) {
  const property = (name) => android('shell', 'getprop', name);
  assert.equal(property('ro.kernel.qemu'), '1', 'Expected an Android emulator');
  assert.equal(property('ro.product.cpu.abi'), 'arm64-v8a', 'Expected arm64');
  assert.equal(property('sys.boot_completed'), '1', 'Wait for the emulator to finish booting');
}

// Do not transform, wrap or recompile the application between platforms.
await mkdir(out, { recursive: true });
env.TIDE_JS_OUT = await mkdtemp(join(out, 'game-input-'));
try {
  const manifest = {
    game: true,
    sample: env.TIDE_GAME_SAMPLE === '1',
    ...(timeline && { timeline: true }),
    cases: [{ name: 'game', sha256 }],
  };
  await writeFile(join(env.TIDE_JS_OUT, 'game.js'), bundle);
  await writeFile(join(env.TIDE_JS_OUT, 'manifest.json'), JSON.stringify(manifest));
  await writeFile(join(env.TIDE_JS_OUT, 'THREE-LICENSE.txt'), license);
  await copyStagedAssetPack(dirname(resolve(entry)), env.TIDE_JS_OUT);
  execFileSync('sh', ['examples/mobile/build-' + platform + '.sh'], {
    cwd: root,
    env,
    stdio: 'inherit',
  });
} finally {
  await rm(env.TIDE_JS_OUT, { recursive: true, force: true });
}

const aapt = join(sdk, 'build-tools', env.ANDROID_BUILD_TOOLS || '36.0.0', 'aapt');
const identity = ios
  ? run('plutil', '-extract', 'CFBundleIdentifier', 'raw', '-o', '-', join(app, 'Info.plist'))
      .toString()
      .trim()
  : run(aapt, 'dump', 'badging', app)
      .toString()
      .match(/^package: name='([^']+)'/m)?.[1];
assert.equal(identity, pkg, 'Refusing to install a different application');
const packaged = (name) =>
  ios ? readFile(join(app, name)) : run('unzip', '-p', app, 'assets/' + name);
assert(
  bundle.equals(await packaged('game.js')),
  'Packaged bundle differs from the requested input',
);
assert(license.equals(await packaged('THREE-LICENSE.txt')), 'Missing application license');
const manifest = JSON.parse(await packaged('manifest.json'));
assert.equal(manifest.game, true);
assert.equal(manifest.timeline === true, timeline);
assert.equal(manifest.sample, env.TIDE_GAME_SAMPLE === '1');
assert.deepEqual(manifest.cases, [{ name: 'game', sha256 }]);
console.log(platform, pkg, 'bundle SHA-256', sha256);

if (buildOnly) console.log(app);
if (device) {
  const log = join(out, `game-${platform}-${randomUUID()}.log`);
  let pid;
  if (ios) {
    sim('install', device, app);
    await writeFile(log, '', { flag: 'wx' });
    sim('launch', '--terminate-running-process', '--stderr=' + log, device, pkg);
  } else {
    assert.match(android('install', '--no-incremental', '-r', app), /Success/);
    const started = android(
      'shell',
      'am',
      'start',
      '-W',
      '-n',
      pkg + '/android.app.NativeActivity',
    );
    assert.match(started, /Status: ok/, started);
    pid = android('shell', 'pidof', pkg);
    assert.match(pid, /^\d+$/, 'Android activity exited');
  }
  const deadline = Date.now() + 60000;
  for (;;) {
    await sleep(350);
    const text = ios
      ? await readFile(log, 'utf8')
      : android('logcat', '-d', '--pid', pid, '-s', 'RustStdoutStderr');
    if (!ios) await writeFile(log, text);
    if (/Tide3D (GPU|game|window) error|panicked at|JS replay complete/.test(text))
      throw Error('Unexpected launch result. Check ' + log + '\n' + text.slice(-900));
    const frame = text.match(/Tide3D presented (\d+x\d+)/);
    if (
      frame &&
      text.includes('Tide3D JS live game') &&
      (env.TIDE_GAME_SAMPLE !== '1' ||
        text.includes('Tide3D sample ') ||
        text.includes('Tide3D JS idle after '))
    ) {
      console.log('Interactive game on', device, frame[1], 'log', log);
      break;
    }
    if (Date.now() >= deadline) throw Error('No live game frame. Check ' + log);
  }
}
