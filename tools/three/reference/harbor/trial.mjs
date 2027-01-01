import { join, resolve } from 'node:path';
import { mkdir, readFile, writeFile, copyFile } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { bundleGame } from '../../native/game-bundle.mjs';
import { stageAssetPack } from '../../native/asset-pack.mjs';
import { serve } from '../../serve.mjs';
import { run } from '../../../agent/host.mjs';
import { launch } from '../../../compare/browser.mjs';
const here = import.meta.dirname;
export const entry = 'examples/tide-harbor/main.ts';

async function build(group, population) {
  const reference = group === 'A' || group === 'B';
  const preset = {
    name: 'shared-harbor',
    setup(api) {
      // Keep all 480 vehicles and orders. Change only the number of pedestrians
      // for the optional load ladder. The full workload uses the original file.
      if (population !== 10000) {
        api.onLoad({ filter: /\/tide-harbor\/world\.ts$/ }, async ({ path }) => {
          const text = await readFile(path, 'utf8');
          const marker = 'export const WALKER_COUNT = 9520;';
          if (text.split(marker).length !== 2) throw Error('Unexpected population source');
          return {
            contents: text.replace(marker, marker.replace('9520', population - 480)),
            loader: 'ts',
          };
        });
      }
      api.onResolve({ filter: /^\.\/dusk$/ }, ({ resolveDir }) => {
        if (resolveDir === resolve('examples/tide-harbor'))
          return { path: join(here, 'common.js') };
      });
      if (reference) {
        api.onResolve({ filter: /^\.\/stride$/ }, ({ resolveDir }) => {
          if (resolveDir === resolve('examples/tide-harbor'))
            return { path: join(here, 'gl-stride.js') };
        });
        api.onResolve({ filter: /^@tide3d\/engine\/kits$/ }, () => ({
          path: join(here, group === 'A' ? 'network.mjs' : 'wasm.mjs'),
        }));
      }
    },
  };
  return bundleGame(entry, {
    reference,
    plugins: [preset],
    before: ['tools/agent/seed.js'],
    after: [join(here, 'frames.js')],
  });
}

export async function setup(out, population = 10000) {
  const dir = join(out, 'site');
  await mkdir(dir, { recursive: true });
  execFileSync(process.execPath, ['tools/three/build.mjs'], { stdio: 'inherit' });
  const { manifest } = await stageAssetPack(entry, dir);
  for (const name of ['backend.js', 'backend_bg.wasm'])
    await copyFile(join('target/tide3d-three', name), join(dir, name));
  await writeFile(
    join(dir, 'index.html'),
    '<!doctype html><meta charset=utf-8><style>body{margin:0}</style><body>',
  );
  const ids = {};
  let native;
  for (const group of ['A', 'B', 'C']) {
    const { bundle, buildId, license } = await build(group, population);
    await writeFile(join(dir, group + '.js'), bundle);
    ids[group] = buildId;
    if (group === 'C') {
      ids.D = buildId;
      native = bundle;
      await writeFile(join(dir, 'THREE-LICENSE.txt'), license);
    }
  }
  const server = await serve(dir);
  return {
    ids,
    manifest,
    close: server.close,
    async measure(group, config) {
      if (group !== 'D') return browser(server.url, group, config);
      const r = await run({ bundle: native, host: 'macos', assetDir: dir, ...config });
      for (const key of ['cpuMs', 'queueMs']) r.profile[key] = r.profile[key].samples;
      return r;
    },
  };
}

async function browser(url, group, config) {
  const chrome = await launch();
  try {
    const page = await chrome.newPage({
      viewport: { width: 640, height: 400 },
      deviceScaleFactor: 1,
    });
    const errors = [];
    page.on('pageerror', (e) => errors.push(String(e)));
    page.on('console', (m) => {
      if (m.type() === 'error' || /validation error|device lost|shader error/i.test(m.text()))
        errors.push(m.text());
    });
    await page.goto(url);
    const r = await page.evaluate(benchmark, { group, config });
    if (errors.length) throw Error(errors.join('\n'));
    r.profile.browser = chrome.version();
    if (r.samples) r.samples = r.samples.map((p) => Buffer.from(p.split(',')[1], 'base64'));
    return r;
  } finally {
    await chrome.close();
  }
}

