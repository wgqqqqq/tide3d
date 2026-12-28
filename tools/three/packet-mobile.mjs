// Run only the freshly built fixture in a new simulator package. Do not
// replace an existing app or report an earlier run's output.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, readFile, writeFile, stat } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { png } from '../compare/frame-metrics.mjs';
const [platform, id, folder] = process.argv.slice(2);
const ios = platform === 'ios';
assert(
  (ios && /^[a-f0-9-]{36}$/i.test(id)) || (platform === 'android' && /^emulator-\d+$/.test(id)),
);
const out = resolve(folder);
await mkdir(out, { recursive: true });
const pkg = 'dev.tide3d.packet';
const run = (cmd, ...args) =>
  execFileSync(cmd, args, {
    timeout: 120000,
    maxBuffer: 8 << 20,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
const sim = (...args) =>
  run('xcrun', 'simctl', ...args)
    .toString()
    .trim();
const adb = (...args) => run('adb', '-s', id, ...args);
const shell = (...args) =>
  adb('shell', ...args)
    .toString()
    .trim();
const log = join(out, 'device.log');
if (ios) {
  assert(!sim('listapps', id).includes(pkg), 'Packet fixture already installed');
  sim('install', id, 'target/mobile/TidePacket.app');
} else {
  assert.equal(shell('getprop', 'ro.kernel.qemu'), '1');
  assert(!shell('pm', 'list', 'packages', pkg).includes(pkg), 'Packet fixture already installed');
  assert.match(
    adb('install', '--no-incremental', 'target/mobile/TidePacket-emulator.apk').toString(),
    /Success/,
  );
}
try {
  let dir, pid;
  if (ios) {
    dir = join(sim('get_app_container', id, pkg, 'data'), 'Documents');
    // Let launchd open stderr inside the app container. A test folder in
    // protected host storage can be writable by Node but not by launchd.
    sim('launch', '--stderr=' + join(dir, 'packet.log'), id, pkg);
  } else {
    shell('am', 'start', '-W', '-n', pkg + '/android.app.NativeActivity');
    pid = shell('pidof', pkg);
    assert(/^\d+$/.test(pid));
  }
  let text = '';
  for (let i = 0; i < 150; i++) {
    await sleep(700);
    text = ios
      ? await readFile(join(dir, 'packet.log'), 'utf8').catch((error) => {
          if (error.code !== 'ENOENT') throw error;
          return '';
        })
      : adb('logcat', '-d', '--pid', pid, '-s', 'RustStdoutStderr').toString();
    await writeFile(log, text);
    if (/Tide3D (GPU|game|window) error|panicked at/.test(text)) throw Error(text.slice(-1100));
    if (text.includes('Tide3D presented')) break;
    if (!ios && !shell('pidof ' + pkg + ' || true'))
      throw Error('Packet process exited before presentation. Check adb logcat -b crash.');
  }
  assert(text.includes('Tide3D presented'), text.slice(-700));
  const get = async (name) =>
    ios ? readFile(join(dir, name)) : adb('exec-out', 'run-as', pkg, 'cat', 'files/' + name);
  const r = JSON.parse(await get('view.json'));
  assert.equal(r.backend, ios ? 'Metal' : 'Vulkan');
  assert(!r.debug && r.instances > 0 && r.cpu.length === 30 && r.completion.length === 30);
  if (process.env.TIDE_PACKET)
    assert.equal(r.packetBytes, (await stat(process.env.TIDE_PACKET)).size);
  const bytes = await get('view.rgba');
  await writeFile(join(out, 'view.png'), png(bytes, r.width, r.height));
  await writeFile(join(out, 'view.json'), JSON.stringify(r, null, 2));
  console.log(platform, r.backend, r.instances, r.median, r.p95);
} finally {
  if (ios) sim('uninstall', id, pkg);
  else adb('uninstall', pkg);
}
