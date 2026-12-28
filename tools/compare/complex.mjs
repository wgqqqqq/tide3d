// Rebuild and replay one complex-scene sweep on two explicitly selected simulators
// plus macOS and WebGPU. Keep all measurements sequential on the shared GPU.
import { execFileSync } from 'node:child_process';
import { existsSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

const root = fileURLToPath(new URL('../../', import.meta.url));
const usage = 'Usage: node tools/compare/complex.mjs IOS_UDID emulator-PORT [--skip-build]';
const help = `${usage}

Use a booted iOS simulator and an arm64 Android emulator with host Vulkan.
Prepare Intel Sponza with python3 tools/architecture.py and the example assets
with cargo tide bench examples. See docs/compare.md for browser and SDK setup.

The default builds all four hosts, installs dev.tide3d.compare on both selected
simulators and runs one Auto sweep. --skip-build reuses an existing release
binary, Web bundle and installed complex-scene apps. Results go to target/complex/.`;

function nonempty(file) {
  const info = statSync(join(root, file), { throwIfNoEntry: false });
  return info?.isFile() && info.size > 0;
}

function execute(command, args, env, read) {
  if (!read) console.log('+', command, ...args);
  return execFileSync(command, args, {
    cwd: root,
    env,
    stdio: read ? ['ignore', 'pipe', 'inherit'] : 'inherit',
    encoding: 'utf8',
    timeout: read ? 30000 : undefined,
  })?.trim();
}

export function sweep(args, run = execute, has = nonempty) {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: { 'skip-build': { type: 'boolean' }, help: { type: 'boolean', short: 'h' } },
  });
  if (values.help) return console.log(help);
  const [ios, android] = positionals;
  const udid = /^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i;
  if (positionals.length !== 2 || !udid.test(ios) || !/^emulator-\d+$/.test(android))
    throw Error(usage);

  const reuse = values['skip-build'];
  const requireFiles = (files, remedy) => {
    const missing = files.filter((file) => !has(file));
    if (missing.length) throw Error(`Missing or empty ${missing.join(', ')}. ${remedy}`);
  };
  requireFiles(
    ['target/architecture/scene.glb', 'target/architecture/credits_license.txt'],
    'Run python3 tools/architecture.py',
  );
  const assets = ['target/compare/sample.html'];
  if (!reuse)
    for (const name of [
      'instancing_scatter',
      'performance_renderbundle',
      'lights_dynamic',
      'Flower',
    ])
      assets.push(`target/compare/${name}.glb`);
  requireFiles(assets, 'Run cargo tide bench examples');
  const builds = [
    'target/release/examples/compare_platforms',
    'target/web/tide3d.js',
    'target/web/tide3d_bg.wasm',
  ];
  if (reuse) requireFiles(builds, 'Run again without --skip-build');

  const env = {
    ...process.env,
    TIDE_COMPLEX: '1',
    TIDE_SWEEP: '0',
    TIDE_IOS_DEVICE: '0',
    TIDE_ANDROID_EMULATOR: '0',
  };
  const xcode = '/Applications/Xcode.app/Contents/Developer';
  if (!env.DEVELOPER_DIR && existsSync(xcode)) env.DEVELOPER_DIR = xcode;
  const sdk = env.ANDROID_HOME || env.ANDROID_SDK_ROOT || join(homedir(), 'Library/Android/sdk');
  env.PATH = [env.PATH, join(sdk, 'platform-tools')].filter(Boolean).join(delimiter);
  const sim = (...args) => run('xcrun', ['simctl', ...args], env, true);
  const adb = (...args) => run('adb', ['-s', android, ...args], env, true);
  const { devices } = JSON.parse(sim('list', 'devices', 'booted', '--json'));
  if (
    !Object.entries(devices).some(
      ([runtime, list]) =>
        runtime.includes('.iOS-') &&
        list.some((d) => d.state === 'Booted' && d.udid.toUpperCase() === ios.toUpperCase()),
    )
  )
    throw Error(`Boot the selected iOS simulator ${ios} first`);
  if (adb('shell', 'getprop', 'sys.boot_completed') !== '1')
    throw Error(`Wait for ${android} to finish booting`);

  if (reuse) {
    sim('get_app_container', ios, 'dev.tide3d.compare', 'app');
    if (!adb('shell', 'pm', 'path', 'dev.tide3d.compare')?.startsWith('package:'))
      throw Error('Missing Android comparison app. Run again without --skip-build');
  } else {
    const cargo = env.TIDE_CARGO || env.CARGO || 'cargo';
    run(
      cargo,
      [
        'build',
        '--locked',
        '--release',
        '--target-dir',
        'target',
        '--features',
        'app',
        '--example',
        'compare_platforms',
      ],
      env,
    );
    run(cargo, ['tide', 'build', 'web'], env);
    run(cargo, ['tide', 'build', 'ios', 'compare'], env);
    run(cargo, ['tide', 'build', 'android', 'compare'], { ...env, TIDE_ANDROID_EMULATOR: '1' });
    run('xcrun', ['simctl', 'install', ios, 'target/mobile/TideCompare.app'], env);
    run(
      'adb',
      [
        '-s',
        android,
        'install',
        '--no-incremental',
        '-r',
        'target/mobile/TideCompare-emulator.apk',
      ],
      env,
    );
  }
  for (const host of [['ios', ios], ['android', android], ['macos'], ['web']])
    run(process.execPath, ['tools/compare/platforms.mjs', ...host], env);
  run(process.execPath, ['tools/compare/complex-report.mjs'], env);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    sweep(process.argv.slice(2));
  } catch (err) {
    console.error(err.message);
    process.exitCode = 1;
  }
}