async function benchmark({ group, config }) {
  const { default: init, Simulation, connect, decodeSample } = await import('/backend.js');
  await init();
  let backend, deviceName;
  const services = { createDelivery: 0, createNetwork: 0 };
  for (const key of Object.keys(services)) {
    const original = Simulation.prototype[key];
    Simulation.prototype[key] = function (...args) {
      services[key]++;
      if (group === 'A') throw Error('Unexpected Rust simulation in A');
      return original.apply(this, args);
    };
  }
  globalThis.__tideHost = {
    init() {},
    decodeSample,
    createSimulation: () => new Simulation(),
    async connect(canvas) {
      const request = GPUAdapter.prototype.requestDevice;
      GPUAdapter.prototype.requestDevice = async function (...args) {
        const device = await request.apply(this, args);
        const info = device.adapterInfo ?? this.info;
        if (info?.isFallbackAdapter) throw Error('WebGPU software adapter');
        deviceName = info?.description || info?.vendor;
        return device;
      };
      try {
        return (backend = await connect(canvas));
      } finally {
        GPUAdapter.prototype.requestDevice = request;
      }
    },
  };
  const manifest = await (await fetch('/asset-manifest.json')).json();
  const stats = {};
  globalThis.__tideAssetPack = {
    manifest,
    stats: () => stats,
    async read(id) {
      const item = manifest.entries.find((e) => e.id === id);
      if (!item) throw Error('Missing ' + id);
      const data = new Uint8Array(await (await fetch('/' + item.path)).arrayBuffer());
      if (data.length !== item.bytes) throw Error('Bad asset ' + id);
      const row = (stats[id] ??= { requests: 0, bytesRead: 0 });
      row.requests++;
      row.bytesRead += data.byteLength;
      return data;
    },
  };
  globalThis.__tideConfig = config;
  await import('/' + group + '.js');
  await globalThis.__tideReady;
  const renderer = globalThis.__tideGame.renderer;
  const canvas = renderer.domElement;
  const gl = group === 'C' ? null : renderer.getContext();
  if (gl && !(gl instanceof WebGL2RenderingContext)) throw Error('WebGL2 required');
  if (!gl && !backend) throw Error('WebGPU required');
  const extension = gl?.getExtension('WEBGL_debug_renderer_info');
  const adapter = gl
    ? gl.getParameter(extension?.UNMASKED_RENDERER_WEBGL ?? gl.RENDERER)
    : deviceName || backend.adapter();
  if (/swiftshader|llvmpipe/i.test(adapter)) throw Error('Software rendering');
  const channel = new MessageChannel();
  // WebGL finish() may only flush Chrome's command buffer. A fence must
  // signal on a later event-loop turn before starting the next full frame.
  function completeGL(fence) {
    return new Promise((resolve, reject) => {
      channel.port1.onmessage = () => {
        const result = gl.clientWaitSync(fence, 0, 0);
        if (result === gl.TIMEOUT_EXPIRED) return channel.port2.postMessage(0);
        gl.deleteSync(fence);
        if (result === gl.WAIT_FAILED || gl.isContextLost())
          reject(Error('WebGL completion failed'));
        else resolve();
      };
      channel.port2.postMessage(0);
    });
  }
  const cpuMs = [],
    queueMs = [],
    samples = [];
  for (let i = 1; i <= config.frames; i++) {
    const before = performance.now();
    globalThis.__tideDraw();
    const fence = gl?.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
    gl?.flush();
    cpuMs.push(performance.now() - before);
    if (config.sampleFrames?.includes(i)) samples.push(canvas.toDataURL());
    await (gl ? completeGL(fence) : backend.completion());
    queueMs.push(performance.now() - before);
  }
  channel.port1.close();
  channel.port2.close();
  if (gl && gl.getError() !== gl.NO_ERROR) throw Error('WebGL error');
  globalThis.__tideFinish();
  const report = globalThis.__tideReplayProbe;
  Object.assign(report.profile, {
    backend: gl ? 'WebGL2' : 'WebGPU',
    adapter,
    services,
    cpuMs,
    queueMs,
    width: canvas.width,
    height: canvas.height,
  });
  report.samples = samples;
  return report;
}
