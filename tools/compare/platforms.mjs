// Run one host at a time. Build the comparison apps before running this command.
import { execFileSync } from 'node:child_process';
import { mkdir, readFile, writeFile, rm } from 'node:fs/promises';
import { setTimeout as sleep } from 'node:timers/promises';
import { resolve, join } from 'node:path';
import assert from 'node:assert/strict';
import { serve } from './serve.mjs';
import { launch } from './browser.mjs';
import { advanced } from './advanced.mjs';

const [, , host, id] = process.argv;
const complex = process.env.TIDE_COMPLEX === '1';
const names = complex ? ['sponza', 'actor_parade', 'world_stream'] : Object.keys(advanced);
const modes = complex ? ['auto'] : ['auto', 'direct', 'gpu'];
const rotation = Number(process.env.TIDE_SWEEP ?? 0);
assert([0, 1, 2].includes(rotation));
const order = [...modes.slice(rotation), ...modes.slice(0, rotation)];
const pkg = 'dev.tide3d.compare';
const targets = ['ios', 'android', 'web', 'macos'];
assert(targets.includes(host), 'Expected ios UDID, android emulator-PORT, web or macos');
const out = resolve(complex ? 'target/complex' : 'target/platforms', host);
await mkdir(out, { recursive: true });
const file = (name) => join(out, name);
const call = (bin, ...args) =>
  execFileSync(bin, args, {
    timeout: 120000,
    maxBuffer: 16 << 20,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
const ios = (...args) =>
  call('xcrun', 'simctl', ...args)
    .toString()
    .trim();
const adb = (...args) => call('adb', '-s', id, ...args);
const waitFor = async (read) => {
  const start = Date.now();
  do {
    const data = await read();
    if (data?.length) return data;
    await sleep(500);
  } while (Date.now() - start < 120000);
  throw Error('No benchmark result. Check the mobile app logs.');
};
function environment() {
  if (host === 'ios') {
    const get = (key) => ios('getenv', id, 'SIMULATOR_' + key);
    return get('DEVICE_NAME') + ' · iOS ' + get('RUNTIME_VERSION');
  }
  if (host === 'android') {
    const get = (key) => adb('shell', 'getprop', key).toString().trim();
    return (
      get('ro.product.model') +
      ' · Android ' +
      get('ro.build.version.release') +
      ' (API ' +
      get('ro.build.version.sdk') +
      ')'
    );
  }
  return 'macOS ' + call('sw_vers', '-productVersion').toString().trim();
}
async function mobile(name) {
  const result = name + '.json';
  let directory;
  if (host === 'ios') {
    assert(/^[a-f0-9-]{36}$/i.test(id), 'Supply one booted iOS simulator UDID');
    directory = join(ios('get_app_container', id, pkg, 'data'), 'Documents');
    await mkdir(directory, { recursive: true });
    await rm(join(directory, result), { force: true });
    await writeFile(join(directory, 'replay.txt'), name + ':' + rotation);
    await rm(file(name + '.log'), { force: true });
    console.log(
      ios('launch', '--terminate-running-process', '--stderr=' + file(name + '.log'), id, pkg),
    );
  } else {
    assert(/^emulator-\d+$/.test(id), 'Supply an Android emulator serial');
    adb('shell', 'am', 'force-stop', pkg);
    adb(
      'shell',
      `run-as ${pkg} sh -c 'mkdir -p files && rm -f files/${result} && echo ${name}:${rotation} > files/replay.txt'`,
    );
    adb('shell', 'am', 'start', '-n', pkg + '/android.app.NativeActivity');
  }
  const read = async (n) => {
    if (host === 'ios')
      return readFile(join(directory, n)).catch((e) => {
        if (e.code !== 'ENOENT') throw e;
      });
    const bytes = adb('exec-out', 'run-as', pkg, 'cat', 'files/' + n);
    if (bytes.length < 200 && bytes.toString().includes('No such file')) return;
    return bytes;
  };
  const data = await waitFor(() => read(result));
  const report = JSON.parse(data);
  assert.equal(report.name, name);
  assert.equal(report.rotation, rotation, 'Install the current comparison app first');
  await sleep(700);
  if (host === 'ios') ios('io', id, 'screenshot', file(name + '-screen.png'));
  else {
    assert(adb('shell', 'dumpsys window | grep mCurrentFocus').toString().includes(pkg));
    await writeFile(file(name + '-screen.png'), adb('exec-out', 'screencap', '-p'));
  }
  for (const mode of modes)
    for (const tick of [221, 90, 420]) {
      const n = `${name}-${mode}-${tick}.rgba`;
      const bytes = await read(n);
      assert.equal(bytes.length, 768 * 512 * 4);
      await writeFile(file(n), bytes);
    }
  await writeFile(file(result), JSON.stringify({ ...report, environment: environment() }));
  console.log(host, name, 'complete');
}

async function web() {
  const browser = await launch();
  const server = await serve(0, { sponza: complex });
  try {
    for (const name of names) {
      const page = await browser.newPage({
        viewport: { width: 768, height: 512 },
        deviceScaleFactor: 1,
      });
      const errors = [];
      page.on('pageerror', (e) => errors.push(e.message));
      page.on('console', (m) => {
        if (m.type() === 'error' || /validation error|device lost/i.test(m.text()))
          errors.push(m.text());
      });
      // Load the current release build without invalidating the existing live page.
      for (const asset of ['tide3d.js', 'tide3d_bg.wasm'])
        await page.route('**/' + asset, (route) =>
          route.fulfill({
            path: resolve('target/web', asset),
            contentType: asset.endsWith('js') ? 'text/javascript' : 'application/wasm',
          }),
        );
      await page.goto(server.url + 'sample.html');
      await page.exposeFunction('saveImage', async (mode, tick, encoded) => {
        assert(modes.includes(mode) && [90, 221, 420].includes(tick));
        const raw = Buffer.from(encoded, 'base64');
        assert.equal(raw.length, 768 * 512 * 4);
        await writeFile(file(name + '-' + mode + '-' + tick + '.rgba'), raw);
      });
      const report = await page.evaluate(
        async ({ name, order, rotation, complex }) => {
          if (!crossOriginIsolated) throw Error('Need isolated high-resolution timers');
          const { default: init, createComparison } = await import('./tide3d.js');
          await init();
          let device;
          const request = GPUAdapter.prototype.requestDevice;
          GPUAdapter.prototype.requestDevice = async function (...args) {
            device = await request.apply(this, args);
            GPUAdapter.prototype.requestDevice = request;
            return device;
          };
          const load = async (n) => new Uint8Array(await (await fetch(n + '.glb')).arrayBuffer());
          const scene = await createComparison(
            document.querySelector('canvas'),
            name,
            0,
            0,
            !complex || name === 'sponza' ? await load(name) : new Uint8Array(),
            name === 'instancing_scatter' ? await load('Flower') : new Uint8Array(),
          );
          const queue = device.queue;
          const width = complex ? 4 : 12;
          const passes = [];
          const adapter = device.adapterInfo.vendor + ' ' + device.adapterInfo.architecture;
          for (const mode of [...order, ...order.toReversed()]) {
            scene.offscreen(mode);
            let tick = complex ? 182 : 181;
            const batches = [],
              cpu = [];
            for (let b = 0; b < 10; b++) {
              const begin = performance.now();
              for (let i = 0; i < width; i++) {
                const start = performance.now();
                scene.frame(tick++, 1, 1, 0, 0);
                const elapsed = performance.now() - start;
                if (b >= 2) cpu.push(elapsed);
              }
              await queue.onSubmittedWorkDone();
              if (b >= 2) batches.push((performance.now() - begin) / width);
            }
            const [instances, draws, , driven, classified, dispatches] = scene.stats();
            passes.push({
              cpu,
              batches,
              instances,
              draws,
              mode,
              driven: !!driven,
              classified,
              dispatches,
              lastTick: tick - 1,
              path: scene.path(),
              details: complex ? JSON.parse(scene.details()) : null,
              visible: (await scene.visible()) ?? null,
            });
            if (passes.length <= order.length)
              for (const frame of [221, 90, 420]) {
                scene.frame(frame, 1, 1, 0, 0);
                const bytes = await scene.pixels();
                await window.saveImage(mode, frame, bytes.toBase64());
              }
          }
          return { passes, adapter, backend: 'WebGPU', name, rotation };
        },
        { name, order, rotation, complex },
      );
      assert.deepEqual(errors, []);
      await writeFile(
        file(name + '.json'),
        JSON.stringify({ ...report, chrome: browser.version(), environment: environment() }),
      );
      await page.close();
      console.log('web', name, 'complete');
    }
  } finally {
    server.close();
    await browser.close();
  }
}
if (host === 'web') await web();
else if (host === 'macos') {
  console.log(call('target/release/examples/compare_platforms').toString());
  const system = environment();
  for (const name of names) {
    const path = file(name + '.json');
    const report = JSON.parse(await readFile(path, 'utf8'));
    await writeFile(path, JSON.stringify({ ...report, environment: system }));
  }
} else for (const name of names) await mobile(name);
