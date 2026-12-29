// Run after building tide-js --release and target/tide3d-three. Both hosts
// consume the same bundle, fixed ticks and seeds. No readback of GPU poses.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { launch } from '../../../compare/browser.mjs';
import { bundleGame } from '../../native/game-bundle.mjs';

const out = resolve(process.env.TIDE_AUTONOMOUS_RESULTS || 'target/autonomous-check');
const viewport = { width: 640, height: 400 };
const sizes = [10_000, 100_000];
const scenarios = ['move', 'hold', 'reset'];
mkdirSync(out, { recursive: true });
const entry = join(out, 'scene.js');
writeFileSync(
  entry,
  `
import * as THREE from '@tide3d/three';
import { GpuFlow } from '@tide3d/engine';

const { count, mode } = globalThis.testFlow;
const renderer = new THREE.WebGLRenderer();
renderer.setSize(640, 400, false);
document.body.appendChild(renderer.domElement);
const scene = new THREE.Scene();
scene.background = new THREE.Color(0x0a1422);
const camera = new THREE.OrthographicCamera(-80, 80, 50, -50, 0.1, 200);
camera.up.set(0, 0, -1);
camera.position.set(0, 100, 0);
camera.lookAt(0, 0, 0);
const size = count === 10000 ? 0.75 : 0.25;
const mesh = new THREE.InstancedMesh(
  new THREE.BoxGeometry(size, size, size),
  new THREE.MeshBasicMaterial({ color: 0x5af0cd }),
  count,
);
scene.add(mesh);
const particles = new Float32Array(count * 4);
const columns = Math.ceil(Math.sqrt(count * 1.6));
const rows = Math.ceil(count / columns);
for (let i = 0; i < count; i++) {
  particles[4 * i] = (((i % columns) + 0.5) * 160) / columns - 80;
  particles[4 * i + 1] = ((Math.floor(i / columns) + 0.5) * 100) / rows - 50;
  particles[4 * i + 2] = (((i * 17) % 59) - 29) * 0.4;
  particles[4 * i + 3] = (((i * 11) % 23) - 11) * 0.5;
}
const flow = new GpuFlow({ bounds: [-80, -50, 80, 50], particles }).bind(mesh);
if (mode !== 'move') flow.seek(90);
const frames = (globalThis.__tideReplayProbe = []);
renderer.setAnimationLoop(() => {
  const i = frames.length;
  if (i === 6 && !globalThis.__native && !globalThis.resumeFlow) return;
  if (i >= 6) {
    if (mode === 'move') flow.step(3);
    else if (mode === 'reset' && i === 6) flow.restart();
    else flow.step(0);
  }
  renderer.renderRetained(scene, camera);
  const {
    instanceBytes,
    transferBytes,
    transferCalls,
    boundInstances,
    retainedScene,
    retainedTracking,
    adapter,
  } = renderer.info.tide;
  frames.push({
    tick: flow.tick,
    instanceBytes,
    transferBytes,
    transferCalls,
    boundInstances,
    retainedScene,
    retainedTracking,
    adapter,
  });
  if (i === 35) renderer.setAnimationLoop(null);
});
`,
);
const { bundle, buildId } = await bundleGame(entry);
const cases = sizes.flatMap((count) =>
  scenarios.map((mode) => ({ count, mode, name: mode + '-' + count })),
);
for (const { name, count, mode } of cases) {
  writeFileSync(
    join(out, name + '.js'),
    Buffer.concat([
      Buffer.from('globalThis.testFlow=' + JSON.stringify({ count, mode }) + ';\n'),
      bundle,
    ]),
  );
}
writeFileSync(join(out, 'manifest.json'), JSON.stringify({ cases }));
execFileSync(process.env.TIDE_JS_BIN || 'target/release/tide-js', [out], { stdio: 'inherit' });
const results = { buildId, viewport, hosts: {}, differingPixels: {} };
function check(host, count, shots) {
  const summary = {};
  for (const mode of scenarios) {
    const { frames } = shots[mode];
    assert.equal(frames.length, 36);
    assert.ok(frames[0].instanceBytes > 0, 'must initialize GPU seeds');
    frames.forEach((frame, i) => {
      const expected =
        mode === 'move' ? Math.max(0, i - 5) * 3 : mode === 'reset' && i >= 6 ? 0 : 90;
      assert.equal(frame.tick, expected, mode + ' frame ' + i);
      assert.equal(frame.boundInstances, count);
      if (i) {
        assert.equal(frame.retainedScene, true);
        assert.equal(frame.instanceBytes, 0, 'steady-state pose upload');
        if (host === 'webgpu') assert.ok(frame.transferBytes < 1024, 'unexpected bulk JS payload');
        else assert.equal(frame.transferBytes, 0, 'unexpected native array upload');
      }
    });
    summary[mode] = {
      seedBytes: frames[0].instanceBytes,
      steadyInstanceBytes: frames[1].instanceBytes,
      tracking: frames[1].retainedTracking,
      adapter: frames[1].adapter,
      transferBytes: frames[7].transferBytes,
      transferCalls: frames[7].transferCalls,
    };
  }
  const { move, hold, reset } = shots;
  const same = (a, b, label) => assert.ok(a.equals(b), host + ' ' + count + ' ' + label);
  same(hold.start, hold.end, 'frozen tick');
  same(hold.start, move.end, 'incremental tick vs direct seek');
  same(hold.start, reset.start, 'repeated rendering');
  same(move.start, reset.end, 'restart');
  assert.equal(move.start.length, 4 * viewport.width * viewport.height);
  let changed = 0;
  for (let i = 0; i < move.start.length; i += 4) {
    if (Math.abs(move.start[i + 1] - move.end[i + 1]) > 32) changed++;
  }
  assert.ok(changed > 2000, 'expected visible particle movement, got ' + changed);
  summary.changedPixels = changed;
  (results.hosts[host] ??= {})[count] = summary;
  console.log(host, count, changed, 'changed pixels');
}

