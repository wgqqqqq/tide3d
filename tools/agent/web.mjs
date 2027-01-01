import { execFileSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { launch } from '../compare/browser.mjs';

// No external requests or arbitrary paths. The same modules are used for
// interactive development and for the browser driven by Playwright.
export async function files(bundle, frameTape = false) {
  execFileSync(
    process.execPath,
    ['tools/three/build.mjs', ...(frameTape ? ['--frame-tape'] : [])],
    { stdio: ['ignore', 2, 2] },
  );
  return new Map([
    [
      '/',
      [
        'text/html',
        '<!doctype html><meta charset=utf-8><title>Tide3D</title><style>body{margin:0;background:#103450}canvas{display:block}</style>',
      ],
    ],
    ['/backend.js', ['text/javascript', await readFile('target/tide3d-three/backend.js')]],
    [
      '/backend_bg.wasm',
      ['application/wasm', await readFile('target/tide3d-three/backend_bg.wasm')],
    ],
    ['/bundle.js', ['text/javascript', bundle]],
  ]);
}

export async function boot(config) {
  const { default: init, connect, Simulation, decodeSample } = await import('/backend.js');
  await init();
  let backend, adapter;
  const probe = config?.queueProbe || config?.details;
  let submissions = 0;
  // Only the explicit probe records submission and completion boundaries.
  // Do not add a fence, change the in-flight depth or time ordinary frames.
  const timing = config?.queueProbe
    ? { firstSubmitMs: [], lastSubmitMs: [], callbackMs: [] }
    : null;
  let firstSubmit, lastSubmit;
  globalThis.__tideHost = {
    init() {},
    decodeSample,
    async connect(canvas) {
      const open = async () => {
        backend = await connect(canvas);
        if (config?.queueProbe === 'immediate') backend.group_passes = undefined;
        else if (config?.queueProbe) backend.defer_camera(config.queueProbe !== 'camera');
        if (config?.queueProbe === 'split') {
          // Isolate the canvas handoff on the same Wasm build. Keep grouping
          // filters but submit the accepted offscreen prefix before display.
          const draw = backend.target_draw.bind(backend);
          backend.target_draw = (id, w, h, commands, data) => {
            if (!id && backend.group_passes(false)) backend.group_passes(true);
            return draw(id, w, h, commands, data);
          };
        }
        return backend;
      };
      if (!(config?.paced || config?.trace || probe) || !globalThis.GPUAdapter) return open();
      // Read the device used for this canvas, without requesting a second adapter.
      const request = GPUAdapter.prototype.requestDevice;
      GPUAdapter.prototype.requestDevice = async function (...args) {
        const device = await request.apply(this, args);
        adapter = device.adapterInfo?.description || device.adapterInfo?.vendor;
        if (probe) {
          const queue = device.queue;
          const submit = queue.submit.bind(queue);
          queue.submit = (...args) => {
            if (timing) {
              lastSubmit = performance.now();
              firstSubmit ??= lastSubmit;
            }
            submissions++;
            return submit(...args);
          };
        }
        return device;
      };
      try {
        return await open();
      } finally {
        GPUAdapter.prototype.requestDevice = request;
      }
    },
    createSimulation: () => new Simulation(),
  };
  if (config?.assetDir) {
    const manifestRes = await fetch('/asset-manifest.json', { cache: 'no-store' });
    if (!manifestRes.ok) throw Error('Missing /asset-manifest.json: HTTP ' + manifestRes.status);
    const manifestText = await manifestRes.text();
    const manifest = JSON.parse(manifestText);
    const byId = new Map(manifest.entries.map((e) => [e.id, e]));
    const stats = Object.create(null);
    const rec = (id) => (stats[id] ??= { requests: 0, bytesRead: 0, failures: 0, lastError: null });
    globalThis.__tideAssetPack = {
      manifestJson: () => manifestText,
      statsJson: () => JSON.stringify(stats),
      async read(id) {
        const entry = byId.get(id);
        const r = rec(id);
        r.requests++;
        if (!entry) {
          const msg = 'TIDE_ASSET_UNKNOWN ' + id;
          r.failures++;
          r.lastError = msg;
          throw Error(msg);
        }
        const resp = await fetch('/' + entry.path, { cache: 'no-store' });
        if (!resp.ok) {
          const msg = `TIDE_ASSET_MISSING ${id}: HTTP ${resp.status}`;
          r.failures++;
          r.lastError = msg;
          throw Error(msg);
        }
        const bytes = new Uint8Array(await resp.arrayBuffer());
        if (bytes.byteLength !== entry.bytes) {
          const msg = `TIDE_ASSET_CORRUPT ${id}: size mismatch (${bytes.byteLength} !== ${entry.bytes})`;
          r.failures++;
          r.lastError = msg;
          throw Error(msg);
        }
        r.bytesRead += bytes.byteLength;
        r.lastError = null;
        return bytes;
      },
    };
  }
  if (config) globalThis.__tideConfig = config;
  await import('/bundle.js');
  if (!config) return;
  await globalThis.__tideReady;
  // The driver already finished a logic-only replay and installed no draw callbacks.
  if (config.headless) return globalThis.__tideReplayProbe;
  const tracing = config.paced || config.trace;
  const uploads = tracing && config.renderPhases ? [] : null;
  const cpu = [],
    queue = [],
    starts = [];
  // Keep queue completion promises in submission order. A later promise
  // covers every earlier pass. Always drain before snapshots and screenshots.
  const depth = config.maxInFlight;
  const pending = [];
  let player;
  const replayDraws = [],
    samples = [];
  if (config.frameTape) {
    const { Recording } = await import('/backend.js');
    const recorder = new Recording();
    for (let i = 0; i < config.frames; i++) {
      if (pending.length === 3) await pending.shift();
      globalThis.__tideDraw();
      recorder.cut();
      pending.push(backend.completion());
    }
    await Promise.all(pending);
    pending.length = 0;
    player = recorder.prepare(backend);
  }
  let checks = 0,
    peakTracked = 0,
    throttleMs = 0;
  const startSubmits = submissions;
  const origin = performance.now();
  for (let i = 0; i < Math.max(config.frames, 1); i++) {
    if (depth && pending.length === depth) {
      const check = performance.now();
      await pending.shift();
      throttleMs += performance.now() - check;
      checks++;
    }
    if (config.paced) await new Promise(requestAnimationFrame);
    if (timing) firstSubmit = lastSubmit = undefined;
    const before = performance.now();
    if (tracing || depth) starts.push(before);
    if (player) replayDraws.push(player.draw(backend));
    else globalThis.__tideDraw();
    cpu.push(performance.now() - before);
    if (timing && firstSubmit !== undefined) {
      timing.firstSubmitMs.push(firstSubmit - before);
      timing.lastSubmitMs.push(lastSubmit - before);
    }
    if (config.sampleFrames?.includes(i + 1)) {
      const canvas = document.querySelector('canvas');
      samples.push(canvas.toDataURL());
    }
    if (depth) {
      let completed = backend.completion();
      if (timing) {
        const submitted = lastSubmit;
        if (submitted !== undefined)
          completed = completed.then(() => timing.callbackMs.push(performance.now() - submitted));
      }
      pending.push(completed);
      peakTracked = Math.max(peakTracked, pending.length);
    } else {
      await backend.completion();
      queue.push(performance.now() - before);
    }
    if (uploads)
      uploads.push(backend.path() === 'Direct' ? Array.from(backend.frame_uploads()) : null);
  }
  const startDrain = performance.now();
  if (depth) await Promise.all(pending);
  const done = performance.now();
  globalThis.__tideFinish();
  const report = globalThis.__tideReplayProbe;
  Object.assign(report.profile, {
    cpuMs: cpu,
    ...(depth
      ? {
          pipeline: {
            maxInFlight: depth,
            peakTracked,
            checks,
            throttleMs,
            drainMs: done - startDrain,
            elapsedMs: done - origin,
          },
        }
      : { queueMs: queue }),
    ...(uploads && { frameUploads: uploads }),
    ...((tracing || depth) && { starts: starts.map((t) => t - starts[0]) }),
    backend: 'WebGPU',
    adapter: adapter || backend.adapter(),
  });
  if (player) {
    report.profile.draws = replayDraws;
    report.profile.replayTotals = Array.from(player.totals());
  }
  if (!player && config.details && backend.pass_stats)
    report.profile.passStats = Array.from(backend.pass_stats());
  if (timing) report.profile.queueTiming = timing;
  if (probe) report.profile.queueSubmits = submissions - startSubmits;
  if (config.sampleFrames) report.samples = samples;
  return report;
}

export async function web(bundle, config) {
  const assets = await files(bundle, config.frameTapeBuild);
  let assetAllowlist = null;
  if (config.assetDir) {
    const manifest = JSON.parse(await readFile(join(config.assetDir, 'asset-manifest.json'), 'utf8'));
    assetAllowlist = new Map([['/asset-manifest.json', 'asset-manifest.json']]);
    for (const entry of manifest.entries ?? []) {
      assetAllowlist.set('/' + entry.path, entry.path);
    }
  }
  const browser = await launch();
  try {
    const page = await browser.newPage({
      viewport: { width: 640, height: 400 },
      deviceScaleFactor: 1,
    });
    const origin = 'http://localhost';
    await page.route('**/*', async (route) => {
      const url = new URL(route.request().url());
      if (url.origin !== origin) return route.abort();
      const file = assets.get(url.pathname);
      if (file) return route.fulfill({ contentType: file[0], body: file[1] });
      const rel = assetAllowlist?.get(url.pathname);
      if (rel) {
        try {
          const body = await readFile(join(config.assetDir, rel));
          const contentType = rel.endsWith('.json')
            ? 'application/json'
            : rel.endsWith('.png')
              ? 'image/png'
              : rel.endsWith('.glb')
                ? 'model/gltf-binary'
                : 'application/octet-stream';
          return route.fulfill({ status: 200, contentType, body });
        } catch (error) {
          if (error.code === 'ENOENT') {
            return route.fulfill({ status: 404, contentType: 'text/plain', body: 'Not found' });
          }
          return route.fulfill({ status: 500, contentType: 'text/plain', body: String(error) });
        }
      }
      return route.abort();
    });
    await page.goto(origin + '/');
    const result = await page.evaluate(boot, config);
    if (config.sampleFrames)
      result.samples = result.samples.map((data) => Buffer.from(data.split(',')[1], 'base64'));
    if (config.capture) result.png = await page.screenshot();
    result.profile.browser = browser.version();
    return result;
  } finally {
    await browser.close();
  }
}
