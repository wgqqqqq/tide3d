// Run from the repository root. The build scripts use "stage" to embed the
// exact same set of trusted bundles as the macOS JavaScript runner.
import { execFileSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { mkdir, readFile, writeFile, copyFile, rm } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import assert from 'node:assert/strict';

const [, , host, id, ...selection] = process.argv;
const root = resolve(process.env.TIDE_JS_OUT || 'target/three-native');
const src = (file) => join(root, file);
const manifest = JSON.parse(await readFile(src('manifest.json'), 'utf8'));
const { cases, width, height, frames, warmup } = manifest;
const names = cases.map((c) => c.name);
assert(
  names.length &&
    names.every((n) => /^[a-zA-Z0-9_-]+$/.test(n)) &&
    new Set(names).size === names.length,
);
assert.deepEqual([width, height, frames, warmup], [640, 400, 36, 6]);
if (host === 'stage') {
  await mkdir(id, { recursive: true });
  // Reusing a build directory must not ship an earlier game's bundle.
  assert(resolve(id) !== root, 'Stage into a separate directory');
  const dest = join(id, 'manifest.json');
  const prior = await readFile(dest, 'utf8').catch((e) => {
    if (e.code !== 'ENOENT') throw e;
    return '{}';
  });
  for (const { name, sha256 } of cases) {
    const data = await readFile(src(name + '.js'));
    assert.equal(createHash('sha256').update(data).digest('hex'), sha256, 'Stale ' + name);
    await writeFile(join(id, name + '.js'), data);
  }
  for (const { name } of JSON.parse(prior).cases ?? []) {
    if (/^[a-zA-Z0-9_-]+$/.test(name) && !names.includes(name))
      await rm(join(id, name + '.js'), { force: true });
  }
  await copyFile(src('manifest.json'), dest);
  await copyFile(src('THREE-LICENSE.txt'), join(id, 'THREE-LICENSE.txt'));
  process.exit(0);
}
assert(host === 'ios' || host === 'android', 'Expected ios <UDID> or android <emulator-PORT>');
const ios = host === 'ios';
assert((ios ? /^[a-f0-9-]{36}$/i : /^emulator-\d+$/).test(id), 'Select one simulator/emulator');
for (const n of selection) assert(names.includes(n), 'Unknown scene: ' + n);
// Application probes can take minutes before the very first rendered frame.
// Keep them isolated from the interactive example package and stop after the
// offscreen input trace. A successful replay does not imply UI presentation.
const probe = process.env.TIDE_SCENE === 'probe';
// A busy emulator may stall even a simple adb read for several minutes.
// Allow it the same budget as the offscreen run, instead of tearing down
// the package while the render task is still progressing.
const timeoutMs = probe ? 30 * 60_000 : 90_000;
const pkg = probe ? 'dev.tide3d.probe' : 'dev.tide3d.js';
const base = probe ? 'target/mobile/TideProbe' : 'target/mobile/TideThree';
const app = base + (ios ? '.app' : '-emulator.apk');
const destination = join(root, 'results', host);
const out = (name) => join(destination, name);
await mkdir(destination, { recursive: true });
const run = (command, ...args) =>
  execFileSync(command, args, { timeout: timeoutMs, maxBuffer: 32 << 20 });
const sim = (...args) =>
  run('xcrun', 'simctl', ...args)
    .toString()
    .trim();
const adb = (...args) => run('adb', '-s', id, ...args);
const shell = (...args) =>
  adb('shell', ...args)
    .toString()
    .trim();
const files = selection.length ? selection : names;
const hashes = {};
for (const name of files) {
  const bundle = await readFile(src(name + '.js'));
  const packaged = ios
    ? await readFile(join(app, name + '.js'))
    : run('unzip', '-p', app, 'assets/' + name + '.js');
  assert(bundle.equals(packaged), 'Rebuild mobile package for ' + name);
  hashes[name] = createHash('sha256').update(bundle).digest('hex');
  assert.equal(
    hashes[name],
    cases.find((c) => c.name === name).sha256,
    'Manifest mismatch for ' + name,
  );
}
if (ios) {
  if (probe) assert(!sim('listapps', id).includes(pkg), 'Probe already installed');
  sim('install', id, app);
} else {
  assert.equal(shell('getprop', 'ro.kernel.qemu'), '1', 'Expected an Android emulator');
  if (probe) assert(!shell('pm', 'list', 'packages', pkg).includes(pkg), 'Probe already installed');
  assert.match(
    adb('install', ...(probe ? ['--no-incremental'] : ['-r']), app).toString(),
    /Success/,
  );
}
let directory, environment;
try {
  directory = ios ? join(sim('get_app_container', id, pkg, 'data'), 'Documents') : null;
  if (ios) await mkdir(directory, { recursive: true });
  environment = ios
    ? sim('getenv', id, 'SIMULATOR_DEVICE_NAME') +
      ' · iOS ' +
      sim('getenv', id, 'SIMULATOR_RUNTIME_VERSION')
    : shell('getprop', 'ro.product.model') +
      ' · Android ' +
      shell('getprop', 'ro.build.version.release');
  for (const name of files) await replay(name);
  if (!probe && process.env.TIDE_JS_LIVE !== '1') {
    if (ios) sim('terminate', id, pkg);
    else shell('am', 'force-stop', pkg);
  }
} finally {
  if (probe) {
    if (ios) sim('uninstall', id, pkg);
    else adb('uninstall', pkg);
  }
}
async function read(name) {
  if (ios)
    return readFile(join(directory, name)).catch((e) => {
      if (e.code !== 'ENOENT') throw e;
    });
  const bytes = adb('exec-out', 'run-as', pkg, 'cat', 'files/' + name);
  if (bytes.length >= 200 || !bytes.toString().includes('No such file')) return bytes;
}
async function replay(name) {
  const result = name + '.json',
    log = out(name + '.log');
  await rm(out(result), { force: true });
  await rm(log, { force: true });
  const ticket = probe ? randomBytes(16).toString('hex') : '';
  const request = probe ? name + ' ' + ticket : name;
  let pid;
  if (ios) {
    await rm(join(directory, result), { force: true });
    await writeFile(join(directory, 'replay.txt'), request);
    sim('launch', '--terminate-running-process', '--stderr=' + log, id, pkg);
  } else {
    shell('am', 'force-stop', pkg);
    shell(
      `run-as ${pkg} sh -c 'mkdir -p files && rm -f files/${result} && echo ${request} > files/replay.txt'`,
    );
    shell('am', 'start', ...(probe ? [] : ['-W']), '-n', pkg + '/android.app.NativeActivity');
    for (let i = 0; i < 40; i++) {
      pid = shell('pidof ' + pkg + ' || true');
      if (pid) break;
      await sleep(250);
    }
    assert(/^\d+$/.test(pid), 'Android activity exited. Check adb logcat.');
  }
  const timeout = Date.now() + timeoutMs;
  let data, logs;
  do {
    await sleep(probe ? 2000 : 350);
    data ??= await read(result);
    logs = ios
      ? await readFile(log, 'utf8')
      : adb('logcat', '-d', '--pid', pid, '-s', 'RustStdoutStderr').toString();
    if (!ios) await writeFile(log, logs);
    if (/Tide3D (GPU|game|window) error|panicked at/.test(logs)) throw Error(logs.slice(-1200));
    if (data && probe) {
      const receipt = await read('probe.json');
      if (receipt) {
        const r = JSON.parse(receipt);
        assert.equal(r.name, name);
        assert.equal(r.ticket, ticket);
        assert.equal(r.sha256, hashes[name]);
        break;
      }
      data = null;
    } else if (data && logs.includes('Tide3D presented')) break;
    if (probe && !ios && !shell('pidof ' + pkg + ' || true'))
      throw Error('Application exited before the probe completed. Check ' + log);
  } while (Date.now() < timeout);
  assert(
    data && (probe || logs.includes('Tide3D presented')),
    'Replay or presentation timed out. Check ' + log,
  );
  const report = JSON.parse(data);
  assert.equal(report.name, name);
  assert.equal(report.backend, ios ? 'Metal' : 'Vulkan');
  assert(!report.debug && report.draws > 0 && report.instances > 0);
  assert.deepEqual(
    [report.width, report.height, report.frames, report.warmup],
    [width, height, frames, warmup],
  );
  assert.equal(report.cpu.length, frames - warmup);
  for (const suffix of ['-5.rgba', '.rgba']) {
    const rgba = await read(name + suffix);
    assert.equal(rgba.length, width * height * 4);
    await writeFile(out(name + suffix), rgba);
  }
  if (!probe) {
    await sleep(300);
    if (ios) sim('io', id, 'screenshot', out(name + '-screen.png'));
    else {
      assert(shell('dumpsys window | grep mCurrentFocus').includes(pkg));
      await writeFile(out(name + '-screen.png'), adb('exec-out', 'screencap', '-p'));
    }
  }
  await writeFile(
    out(result),
    JSON.stringify({
      ...report,
      environment,
      deviceKind: ios ? 'simulator' : 'emulator',
      bundleSHA256: hashes[name],
      presentationVerified: !probe,
    }),
  );
  console.log(
    host,
    name,
    report.backend,
    report.draws + ' draws',
    report.median.toFixed(3) + ' ms CPU median',
  );
}
