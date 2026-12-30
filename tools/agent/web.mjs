import { execFileSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { launch } from '../compare/browser.mjs';

// No external requests or arbitrary paths. The same modules are used for
// interactive development and for the browser driven by Playwright.
export async function files(bundle) {
  execFileSync(process.execPath, ['tools/three/build.mjs'], { stdio: ['ignore', 2, 2] });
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
  globalThis.__tideHost = {
    init() {},
    decodeSample,
    async connect(canvas) {
      if (!(config?.paced || config?.trace) || !globalThis.GPUAdapter)
        return (backend = await connect(canvas));
      // Read the device used for this canvas, without requesting a second adapter.
      const request = GPUAdapter.prototype.requestDevice;
      GPUAdapter.prototype.requestDevice = async function (...args) {
        const device = await request.apply(this, args);
        adapter = device.adapterInfo?.description || device.adapterInfo?.vendor;
        return device;
      };
      try {
        return (backend = await connect(canvas));
      } finally {
        GPUAdapter.prototype.requestDevice = request;
      }
    },
    createSimulation: () => new Simulation(),
  };
  if (config) globalThis.__tideConfig = config;
  await import('/bundle.js');
  if (!config) return;
  await globalThis.__tideReady;
  const tracing = config.paced || config.trace;
  const uploads = tracing && config.renderPhases ? [] : null;
  const cpu = [],
    queue = [],
    starts = [];
  // Keep queue completion promises in submission order. A later promise
  // covers every earlier pass. Always drain before snapshots and screenshots.
  const depth = config.maxInFlight;
  const pending = [];
  let checks = 0,
    peakTracked = 0,
    throttleMs = 0;
  const origin = performance.now();
  for (let i = 0; i < Math.max(config.frames, 1); i++) {
    if (depth && pending.length === depth) {
      const check = performance.now();
      await pending.shift();
      throttleMs += performance.now() - check;
      checks++;
    }
    if (config.paced) await new Promise(requestAnimationFrame);
    const before = performance.now();
    if (tracing || depth) starts.push(before);
    globalThis.__tideDraw();
    cpu.push(performance.now() - before);
    if (depth) {
      pending.push(backend.completion());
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
  return report;
}

export async function web(bundle, config) {
  const assets = await files(bundle);
  const browser = await launch();
  try {
    const page = await browser.newPage({
      viewport: { width: 640, height: 400 },
      deviceScaleFactor: 1,
    });
    const origin = 'http://localhost';
    await page.route('**/*', (route) => {
      const url = new URL(route.request().url());
      const file = url.origin === origin && assets.get(url.pathname);
      return file ? route.fulfill({ contentType: file[0], body: file[1] }) : route.abort();
    });
    await page.goto(origin + '/');
    const result = await page.evaluate(boot, config);
    if (config.capture) result.png = await page.screenshot();
    result.profile.browser = browser.version();
    return result;
  } finally {
    await browser.close();
  }
}
