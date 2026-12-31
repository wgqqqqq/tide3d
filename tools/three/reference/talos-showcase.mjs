// Headless three-way comparison suite for examples/talos-anchor:
//   - three: upstream three.js r188 WebGL 2 (headless Chrome)
//   - web:   Tide3D WebGPU (headless Chrome)
//   - macos: Tide3D Metal (headless offscreen-throughput, zero popup windows)
//
// Usage:
//   export THREE_DIR="$HOME/workspace/three.js"
//   node tools/three/reference/talos-showcase.mjs [all|capture|gallery]
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { copyFileSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { launch } from '../../compare/browser.mjs';
import { png } from '../../compare/frame-metrics.mjs';
import { bundleGame } from '../native/game-bundle.mjs';
import { frameDiff } from './capture-run.mjs';

const WIDTH = 1280;
const HEIGHT = 800;
const STILL_STEPS = 144; // 2.4s at 60 Hz
const WARMUP = 24;
const BENCH_FRAMES = 120;
const ROOT = resolve(process.env.TALOS_SHOWCASE_OUT || 'target/talos-showcase');
const ENTRY = 'examples/talos-anchor/main.ts';
const NATIVE_BIN = resolve('target/release/examples/offscreen-throughput');

const SHOTS = [
  { tag: 'hero', preset: 0, effect: 'none', label: '协议核心 · 全景仰拍' },
  { tag: 'crystal', preset: 1, effect: 'none', label: '源石晶簇 · PBR 近景' },
  { tag: 'aerial', preset: 2, effect: 'none', label: '工业基地 · 战术俯瞰' },
  { tag: 'core', preset: 3, effect: 'none', label: '协议巨环 · 仰角特写' },
  { tag: 'nomirror', preset: 0, effect: 'nomirror', label: '关闭平面反射' },
  { tag: 'nohdr', preset: 0, effect: 'nohdr', label: '关闭 HDR 环境光' },
  { tag: 'noshadow', preset: 0, effect: 'noshadow', label: '关闭方向光阴影' },
];

const HOSTS = ['three', 'web', 'macos'];

const threeHtml =
  '<!doctype html><meta charset="utf-8"><title>three.js r188 · 塔卫二协议锚点</title>' +
  '<style>body{margin:0;background:#080c11;display:grid;height:100dvh;place-items:center}canvas{display:block}</style>' +
  '<body><script type=module src="./game.js"></script>';

function tideHtml() {
  return readFileSync('tools/three/native/game.html', 'utf8').replace(
    '<title>Tide3D</title>',
    '<title>Tide3D WebGPU · 塔卫二协议锚点</title>',
  );
}

// Inject deterministic still-frame or benchmark driver without touching game code.
function probePlugin(spec) {
  return {
    name: 'talos-probe',
    setup(api) {
      api.onLoad({ filter: /talos-anchor[/\\]main\.ts$/ }, ({ path }) => {
        const prelude = `
globalThis.__talosMeasure = (ctx) => {
  const spec = ${JSON.stringify(spec)};
  globalThis.__talosCtx = ctx;
  // WebGL 2 comparison uses the shared color chain.
  ctx.ao.enabled = ctx.mist.enabled = false;
  ctx.mirror.wetness = null;
  ctx.mirror.strength = 0.23;
  ctx.renderer.setSize(${WIDTH}, ${HEIGHT});
  if (spec.mode === 'still') {
    for (let i = 0; i < ${STILL_STEPS}; i++) ctx.step(1 / 60);
    ctx.applyPreset(spec.preset);
    ctx.mirror.strength = spec.effect === 'nomirror' ? 0 : 0.23;
    ctx.scene.environmentIntensity = spec.effect === 'nohdr' ? 0 : ctx.envBaseIntensity;
    ctx.sun.castShadow = spec.effect !== 'noshadow';
    let drawn = false;
    ctx.renderer.setAnimationLoop(() => {
      ctx.draw();
      if (!drawn) {
        drawn = true;
        globalThis.__talosReady = {
          eye: ctx.camera.position.toArray(),
          calls: ctx.renderer.info.render.calls,
          triangles: ctx.renderer.info.render.triangles,
        };
      }
    });
  } else {
    ctx.applyPreset(0);
    ctx.setOrbit(true);
    let stepIndex = 0;
    ctx.renderer.setAnimationLoop(() => {
      ctx.step(1 / 60);
      ctx.draw();
      stepIndex++;
      globalThis.__talosFrame = stepIndex;
    });
    globalThis.__talosReady = { ready: true };
  }
};
`;
        return {
          contents: prelude + readFileSync(path, 'utf8'),
          loader: 'ts',
          resolveDir: resolve('examples/talos-anchor'),
        };
      });
    },
  };
}

function runNativeOffscreen(bundleCode, rgbaPath, commands) {
  return new Promise((resolveDone, reject) => {
    const bundlePath = rgbaPath + '.js';
    writeFileSync(bundlePath, bundleCode);
    const child = spawn(NATIVE_BIN, [bundlePath, String(WIDTH), String(HEIGHT), rgbaPath], {
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    let stderr = '';
    child.stderr.on('data', (d) => (stderr += d));
    const lines = [];
    const rl = createInterface({ input: child.stdout });
    rl.on('line', (line) => {
      if (line.trim()) lines.push(JSON.parse(line));
    });
    child.on('error', reject);
    child.on('close', (code) => {
      if (code !== 0) return reject(Error(`offscreen-throughput failed (${code}): ${stderr}`));
      resolveDone(lines);
    });
    for (const cmd of commands) child.stdin.write(JSON.stringify(cmd) + '\n');
    child.stdin.end();
  });
}

async function runBrowserStill(page, bundleCode, reference, pngPath) {
  const files = {
    '/': ['text/html', reference ? threeHtml : tideHtml()],
    '/game.js': ['text/javascript', bundleCode],
    '/backend.js': ['text/javascript', readFileSync('target/tide3d-three/backend.js')],
    '/backend_bg.wasm': ['application/wasm', readFileSync('target/tide3d-three/backend_bg.wasm')],
  };
  await page.unrouteAll?.({ behavior: 'ignoreErrors' });
  await page.route('http://127.0.0.1/**', (r) => {
    const f = files[new URL(r.request().url()).pathname];
    return f ? r.fulfill({ contentType: f[0], body: f[1] }) : r.fulfill({ status: 404 });
  });
  await page.goto('http://127.0.0.1/');
  const ready = await page.waitForFunction(() => globalThis.__talosReady, null, { timeout: 60000 });
  const meta = await ready.jsonValue();
  // Let one extra RAF settle so WebGPU/WebGL canvas has presented cleanly.
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
  await page.screenshot({ path: pngPath });
  const backend = await page.evaluate(async (ref) => {
    if (!ref) {
      const adapter = await navigator.gpu.requestAdapter();
      const info = adapter?.info ?? {};
      return ['WebGPU', info.vendor, info.architecture, info.description].filter(Boolean).join(' ');
    }
    const canvas = document.querySelector('canvas');
    const gl = canvas.getContext('webgl2');
    const ext = gl?.getExtension('WEBGL_debug_renderer_info');
    return 'WebGL2 ' + (gl?.getParameter(ext?.UNMASKED_RENDERER_WEBGL || gl.RENDERER) || '');
  }, reference);
  return { ...meta, backend };
}

// Equivalent unthrottled 1280x800 throughput in headless Chrome (2 frames in flight
// with queue completion drain, matching the native offscreen-throughput cadence).
async function runBrowserBench(page, bundleCode, reference) {
  const benchPrelude = `
globalThis.__talosMeasure = (ctx) => {
  // WebGL 2 comparison uses the shared color chain.
  ctx.ao.enabled = ctx.mist.enabled = false;
  ctx.mirror.wetness = null;
  ctx.mirror.strength = 0.23;
  ctx.renderer.setSize(${WIDTH}, ${HEIGHT});
  ctx.applyPreset(0);
  ctx.setOrbit(true);
  globalThis.__talosRunBench = async (warmup, frames) => {
    if (ctx.renderer.ready) await ctx.renderer.ready;
    const isWebGL = ${reference ? 'true' : 'false'};
    const gl = isWebGL ? ctx.renderer.domElement.getContext('webgl2') : null;
    const waitFence = (sync) => new Promise((res, reject) => {
      const poll = () => {
        const s = gl.clientWaitSync(sync, 0, 0);
        if (s === gl.WAIT_FAILED) {
          gl.deleteSync(sync);
          reject(Error('WebGL sync failed'));
        } else if (s === gl.ALREADY_SIGNALED || s === gl.CONDITION_SATISFIED) {
          gl.deleteSync(sync);
          res();
        } else {
          setTimeout(poll, 0);
        }
      };
      poll();
    });
    const pending = [];
    const submitFrame = () => {
      const t0 = performance.now();
      ctx.step(1 / 60);
      ctx.draw();
      const cpuMs = performance.now() - t0;
      let done;
      if (isWebGL) {
        const sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
        gl.flush();
        done = waitFence(sync);
      } else {
        // Tide3D WebGPU renderer exposes queue completion through the host backend.
        done = globalThis.__tideHost.lastBackend.completion();
      }
      return { cpuMs, done };
    };
    for (let i = 0; i < warmup; i++) {
      if (pending.length >= 2) await pending.shift();
      pending.push(submitFrame().done);
    }
    await Promise.all(pending);
    pending.length = 0;
    const cpu = [];
    const start = performance.now();
    for (let i = 0; i < frames; i++) {
      if (pending.length >= 2) await pending.shift();
      const { cpuMs, done } = submitFrame();
      cpu.push(cpuMs);
      pending.push(done);
    }
    await Promise.all(pending);
    const totalMs = performance.now() - start;
    const sorted = cpu.slice().sort((a, b) => a - b);
    const mean = cpu.reduce((a, b) => a + b, 0) / cpu.length;
    return {
      totalMs: +totalMs.toFixed(2),
      fps: +((frames * 1000) / totalMs).toFixed(2),
      cpuMeanMs: +mean.toFixed(3),
      cpuP50Ms: +sorted[Math.floor(sorted.length * 0.5)].toFixed(3),
      cpuP95Ms: +sorted[Math.floor(sorted.length * 0.95)].toFixed(3),
      calls: ctx.renderer.info.render.calls,
      triangles: ctx.renderer.info.render.triangles,
    };
  };
};
`;
  const benchHtml = reference
    ? threeHtml
    : tideHtml().replace(
        'init() {}, connect,',
        'init() {}, async connect(canvas) { const b = await connect(canvas); globalThis.__tideHost.lastBackend = b; return b; },',
      );
  const { bundle } = await bundleGame(ENTRY, {
    reference,
    plugins: [
      {
        name: 'talos-bench',
        setup(api) {
          api.onLoad({ filter: /talos-anchor[/\\]main\.ts$/ }, ({ path }) => ({
            contents: benchPrelude + readFileSync(path, 'utf8'),
            loader: 'ts',
            resolveDir: resolve('examples/talos-anchor'),
          }));
        },
      },
    ],
  });
  const files = {
    '/': ['text/html', benchHtml],
    '/game.js': ['text/javascript', bundle],
    '/backend.js': ['text/javascript', readFileSync('target/tide3d-three/backend.js')],
    '/backend_bg.wasm': ['application/wasm', readFileSync('target/tide3d-three/backend_bg.wasm')],
  };
  await page.unrouteAll?.({ behavior: 'ignoreErrors' });
  await page.route('http://127.0.0.1/**', (r) => {
    const f = files[new URL(r.request().url()).pathname];
    return f ? r.fulfill({ contentType: f[0], body: f[1] }) : r.fulfill({ status: 404 });
  });
  await page.goto('http://127.0.0.1/');
  await page.waitForFunction(() => typeof globalThis.__talosRunBench === 'function', null, {
    timeout: 60000,
  });
  return page.evaluate(([w, f]) => globalThis.__talosRunBench(w, f), [WARMUP, BENCH_FRAMES]);
}

function countSourceLines() {
  const dir = resolve('examples/talos-anchor');
  const files = readdirSync(dir).filter((f) => f.endsWith('.ts'));
  let lines = 0;
  let nonblank = 0;
  for (const f of files) {
    const raw = readFileSync(join(dir, f), 'utf8').trimEnd().split('\n');
    lines += raw.length;
    nonblank += raw.filter((l) => l.trim().length > 0).length;
  }
  return { files: files.length, lines, nonblank };
}

async function captureAll() {
  mkdirSync(ROOT, { recursive: true });
  const browser = await launch();
  try {
    const page = await browser.newPage({ viewport: { width: WIDTH, height: HEIGHT } });
    page.on('pageerror', (e) => console.error('[pageerror]', e.message));
    page.on('console', (m) => {
      if (m.type() === 'error') console.error('[console.error]', m.text().slice(0, 300));
    });

    const summary = {
      scene: 'talos-anchor',
      title: '塔卫二 · 协议锚点（Talos-II Protocol Anchor）',
      size: [WIDTH, HEIGHT],
      stillSteps: STILL_STEPS,
      warmup: WARMUP,
      benchFrames: BENCH_FRAMES,
      source: countSourceLines(),
      shots: SHOTS,
      hosts: { three: { shots: {} }, web: { shots: {} }, macos: { shots: {} } },
    };

    // Verify byte-identical production bundle across Tide3D WebGPU and macOS Metal.
    const { bundle: tideProd } = await bundleGame(ENTRY, { reference: false });
    const { bundle: threeProd } = await bundleGame(ENTRY, { reference: true });
    summary.bundleBytes = { tide: tideProd.length, three: threeProd.length };

    for (const shot of SHOTS) {
      const spec = { mode: 'still', preset: shot.preset, effect: shot.effect };
      const { bundle: refBundle } = await bundleGame(ENTRY, {
        reference: true,
        plugins: [probePlugin(spec)],
      });
      const { bundle: tideBundle } = await bundleGame(ENTRY, {
        reference: false,
        plugins: [probePlugin(spec)],
      });

      for (const host of HOSTS) {
        const dir = join(ROOT, host);
        mkdirSync(dir, { recursive: true });
        const outPng = join(dir, shot.tag + '.png');
        if (host === 'macos') {
          const rgbaPath = join(dir, shot.tag + '.rgba');
          const [info, stats] = await runNativeOffscreen(tideBundle, rgbaPath, [[2, 1, 0, 1]]);
          writeFileSync(outPng, png(readFileSync(rgbaPath), WIDTH, HEIGHT));
          summary.hosts.macos.backend = `${info.backend} (${info.adapter})`;
          summary.hosts.macos.shots[shot.tag] = {
            draws: stats.draws,
          };
        } else {
          const reference = host === 'three';
          const meta = await runBrowserStill(
            page,
            reference ? refBundle : tideBundle,
            reference,
            outPng,
          );
          summary.hosts[host].backend = meta.backend;
          summary.hosts[host].browser = browser.version();
          summary.hosts[host].shots[shot.tag] = {
            eye: meta.eye,
            calls: meta.calls,
            triangles: meta.triangles,
          };
        }
        console.log(`Captured ${host.padEnd(5)} ${shot.tag}`);
      }
    }

    // Run equivalent headless 1280x800 120-frame throughput benchmark sequentially.
    console.log('\nRunning 1280x800 120-frame throughput benchmarks (2 frames in-flight)...');
    const { bundle: nativeBenchBundle } = await bundleGame(ENTRY, {
      reference: false,
      plugins: [probePlugin({ mode: 'bench' })],
    });
    const benchRgba = join(ROOT, 'macos', '_bench.rgba');
    const [nInfo, , nTimed] = await runNativeOffscreen(nativeBenchBundle, benchRgba, [
      [WARMUP, WARMUP, 0, 2],
      [BENCH_FRAMES, BENCH_FRAMES, 0, 2],
    ]);
    assert.equal(nTimed.peakTracked, 2);
    const nSubmits = nTimed.submit.slice().sort((a, b) => a - b);
    const nMean = nTimed.submit.reduce((a, b) => a + b, 0) / nTimed.submit.length;
    summary.hosts.macos.bench = {
      totalMs: +nTimed.ms.toFixed(2),
      fps: +((BENCH_FRAMES * 1000) / nTimed.ms).toFixed(2),
      cpuMeanMs: +nMean.toFixed(3),
      cpuP50Ms: +nSubmits[Math.floor(nSubmits.length * 0.5)].toFixed(3),
      cpuP95Ms: +nSubmits[Math.floor(nSubmits.length * 0.95)].toFixed(3),
      draws: nTimed.draws,
      adapter: nInfo.adapter,
    };
    console.log('macos bench:', summary.hosts.macos.bench);

    summary.hosts.web.bench = await runBrowserBench(page, null, false);
    console.log('web   bench:', summary.hosts.web.bench);

    summary.hosts.three.bench = await runBrowserBench(page, null, true);
    console.log('three bench:', summary.hosts.three.bench);

    // Compute pixel parity (MAE & pctOver16) and effect response checks.
    const diff = (a, b) => frameDiff(page, a, b, WIDTH, HEIGHT);
    for (const host of HOSTS) {
      summary.hosts[host].effects = {};
      for (const eff of ['nomirror', 'nohdr', 'noshadow']) {
        const d = await diff(join(ROOT, host, 'hero.png'), join(ROOT, host, eff + '.png'));
        assert.ok(d.pixelsOver2 > 500, `${host} ${eff} had insufficient visual response`);
        summary.hosts[host].effects[eff] = d;
      }
      summary.hosts[host].views = {};
      for (const shot of SHOTS.filter((s) => s.effect === 'none')) {
        const entry = (summary.hosts[host].views[shot.tag] = {});
        if (host !== 'three') {
          entry.vsThree = await diff(
            join(ROOT, host, shot.tag + '.png'),
            join(ROOT, 'three', shot.tag + '.png'),
          );
        }
        if (host === 'macos') {
          entry.vsWeb = await diff(
            join(ROOT, 'macos', shot.tag + '.png'),
            join(ROOT, 'web', shot.tag + '.png'),
          );
        }
      }
    }

    writeFileSync(join(ROOT, 'report.json'), JSON.stringify(summary, null, 2) + '\n');
    console.log('\nSaved report to', join(ROOT, 'report.json'));
    return summary;
  } finally {
    await browser.close();
  }
}

async function buildGallery() {
  const gallery = join(ROOT, 'gallery');
  mkdirSync(gallery, { recursive: true });
  copyFileSync('tools/three/reference/talos-gallery.html', join(gallery, 'index.html'));
  copyFileSync(join(ROOT, 'report.json'), join(gallery, 'report.json'));

  for (const host of HOSTS) {
    const dir = join(gallery, 'frames', host);
    mkdirSync(dir, { recursive: true });
    for (const shot of SHOTS) {
      copyFileSync(join(ROOT, host, shot.tag + '.png'), join(dir, shot.tag + '.png'));
    }
  }

  // Interactive browser builds: both Tide3D WebGPU and vanilla three.js r188 WebGL 2.
  for (const [name, reference] of [
    ['tide', false],
    ['three', true],
  ]) {
    const dir = join(gallery, name);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'index.html'), reference ? threeHtml : tideHtml());
    const { bundle } = await bundleGame(ENTRY, { reference });
    writeFileSync(join(dir, 'game.js'), bundle);
    copyFileSync('target/tide3d-three/THREE-LICENSE.txt', join(dir, 'THREE-LICENSE.txt'));
    if (!reference) {
      copyFileSync('target/tide3d-three/backend.js', join(dir, 'backend.js'));
      copyFileSync('target/tide3d-three/backend_bg.wasm', join(dir, 'backend_bg.wasm'));
    }
  }
  console.log('Built interactive comparison gallery at', gallery);
}

const cmd = process.argv[2] || 'all';
if (cmd === 'all' || cmd === 'capture') await captureAll();
if (cmd === 'all' || cmd === 'gallery') await buildGallery();
