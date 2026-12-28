// Run an installed, trusted QA bundle. No installation, signing, device
// pairing or replacement of user packages. A ticket distinguishes an old
// result in the app container from the data produced by this launch.
import { execFileSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { mkdtemp, readFile, rm, mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';
import assert from 'node:assert/strict';
import { discover, select } from '../../compare/devices.mjs';
import { png } from '../../compare/frame-metrics.mjs';

const pkg = 'dev.tide3d.probe';
const run = (bin, ...args) =>
  execFileSync(bin, args, {
    maxBuffer: 16 << 20,
    timeout: 60_000,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
export function validateReceipt(actual, expected) {
  assert.equal(actual.ticket, expected.ticket, 'Stale or unrelated launch');
  assert.equal(actual.name, expected.name, 'Unexpected scene');
  assert.equal(actual.sha256, expected.sha256, 'Installed manifest differs from local bundle');
}
export function validateProbe(d, platform, name) {
  assert.equal(d.name, name);
  assert.equal(d.backend, platform === 'ios' ? 'Metal' : 'Vulkan');
  assert.equal(d.debug, false);
  assert.deepEqual([d.width, d.height, d.frames, d.warmup], [640, 400, 36, 6]);
  for (const values of [d.cpu, d.completion]) {
    assert.equal(values?.length, 30);
    assert(values.every((x) => Number.isFinite(x) && x >= 0));
  }
  assert(d.draws > 0 && d.instances > 0 && d.trace?.length === 36);
}
async function main([platform, id, name = 'entry', ...extra]) {
  assert(
    ['ios', 'android'].includes(platform) && id && !extra.length,
    'Expected ios|android <physical-device-id> [entry]',
  );
  assert(/^[a-z0-9_-]+$/i.test(name));
  const device = select(discover(platform, id).targets, id, true);
  const ios = platform === 'ios';
  const root = resolve(process.env.TIDE_JS_OUT || 'target/app-probe');
  const out = join(root, 'results', platform + '-physical');
  const manifest = JSON.parse(await readFile(join(root, 'manifest.json'), 'utf8'));
  const sha256 = createHash('sha256')
    .update(await readFile(join(root, name + '.js')))
    .digest('hex');
  assert.equal(manifest.cases.find((c) => c.name === name)?.sha256, sha256);
  const ticket = randomBytes(16).toString('hex');
  const request = name + ' ' + ticket;
  const temp = await mkdtemp(join(tmpdir(), 'tide-probe-'));
  const dev = (...args) => run('xcrun', 'devicectl', 'device', ...args, '--device', id);
  const domain = ['--domain-type', 'appDataContainer', '--domain-identifier', pkg];
  const adb = (...args) => run('adb', '-s', id, ...args);
  const read = async (file) => {
    if (!ios) return adb('exec-out', 'run-as', pkg, 'cat', 'files/' + file);
    const dest = join(temp, file);
    await rm(dest, { force: true });
    dev('copy', 'from', ...domain, '--source', 'Documents/' + file, '--destination', dest);
    return readFile(dest);
  };
  try {
    if (ios) {
      const input = join(temp, 'replay.txt');
      await writeFile(input, request);
      dev('copy', 'to', ...domain, '--source', input, '--destination', 'Documents/replay.txt');
      dev('process', 'launch', '--terminate-existing', pkg);
    } else {
      assert.match(
        adb('shell', 'pm', 'path', pkg).toString(),
        /^package:/,
        'Install the development probe first',
      );
      adb('shell', 'am', 'force-stop', pkg);
      adb('shell', `run-as ${pkg} sh -c 'mkdir -p files && echo ${request} > files/replay.txt'`);
      adb('shell', 'am', 'start', '-n', pkg + '/android.app.NativeActivity');
    }
    const start = Date.now();
    for (;;) {
      await sleep(3000);
      if (Date.now() - start > 30 * 60_000) throw Error('No matching receipt within 30 minutes');
      let receipt;
      try {
        receipt = JSON.parse(await read('probe.json'));
      } catch {
        continue;
      }
      if (receipt.ticket !== ticket) continue;
      validateReceipt(receipt, { name, ticket, sha256 });
      break;
    }
    const report = JSON.parse(await read(name + '.json'));
    validateProbe(report, platform, name);
    await mkdir(out, { recursive: true });
    for (const suffix of ['-5', '']) {
      const frame = await read(name + suffix + '.rgba');
      assert.equal(frame.length, 640 * 400 * 4);
      await writeFile(join(out, name + suffix + '.rgba'), frame);
      await writeFile(join(out, name + suffix + '.png'), png(frame, 640, 400));
    }
    const { id: serial, ...hardware } = device;
    await writeFile(
      join(out, name + '.json'),
      JSON.stringify(
        { ...report, hardware, bundleSHA256: sha256, presentationVerified: false },
        null,
        2,
      ),
    );
    console.log(platform, hardware.model, name, report.median, 'ms CPU', out);
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  await main(process.argv.slice(2));