const native = process.platform === 'darwin' ? 'macos' : process.platform;
const directory = join(out, 'results', native);
for (const count of sizes) {
  const shots = {};
  for (const mode of scenarios) {
    const path = join(directory, mode + '-' + count);
    const report = JSON.parse(readFileSync(path + '.json', 'utf8'));
    assert.equal(report.debug, false);
    shots[mode] = {
      start: readFileSync(path + '-5.rgba'),
      end: readFileSync(path + '.rgba'),
      frames: report.probe,
    };
  }
  check(native, count, shots);
}
const browser = await launch();
try {
  const files = {
    '/': ['text/html; charset=utf-8', readFileSync('tools/three/native/game.html')],
    '/backend.js': ['text/javascript', readFileSync('target/tide3d-three/backend.js')],
    '/backend_bg.wasm': ['application/wasm', readFileSync('target/tide3d-three/backend_bg.wasm')],
  };
  for (const count of sizes) {
    const shots = {};
    for (const mode of scenarios) {
      const name = mode + '-' + count;
      const page = await browser.newPage({ viewport });
      const errors = [];
      const fail = (e) => {
        errors.push(String(e));
        console.error(String(e).slice(0, 500));
      };
      page.on('pageerror', fail);
      page.on('console', (msg) => {
        if (msg.type() === 'error' || /validation error/i.test(msg.text())) fail(msg.text());
      });
      files['/game.js'] = ['text/javascript', readFileSync(join(out, name + '.js'))];
      await page.route('http://127.0.0.1/**', (r) => {
        const file = files[new URL(r.request().url()).pathname];
        return file
          ? r.fulfill({ contentType: file[0], body: file[1] })
          : r.fulfill({ status: 204 });
      });
      await page.goto('http://127.0.0.1/');
      const shot = async (n) => {
        await page.waitForFunction((n) => globalThis.__tideReplayProbe?.length === n, n, {
          timeout: 15000,
        });
        const png = await page.screenshot({ path: join(out, name + '-' + n + '.png') });
        const bytes = await page.evaluate(async (src) => {
          const image = new Image();
          image.src = 'data:image/png;base64,' + src;
          await image.decode();
          const canvas = document.createElement('canvas');
          canvas.width = image.width;
          canvas.height = image.height;
          const ctx = canvas.getContext('2d');
          ctx.drawImage(image, 0, 0);
          const data = ctx.getImageData(0, 0, image.width, image.height).data;
          const chunks = [];
          for (let i = 0; i < data.length; i += 16384)
            chunks.push(String.fromCharCode(...data.subarray(i, i + 16384)));
          return btoa(chunks.join(''));
        }, png.toString('base64'));
        return Buffer.from(bytes, 'base64');
      };
      const start = await shot(6);
      await page.evaluate(() => {
        globalThis.resumeFlow = true;
      });
      const end = await shot(36);
      const frames = await page.evaluate(() => globalThis.__tideReplayProbe);
      assert.deepEqual(errors, []);
      shots[mode] = { start, end, frames };
      await page.close();
    }
    check('webgpu', count, shots);
    // Different devices can round rasterization differently. Report cross-host
    // mismatches independently of the exact pause/restart checks per device.
    const pixels = (results.differingPixels[count] = {});
    for (const [frame, suffix] of [
      ['start', '-5'],
      ['end', ''],
    ]) {
      const a = readFileSync(join(directory, 'move-' + count + suffix + '.rgba'));
      const b = shots.move[frame];
      assert.equal(a.length, b.length);
      let mismatched = 0;
      for (let i = 0; i < a.length; i += 4)
        if (a.readUInt32LE(i) !== b.readUInt32LE(i)) mismatched++;
      pixels[frame] = mismatched;
    }
  }
} finally {
  await browser.close();
}
writeFileSync(join(out, 'report.json'), JSON.stringify(results, null, 2) + '\n');
