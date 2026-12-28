// Replay the three browser scenes on an explicitly selected Android emulator.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { setTimeout as sleep } from 'node:timers/promises';
import { launch } from './browser.mjs';
import { advanced } from './advanced.mjs';

const serial = process.argv[2];
assert(/^emulator-\d+$/.test(serial), 'Pass an emulator serial from adb devices');
const root = 'target/compare-results/',
  out = root + 'android/';
const ref = JSON.parse(await readFile(root + 'results.json', 'utf8'));
assert.equal(JSON.parse(await readFile('target/compare/manifest.json', 'utf8')).build, ref.build);
const pkg = 'dev.tide3d.compare';
const adb = (...args) =>
  execFileSync('adb', ['-s', serial, ...args], { maxBuffer: 16 << 20, timeout: 90000 });
const shell = (...args) =>
  adb('shell', ...args)
    .toString()
    .trim();
const start = () => shell('am', 'start', '-W', '-n', pkg + '/android.app.NativeActivity');
const pid = () => shell('pidof ' + pkg + ' || true');
const report = {
  build: ref.build,
  api: shell('getprop', 'ro.build.version.sdk'),
  pageBytes: Number(shell('getconf', 'PAGESIZE')),
  frames: [],
};
await mkdir(out, { recursive: true });
shell('am', 'force-stop', pkg);
start();
let processId;
for (let n = 0; n < 90 && !processId; n++) {
  await sleep(350);
  processId = pid();
}
assert(processId, 'Comparison app failed to start');
const log = () => adb('logcat', '-d', '--pid', processId, '-s', 'RustStdoutStderr').toString();
async function until(match) {
  for (let retry = 0; retry < 70; retry++) {
    const text = log();
    if (match(text)) return text;
    if (/panicked|Tide3D .*error/i.test(text)) throw Error(text);
    await sleep(300);
  }
  throw Error('Timed out waiting for Android frame\n' + log());
}
const first = await until((s) => s.includes('Tide3D presented'));
report.adapter = first.match(/Tide3D mobile \/ Vulkan \/ (.+?) \/ /)[1];
const [, width, height] = first.match(/Tide3D presented (\d+)x(\d+)/).map(Number);
report.window = [width, height];
assert(width > height, 'Expected landscape');
function tap(fraction) {
  assert(
    shell('dumpsys window | grep mCurrentFocus').includes(pkg + '/android.app.NativeActivity'),
    'Comparison window missing',
  );
  shell('input', 'tap', String(Math.round(fraction * width)), String(Math.round(height / 2)));
}

const browser = await launch();
try {
  const page = await browser.newPage();
  // Use the same sRGB byte decoding as the browser benchmark.
  for (const [index, name] of Object.keys(advanced).entries()) {
    const scene = ref.scenes[name];
    if (index) tap(0.8);
    for (const [i, { tick }] of scene.frames.entries()) {
      if (i) tap(0.2);
      const file = name + '-' + tick + '.rgba';
      const marker =
        'Tide3D captured ' + file + ' instances=' + scene.rs.instances + ' draws=' + scene.rs.draws;
      await until((s) => s.includes(marker));
      if (!i) {
        await sleep(650);
        await writeFile(out + name + '-screen.png', adb('exec-out', 'screencap', '-p'));
      }
      const raw = adb('exec-out', 'run-as', pkg, 'cat', 'files/' + file);
      assert.equal(raw.length, 768 * 512 * 4);
      const key = i ? name + '-' + tick : name;
      const [rs, js] = await Promise.all(
        ['rs', 'js'].map((side) => readFile(root + key + '-' + side + '.png', 'base64')),
      );
      const { image, ...diff } = await page.evaluate(
        async ({ rgba, rs, js }) => {
          const canvas = document.createElement('canvas');
          canvas.width = 768;
          canvas.height = 512;
          const ctx = canvas.getContext('2d', { willReadFrequently: true });
          const pixels = new Uint8ClampedArray(Uint8Array.fromBase64(rgba));
          ctx.putImageData(new ImageData(pixels, 768, 512), 0, 0);
          const image = canvas.toDataURL().split(',')[1];
          async function error(src) {
            const img = new Image();
            img.src = 'data:image/png;base64,' + src;
            await img.decode();
            ctx.drawImage(img, 0, 0);
            const data = ctx.getImageData(0, 0, 768, 512).data;
            let sum = 0;
            for (let i = 0; i < pixels.length; i++)
              if (i % 4 !== 3) sum += Math.abs(data[i] - pixels[i]);
            return +(sum / (3 * 768 * 512)).toFixed(6);
          }
          return { image, webgpuMAE: await error(rs), threeMAE: await error(js) };
        },
        { rgba: raw.toString('base64'), rs, js },
      );
      await writeFile(out + key + '.png', Buffer.from(image, 'base64'));
      const sample = { name, tick, ...diff };
      report.frames.push(sample);
      console.log(sample);
      assert(diff.webgpuMAE < 3, 'Android frame differs from Tide3D WebGPU');
    }
  }
  tap(0.5);
  await until((s) => s.includes('playing=true'));
  await sleep(1100);
  tap(0.5);
  const stopped = await until((s) => s.includes('playing=false'));
  assert.notEqual(Number(stopped.match(/playing=false tick=(\d+)/)[1]), 420);
  shell('input', 'keyevent', 'KEYCODE_HOME');
  await sleep(3000);
  start();
  await until((s) => s.split('Tide3D presented').length >= 3);
  assert.equal(processId, pid());
  report.sameProcessResume = true;
  tap(0.8);
  await until((s) => s.split('captured instancing_scatter-221.rgba').length >= 3);
  await writeFile(out + 'results.json', JSON.stringify(report, null, 2) + '\n');
  console.log('Verified playback, pause and resume on', report.adapter);
} finally {
  await browser.close();
}
