// Read-only companion to platforms.mjs. See docs/devices.md.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { setTimeout as sleep } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { height, width, summary } from './frame-metrics.mjs';

const pkg = 'dev.tide3d.compare';
const complex = ['sponza', 'actor_parade', 'world_stream'];
const examples = ['instancing_scatter', 'performance_renderbundle', 'lights_dynamic'];
const run = (bin, ...args) =>
  execFileSync(bin, args, {
    timeout: 20000,
    maxBuffer: 4 << 20,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
const text = (...args) =>
  run(...args)
    .toString()
    .trim();
const adb = (id, ...args) => text('adb', '-s', id, 'shell', ...args);
const sim = (...args) => text('xcrun', 'simctl', ...args);
function temporary(fn) {
  const dir = mkdtempSync(join(tmpdir(), 'tide-device-'));
  try {
    return fn(join(dir, 'data'));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

export function androidTarget(line, property) {
  const [id, state] = line.trim().split(/\s+/);
  const target = { platform: 'android', id, kind: 'unknown', state };
  if (state !== 'device') return target;
  const model = property('ro.product.model');
  const hardware = property('ro.hardware');
  const qemu = ['ro.boot.qemu', 'ro.kernel.qemu'].map(property);
  const virtual =
    id.startsWith('emulator-') ||
    /goldfish|ranchu|vbox|cutf|cuttlefish|sdk_gphone|emulator|generic_x86/i.test(
      hardware + ' ' + model,
    ) ||
    qemu.includes('1');
  const kind = virtual
    ? 'emulator'
    : model && hardware && !qemu.includes(null)
      ? 'physical'
      : 'unknown';
  return { ...target, kind, model, hardware, os: property('ro.build.version.release') };
}

export function iosTargets(devices) {
  // Recent devicectl versions include simulators. Never infer hardware from a model name.
  return devices
    .filter(({ hardwareProperties: h }) => h?.platform === 'iOS' && h.reality === 'physical')
    .map(({ identifier, hardwareProperties: h, connectionProperties: c, deviceProperties: d }) => ({
      platform: 'ios',
      id: h.udid ?? identifier,
      kind: 'physical',
      model: h.marketingName,
      os: d?.osVersionNumber,
      state: c?.pairingState === 'paired' ? c.tunnelState : (c?.pairingState ?? 'unknown'),
    }));
}

export function discover(platform, selectedId) {
  const targets = [];
  const errors = [];
  function add(tool, read) {
    try {
      targets.push(...read());
    } catch (e) {
      errors.push(tool + ': ' + e.message.split('\n')[0]);
    }
  }
  if (platform !== 'ios') {
    add('adb', () =>
      text('adb', 'devices', '-l')
        .split('\n')
        .slice(1)
        .filter((line) => line && (!selectedId || line.split(/\s+/)[0] === selectedId))
        .map((line) => {
          const serial = line.split(/\s+/)[0];
          // A disconnected phone should not hide the rest of the inventory.
          return androidTarget(line, (key) => optional(() => adb(serial, 'getprop', key), null));
        }),
    );
  }
  if (platform !== 'android') {
    add('devicectl', () =>
      temporary((file) => {
        run('xcrun', 'devicectl', 'list', 'devices', '--json-output', file);
        return iosTargets(JSON.parse(readFileSync(file)).result.devices);
      }),
    );
    add('simctl', () =>
      Object.entries(JSON.parse(sim('list', 'devices', 'booted', '--json')).devices)
        .filter(([runtime]) => runtime.includes('.iOS-'))
        .flatMap(([runtime, list]) =>
          list.map((s) => ({
            platform: 'ios',
            id: s.udid,
            kind: 'simulator',
            state: s.state,
            model: s.deviceTypeIdentifier?.split('.').at(-1),
            os: runtime.split('.iOS-')[1].replaceAll('-', '.'),
          })),
        ),
    );
  }
  return { targets, errors };
}

export function select(targets, id, physical) {
  const matches = targets.filter((d) => d.id === id);
  assert(matches.length === 1, 'Select an exact ID from list');
  const target = matches[0];
  assert(target.kind !== 'unknown', 'Cannot verify device type');
  assert(!physical || target.kind === 'physical', 'Expected a physical device');
  const states =
    target.platform === 'android' ? ['device'] : ['Booted', 'connected', 'disconnected'];
  assert(states.includes(target.state), 'Target is ' + target.state);
  return target;
}

function optional(fn, fallback = '') {
  try {
    return fn();
  } catch {
    return fallback;
  }
}

function number(data, pattern) {
  const match = pattern.exec(data);
  return match ? Number(match[1]) : null;
}

export function batterySample(battery, thermal) {
  const temperature = number(battery, /^\s*temperature:\s*(-?\d+)/m);
  const level = number(battery, /^\s*level:\s*(\d+)/m);
  const scale = number(battery, /^\s*scale:\s*(\d+)/m);
  return {
    batteryC: temperature === null ? null : temperature / 10,
    batteryPercent: scale && level !== null ? (level * 100) / scale : null,
    thermalStatus: number(thermal, /^Thermal Status:\s*(\d+)/m),
  };
}

function sample({ platform, id, kind }) {
  const at = new Date().toISOString();
  if (platform === 'android') {
    const shell = (...args) => optional(() => adb(id, ...args));
    const pid = number(shell('pidof', pkg), /^(\d+)$/);
    const status = pid ? shell('run-as', pkg, 'cat', '/proc/' + pid + '/status') : '';
    return {
      at,
      pid,
      rssKiB: number(status, /^VmRSS:\s*(\d+) kB/m),
      peakRssKiB: number(status, /^VmHWM:\s*(\d+) kB/m),
      ...batterySample(shell('dumpsys', 'battery'), shell('dumpsys', 'thermalservice')),
    };
  }
  if (kind === 'physical') return null; // App-side counters are part of the replay, never use host ps here.
  const list = optional(() => sim('spawn', id, 'launchctl', 'list'));
  const pid = number(list, /^(\d+)\s+\S+\s+UIKitApplication:dev\.tide3d\.compare\[/m);
  const rss = pid ? optional(() => text('ps', '-p', String(pid), '-o', 'rss=')) : '';
  return { at, pid, rssKiB: number(rss, /^(\d+)$/) };
}

export function readAppFile({ platform, kind, id }, filename, pkg = 'dev.tide3d.compare') {
  assert(['dev.tide3d.game', 'dev.tide3d.compare', 'dev.tide3d.soak'].includes(pkg));
  assert(
    /^[a-zA-Z0-9_-]+[.](?:json|rgba)$/.test(filename) ||
      (pkg === 'dev.tide3d.soak' && /^tide-saves\/slot-[a-f0-9]{2,224}\.json$/.test(filename)),
  );
  if (platform === 'android') {
    const bytes = run('adb', '-s', id, 'exec-out', 'run-as', pkg, 'cat', 'files/' + filename);
    // Unlike shell, adb exec-out can return an error string on a successful exit.
    if (bytes.length < 256 && bytes.toString().includes('No such file')) return null;
    return bytes;
  }
  if (kind === 'simulator') {
    const dir = sim('get_app_container', id, pkg, 'data');
    try {
      return readFileSync(join(dir, 'Documents', filename));
    } catch (e) {
      if (e.code === 'ENOENT') return null;
      throw e;
    }
  }
  return temporary((file) => {
    run(
      'xcrun',
      'devicectl',
      'device',
      'copy',
      'from',
      '--device',
      id,
      '--domain-type',
      'appDataContainer',
      '--domain-identifier',
      pkg,
      '--source',
      'Documents/' + filename,
      '--destination',
      file,
    );
    return readFileSync(file);
  });
}

export function validateReport(report, target, scene, rotation) {
  assert.equal(report.name, scene);
  assert.equal(report.debug, false, 'Use a release build of the comparison library');
  assert.equal(report.backend, target.platform === 'android' ? 'Vulkan' : 'Metal');
  assert([0, 1, 2].includes(report.rotation));
  if (rotation !== undefined)
    assert.equal(String(report.rotation), rotation, 'Wrong replay rotation');
  const modes = complex.includes(scene) ? ['auto'] : ['auto', 'direct', 'gpu'];
  const order = [...modes.slice(report.rotation), ...modes.slice(0, report.rotation)];
  assert.deepEqual(
    report.passes.map((p) => p.mode),
    [...order, ...order.toReversed()],
  );
  for (const p of report.passes) {
    assert.equal(p.batches.length, 8);
    assert.equal(p.cpu.length, modes.length === 1 ? 32 : 96);
    assert([...p.cpu, ...p.batches].every((ms) => Number.isFinite(ms) && ms >= 0));
  }
  return modes;
}

async function collect(target, scene, options) {
  assert([...complex, ...examples].includes(scene), 'Expected a Tide3D comparison scene');
  if (options.rotation !== undefined)
    assert(['0', '1', '2'].includes(options.rotation), 'Invalid replay rotation');
  const result = scene + '.json';
  const read = () => readAppFile(target, result);
  let bytes = read();
  const before = options.wait ? sample(target) : null;
  if (options.wait) {
    const previous = bytes;
    console.error('Ready. Trigger one replay on the selected device.');
    const until = Date.now() + 180000;
    do {
      await sleep(1000);
      bytes = read();
      assert(Date.now() < until, 'No updated report in 180 seconds');
    } while (!bytes || bytes.equals(previous));
  }
  assert(bytes, 'No report found. Trigger the replay first.');
  const report = JSON.parse(bytes);
  const modes = validateReport(report, target, scene, options.rotation);
  const after = sample(target);
  const frames = {};
  if (options.frames) {
    for (const mode of modes)
      for (const tick of [221, 90, 420]) {
        const name = scene + '-' + mode + '-' + tick + '.rgba';
        frames[name] = readAppFile(target, name);
        assert.equal(frames[name]?.length, width * height * 4, 'Invalid capture ' + name);
      }
    assert(read()?.equals(bytes), 'Replay changed during export');
  }
  const { id, ...device } = target;
  const metadata = {
    device,
    collectedAt: new Date().toISOString(),
    report: result,
    observedUpdate: !!options.wait,
    before,
    after,
    captures: Object.keys(frames),
    passSamples: report.passes.map(({ mode, path, cpu, batches, telemetry }) => ({
      mode,
      path,
      cpuMs: summary(cpu),
      batchMs: summary(batches),
      telemetry: telemetry ?? null,
    })),
  };
  const base = join('target/devices', target.platform + '-' + target.kind);
  mkdirSync(base, { recursive: true });
  const output = mkdtempSync(join(base, scene + '-' + Date.now() + '-'));
  writeFileSync(join(output, result), bytes);
  for (const [name, data] of Object.entries(frames)) writeFileSync(join(output, name), data);
  writeFileSync(join(output, 'device.json'), JSON.stringify(metadata, null, 2) + '\n');
  return { output, ...metadata };
}

async function main() {
  const {
    positionals: [cmd, platform, id, scene, extra],
    values,
  } = parseArgs({
    allowPositionals: true,
    options: {
      physical: { type: 'boolean' },
      wait: { type: 'boolean' },
      frames: { type: 'boolean' },
      rotation: { type: 'string' },
    },
  });
  if (cmd === 'list' && !platform && !Object.keys(values).length) return discover();
  assert(
    ['sample', 'collect'].includes(cmd) && ['android', 'ios'].includes(platform) && id && !extra,
    'See docs/devices.md for list, sample and collect',
  );
  const { targets, errors } = discover(platform, id);
  for (const message of errors) console.error(message);
  const target = select(targets, id, values.physical);
  if (cmd === 'collect') return collect(target, scene, values);
  assert(!scene && !values.wait && !values.frames && !values.rotation, 'Unexpected sample options');
  const snapshot = sample(target);
  assert(snapshot, 'Use collect for in-app counters on physical iOS devices');
  const { id: serial, ...device } = target;
  return { device, snapshot };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main()
    .then((result) => console.log(JSON.stringify(result, null, 2)))
    .catch((e) => {
      console.error(e.message);
      process.exitCode = 1;
    });
}
