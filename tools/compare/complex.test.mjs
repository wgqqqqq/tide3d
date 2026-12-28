// Exercise the orchestration without spawning any build, device or GPU process.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { sweep } from './complex.mjs';

const ios = '00112233-4455-6677-8899-AABBCCDDEEFF';
const android = 'emulator-5554';
const targets = [ios, android];
const replay = [
  ['tools/compare/platforms.mjs', 'ios', ios],
  ['tools/compare/platforms.mjs', 'android', android],
  ['tools/compare/platforms.mjs', 'macos'],
  ['tools/compare/platforms.mjs', 'web'],
  ['tools/compare/complex-report.mjs'],
];

function fixture({ booted = ios, ready = '1', missing, fail } = {}) {
  const steps = [];
  const run = (command, args, env, read) => {
    if (command === 'adb') assert.deepEqual(args.slice(0, 2), ['-s', android]);
    if (read) {
      if (args[1] === 'list')
        return JSON.stringify({
          devices: { 'runtime.iOS-18-6': [{ state: 'Booted', udid: booted }] },
        });
      if (args.includes('sys.boot_completed')) return ready;
      if (args.includes('get_app_container')) return '/mock/TideCompare.app';
      if (args.includes('pm')) return 'package:/mock/base.apk';
      assert.fail('Unexpected probe ' + args.join(' '));
    }
    steps.push({ command, args, env });
    if (fail && args[1] === fail) throw Error('Failed on ' + fail);
  };
  return { steps, start: (args) => sweep(args, run, (file) => file !== missing) };
}

test('each release build and simulator install precedes the serial sweep', () => {
  const { start, steps } = fixture();
  start(targets);
  const [mac, web, apple, droid, app, apk] = steps;
  assert(mac.args.includes('--locked') && mac.args.includes('--release'));
  assert.deepEqual(mac.args.slice(-2), ['--example', 'compare_platforms']);
  assert.deepEqual(web.args, ['tide', 'build', 'web']);
  assert.deepEqual(apple.args, ['tide', 'build', 'ios', 'compare']);
  assert.equal(apple.env.TIDE_IOS_DEVICE, '0');
  assert.deepEqual(droid.args, ['tide', 'build', 'android', 'compare']);
  assert.equal(droid.env.TIDE_ANDROID_EMULATOR, '1');
  assert.equal(app.command, 'xcrun');
  assert.deepEqual(app.args, ['simctl', 'install', ios, 'target/mobile/TideCompare.app']);
  assert.equal(apk.command, 'adb');
  assert.deepEqual(apk.args, [
    '-s',
    android,
    'install',
    '--no-incremental',
    '-r',
    'target/mobile/TideCompare-emulator.apk',
  ]);
  assert(steps.every(({ env }) => env.TIDE_COMPLEX === '1' && env.TIDE_SWEEP === '0'));
  assert.deepEqual(
    steps.slice(6).map((s) => s.args),
    replay,
  );
});

test('--skip-build uses existing hosts without compiling or installing', () => {
  const { steps, start } = fixture({ missing: 'target/compare/Flower.glb' });
  start([...targets, '--skip-build']);
  assert(steps.every(({ command }) => command === process.execPath));
  assert.deepEqual(
    steps.map((s) => s.args),
    replay,
  );
  const stale = fixture({ missing: 'target/web/tide3d_bg.wasm' });
  assert.throws(() => stale.start(['--skip-build', ...targets]), /without --skip-build/);
});

test('missing data or a different target stops before any build or install', () => {
  for (const args of [[], ['booted', android], [ios, 'usb-123'], [...targets, 'extra']])
    assert.throws(() => fixture().start(args), /Usage/);
  for (const [options, reason] of [
    [{ booted: 'a-different-udid' }, /selected iOS/],
    [{ ready: '0' }, /finish booting/],
    [{ missing: 'target/architecture/scene.glb' }, /architecture.py/],
    [{ missing: 'target/compare/Flower.glb' }, /bench examples/],
  ]) {
    const { steps, start } = fixture(options);
    assert.throws(() => start(targets), reason);
    assert.equal(steps.length, 0);
  }
});

test('a failed replay stops before producing a report from mixed runs', () => {
  const { steps, start } = fixture({ fail: 'android' });
  assert.throws(() => start([...targets, '--skip-build']), /Failed on android/);
  assert.deepEqual(
    steps.map((s) => s.args),
    replay.slice(0, 2),
  );
});
