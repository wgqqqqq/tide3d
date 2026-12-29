// Compare the optional instance channel against the ordinary sync binding.
// The same game entry, art, SDK and binaries are used for both runs.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { launch } from '../../../compare/browser.mjs';
import { bundleGame } from '../../native/game-bundle.mjs';

const entry = resolve('examples/pocket-city/main.ts');
const cases = ['full', 'channel'];

// Replace only the input clock. A and B differ solely in availability of sync_channel.
const fixture = {
  name: 'city-channel-probe',
  setup(api) {
    api.onLoad({ filter: /[/\\]pocket-city[/\\]host\.ts$/ }, () => ({
      contents: `
        const host = globalThis.__tideHost;
        const open = host.connect;
        if (globalThis.__fullSync) host.connect = async canvas => {
          const backend = await open(canvas);
          backend.sync_channel = undefined;
          return backend;
        };
        export function connect(renderer, draw) {
          const frames = globalThis.__tideReplayProbe = [];
          renderer.setSize(innerWidth, innerHeight, false);
          const step = () => {
            const i = frames.length;
            const night = i >= 3 && i <= 5;
            const stats = draw({closed:false, night, zoom:false, reset:0}, i < 2 ? 0 : 1, innerWidth/innerHeight);
            const {transferBytes, instanceBytes, geometryBytes, path, instances} = renderer.info.tide;
            frames.push({stats, draws: renderer.info.render.calls, transferBytes, instanceBytes, geometryBytes, path, instances});
            if (!host.native && (i === 5 || i === 7)) {
              renderer.setAnimationLoop(null);
              globalThis.__resume = () => renderer.setAnimationLoop(step);
            }
          };
          renderer.setAnimationLoop(step);
        }
      `,
    }));
  },
};
const { bundle } = await bundleGame(entry, { plugins: [fixture] });

function compare([before, after]) {
  assert.ok(after.length >= 8);
  const stable = (frames) => frames.map(({ transferBytes, ...rest }) => rest);
  assert.deepEqual(stable(after), stable(before), 'simulation, draws and GPU bytes');
  assert.equal(after[1].instanceBytes, 0);
  assert.equal(after[0].transferBytes, before[0].transferBytes);
  const labels = [
    'setup',
    'idle',
    'motion',
    'night',
    'night-motion',
    'night-motion',
    'day',
    'motion',
  ];
  return labels.map((stage, i) => {
    const a = before[i],
      b = after[i],
      saved = a.transferBytes - b.transferBytes;
    if (i > 1) assert.ok(saved > 0, 'No channel saving in ' + stage + '. Rebuild host bindings.');
    return {
      stage,
      full: a.transferBytes,
      channel: b.transferBytes,
      saved,
      gpu: b.instanceBytes,
      draws: b.draws,
    };
  });
}

async function web() {
  const browser = await launch();
  try {
    const paths = {
      '/': ['text/html', await readFile('tools/three/native/game.html')],
      '/game.js': ['text/javascript', bundle],
      '/backend.js': ['text/javascript', await readFile('target/tide3d-three/backend.js')],
      '/backend_bg.wasm': [
        'application/wasm',
        await readFile('target/tide3d-three/backend_bg.wasm'),
      ],
    };
    const reports = [],
      captures = [];
    for (const [index, name] of cases.entries()) {
      const page = await browser.newPage({ viewport: { width: 800, height: 520 } });
      page.on('pageerror', (error) => console.error(error));
      await page.route('http://127.0.0.1/**', (route) => {
        const [contentType, body] = paths[new URL(route.request().url()).pathname] ?? [];
        return body ? route.fulfill({ contentType, body }) : route.abort();
      });
      await page.addInitScript((full) => {
        globalThis.__fullSync = full;
      }, name === 'full');
      await page.goto('http://127.0.0.1/');
      for (const frame of [6, 8]) {
        await page.waitForFunction((n) => globalThis.__tideReplayProbe?.length === n, frame);
        const image = await page.screenshot();
        if (index)
          assert.ok(image.equals(captures[frame]), 'WebGPU capture mismatch on frame ' + frame);
        else captures[frame] = image;
        if (frame === 6) await page.evaluate(() => globalThis.__resume());
      }
      reports.push(await page.evaluate(() => globalThis.__tideReplayProbe));
      await page.close();
    }
    assert.ok(!captures[6].equals(captures[8]), 'Expected distinct WebGPU night and day frames');
    return {
      version: browser.version(),
      size: [800, 520],
      frames: reports[0].length,
      rows: compare(reports),
    };
  } finally {
    await browser.close();
  }
}

async function native() {
  const dir = await mkdtemp(join(tmpdir(), 'tide-city-channels-'));
  try {
    await writeFile(
      join(dir, 'manifest.json'),
      JSON.stringify({ cases: cases.map((name) => ({ name })) }),
    );
    await writeFile(
      join(dir, 'full.js'),
      Buffer.concat([Buffer.from('globalThis.__fullSync=true;'), bundle]),
    );
    await writeFile(join(dir, 'channel.js'), bundle);
    execFileSync(process.env.TIDE_JS_BIN || resolve('target/release/tide-js'), [dir]);
    const platform = { darwin: 'macos', win32: 'windows' }[process.platform] ?? process.platform;
    const out = join(dir, 'results', platform);
    const captures = [];
    for (const suffix of ['-5.rgba', '.rgba']) {
      const [a, b] = await Promise.all(cases.map((n) => readFile(join(out, n + suffix))));
      assert.ok(a.equals(b), 'Native capture mismatch on ' + suffix);
      captures.push(a);
    }
    assert.ok(!captures[0].equals(captures[1]), 'Expected distinct native night and day frames');
    const reports = await Promise.all(
      cases.map(async (name) => JSON.parse(await readFile(join(out, name + '.json'), 'utf8'))),
    );
    const { backend, adapter, frames, width, height } = reports[0];
    return {
      backend,
      adapter,
      size: [width, height],
      frames,
      rows: compare(reports.map((r) => r.probe)),
    };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

const result = { web: await web() };
if (process.argv.includes('--native')) result.native = await native();
console.log(JSON.stringify(result, null, 2));
