// Measure a signed mobile host running the real display loop. Physical
// collection is read-only. Installation and signing remain explicit.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import { batterySample, discover, select, readAppFile } from '../../compare/devices.mjs';
import { prepare, buildMobile } from './harbor/soak-build.mjs';
import { analyze, checkProgress, checkSession, intervals } from './harbor/soak-report.mjs';
import { androidScreen, presentation, displayFailure } from './harbor/display.mjs';
import { checkPair, waitForLaunch } from './harbor/soak-check.mjs';
import { progressKey } from './harbor/soak.js';

const {
  values,
  positionals: [command, platform, ...extra],
} = parseArgs({
  allowPositionals: true,
  options: {
    simulator: { type: 'boolean' },
    device: { type: 'string' },
    since: { type: 'string' },
    wait: { type: 'boolean' },
  },
});
const virtual = !!values.simulator;
if (values.wait)
  assert.ok(
    command === 'collect' && values.since === undefined,
    'Use collect with --wait or --since',
  );
if (command === 'check') {
  assert.ok(
    platform && extra.length === 1 && !values.since && !values.device,
    'Expected check <ios-recording-dir> <android-recording-dir> [--simulator]',
  );
  await checkPair([platform, extra[0]], virtual, (await prepare()).buildId);
  process.exit(0);
}
assert.ok(
  !extra.length &&
    ['build', 'run', 'collect'].includes(command) &&
    ['ios', 'android'].includes(platform),
  'Expected build|run|collect ios|android [--simulator] [--device ID] [--wait|--since Unix-ms]',
);
if (process.platform === 'darwin')
  process.env.DEVELOPER_DIR ||= '/Applications/Xcode.app/Contents/Developer';
const app = 'dev.tide3d.soak';
const slot = 'tide-saves/slot-' + Buffer.from(progressKey).toString('hex') + '.json';
if (command === 'build') {
  assert.ok(!values.device && !virtual && !values.since);
  const { js } = await prepare();
  buildMobile(platform, js, false);
} else {
  const id =
    values.device ??
    (virtual ? (platform === 'ios' ? process.env.SIM : process.env.ANDROID_SERIAL) : undefined);
  assert.ok(id, 'Select a device from node tools/compare/devices.mjs list');
  const target = select(discover(platform, id).targets, id, !virtual);
  assert.equal(
    target.kind,
    virtual ? (platform === 'ios' ? 'simulator' : 'emulator') : 'physical',
  );
  if (command === 'run') {
    assert.ok(virtual && !values.since, 'Use build and collect for signed physical packages');
    process.env[platform === 'ios' ? 'SIM' : 'ANDROID_SERIAL'] = id;
  } else if (!values.wait)
    assert.ok(
      Number.isSafeInteger(+values.since) && +values.since > 0,
      'Use --wait before launch or --since with the pre-launch time in Unix ms',
    );
  const { js, buildId } = await prepare();
  const since = values.since ? +values.since : Date.now();
  if (command === 'run') buildMobile(platform, js, true);
  await collect(target, buildId, since);
}

async function collect(target, digest, since) {
  const { id, ...device } = target;
  const read = (file) => {
    const bytes = readAppFile(target, file, app);
    assert.ok(bytes?.length, 'Missing file ' + file);
    return JSON.parse(bytes);
  };
  const readSession = () => read('game-session.json');
  const initial = values.wait
    ? await waitForLaunch(readSession, since, () =>
        console.log(`Ready. Launch ${app} on the selected ${platform} device within two minutes.`),
      )
    : readSession();
  const launch = initial.launchUnixMs;
  assert.ok(
    Number.isSafeInteger(launch) && launch >= since && initial.gameSha256 === digest,
    'Old session, wrong bundle or device clock',
  );
  const dir = resolve('target/beta-4/mobile', platform + '-' + target.kind, String(launch));
  await mkdir(dir, { recursive: true });
  const write = (name, x) =>
    writeFile(join(dir, name + '.json'), JSON.stringify(x, null, 2) + '\n');
  const minutes = [],
    external = [];
  const screen = platform === 'android' ? androidScreen(id, launch) : null;
  screen?.poll();
  const metal = platform === 'ios' && initial.timeline?.displaySource === 'MTLDrawable';
  let drawableTrace;
  let progress;
  const deadline = Date.now() + 1300000;
  let lastPresent = initial.presentCalls,
    alive = Date.now();
  const sampleAndroid = () => {
    if (platform !== 'android') return;
    function dump(service) {
      try {
        return execFileSync('adb', ['-s', id, 'shell', 'dumpsys', service], {
          encoding: 'utf8',
          timeout: 10000,
        });
      } catch {
        return '';
      }
    }
    const status = dump('battery');
    const value = (key) => {
      const text = status
        .split('\n')
        .map((v) => v.trim())
        .find((v) => v.startsWith(key + ':'));
      return text ? text.slice(key.length + 1).trim() : null;
    };
    external.push({
      atUnixMs: Date.now(),
      ...batterySample(status, dump('thermalservice')),
      chargeCounter: value('Charge counter'),
      voltage: value('voltage'),
      ac: value('AC powered'),
      usb: value('USB powered'),
      wireless: value('Wireless powered'),
    });
  };
  sampleAndroid();
  console.log('Watching', platform, target.kind, device.model, launch, 'in', dir);
  for (;;) {
    const session = readSession();
    assert.equal(session.launchUnixMs, launch, 'Relaunched during capture');
    assert.equal(session.gameSha256, digest);
    assert.ok(session.timeline && session.timeline.minutes >= minutes.length, 'Missing timeline');
    if (session.timeline.minutes < 20) checkSession(device, session, digest, since, virtual);
    if (session.presentCalls > lastPresent) {
      lastPresent = session.presentCalls;
      alive = Date.now();
    }
    if (session.timeline.minutes > minutes.length) {
      sampleAndroid();
      while (minutes.length < session.timeline.minutes) {
        const name = 'game-minute-' + (minutes.length + 1);
        const row = read(name + '.json');
        await write(name, row);
        checkSession(device, row, digest, since, virtual);
        assert.equal(row.launchUnixMs, launch);
        assert.equal(row.timeline.minutes, minutes.length + 1);
        minutes.push(row);
        const t = intervals(row.intervalsUs);
        console.log(
          name,
          t.count,
          'intervals, P95',
          t.p95,
          'ms, max',
          t.max,
          'ms, RSS',
          row.process.rssKiB,
          'KiB',
        );
      }
      await write('external', external);
      if (screen)
        console.log(
          'SurfaceFlinger',
          screen.trace.error ?? screen.trace.stampsNs.length + ' displayed frames',
        );
    }
    if (minutes.length) {
      progress = read(slot);
      const { first, last } = checkProgress(minutes[0], progress);
      await write('progress', progress);
      if (minutes.length === 20 && last.wallMs - first.wallMs >= 1200000) {
        if (metal) {
          // The asynchronous drawable callbacks for the last minute may
          // still be pending. Never reuse a prior launch's snapshot.
          try {
            const trace = read('game-display.json');
            if (trace.launchUnixMs === launch) drawableTrace = trace;
          } catch {
            // devicectl reports a missing file as a failed copy.
          }
        }
        if (
          (metal ? drawableTrace : !screen || screen.complete() || screen.trace.error) ||
          last.wallMs - first.wallMs >= 1215000
        )
          break;
      }
    }
    assert.ok(
      Date.now() < deadline && Date.now() - alive < 120000,
      'Timed out waiting for a complete active run',
    );
    const next = Date.now() + (minutes.length === 20 ? 2000 : 10000);
    while (Date.now() < next) {
      screen?.poll();
      const remaining = next - Date.now();
      if (remaining <= 0) break;
      await delay(
        screen && !screen.trace.error && !screen.complete()
          ? Math.min(350, remaining)
          : remaining,
      );
    }
  }
  assert.equal(readSession().launchUnixMs, launch);
  const report = analyze({ device, minutes, progress, digest, since, virtual, external });
  if (screen || metal) {
    const trace = screen?.trace ??
      drawableTrace ?? {
        source: 'MTLDrawable',
        launchUnixMs: launch,
        error: 'No snapshot for this launch',
      };
    const fromDisplay = (input) => presentation(device, minutes.at(-1), input);
    let current;
    try {
      current = fromDisplay(trace);
    } catch (error) {
      // A late or interrupted collector can still recover the host trace.
      // Never replace an earlier complete compositor recording with a partial one.
      await write('display-partial', trace);
      try {
        const recorded = JSON.parse(await readFile(join(dir, 'display.json'), 'utf8'));
        report.displayTiming = fromDisplay(recorded);
      } catch {
        report.displayError = displayFailure(error);
        console.warn('No complete display recording:', report.displayError);
      }
    }
    if (current) {
      await write('display', trace);
      report.displayTiming = current;
    }
  }
  await write('report', report);
  if (report.displayTiming) {
    const { source, callsPerSecond, p95, p99, max, above100 } = report.displayTiming;
    console.log(report.class, source, { callsPerSecond, p95, p99, max, above100 });
  }
  console.log(
    report.class,
    'host present intervals',
    report.present,
    report.world,
    'written to',
    dir,
  );
}
