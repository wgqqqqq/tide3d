// Each timed pass has its own browser context and imports just one runtime.
import { serve } from './serve.mjs';
import { readFile, writeFile, mkdir, copyFile } from 'node:fs/promises';
import assert from 'node:assert/strict';
import { arch, platform } from 'node:os';

import { launch } from './browser.mjs';
const root = 'target/compare/',
  out = 'target/compare-results/';
const manifest = JSON.parse(await readFile(root + 'manifest.json', 'utf8'));
const viewport = { width: 768, height: 512 };
const warmup = 24,
  count = 90;
// Camera times are deterministic. The primary capture is also used in the UI.
const contracts = {
  geometry_cube: [1, 1, [78]],
  instancing_dynamic: [10000, 1, [228]],
  instancing_raycast: [1000, 1, [240]],
  instancing_scatter: [4001, 3, [221, 90, 420]],
  performance_renderbundle: [4010, 15, [221, 90, 420]],
  lights_dynamic: [104, 8, [221, 90, 420]],
};
const errors = [];
const browser = await launch();
const host = await serve();
const report = {
  build: manifest.build,
  revision: manifest.revision,
  three: manifest.three,
  chrome: browser.version(),
  os: platform() + ' ' + arch(),
  viewport,
  warmup,
  count,
  passes: 2,
  batchFrames: 12,
  batchesPerPass: 6,
  scenes: {},
};
const percentile = (values, q) =>
  +values.toSorted((a, b) => a - b)[Math.ceil(q * values.length) - 1].toFixed(3);
const summary = (runs) => {
  const raf = runs.flatMap((r) => r.intervals),
    cpu = runs.flatMap((r) => r.cpu);
  return {
    fps: +((1000 * raf.length) / raf.reduce((x, y) => x + y)).toFixed(2),
    rafP50: percentile(raf, 0.5),
    rafP95: percentile(raf, 0.95),
    submitP50: percentile(cpu, 0.5),
    submitP95: percentile(cpu, 0.95),
    batchP50: runs[0].batches.length
      ? percentile(
          runs.flatMap((r) => r.batches),
          0.5,
        )
      : null,
    batchP95: runs[0].batches.length
      ? percentile(
          runs.flatMap((r) => r.batches),
          0.95,
        )
      : null,
    firstDraws: runs[0].firstDraws,
    heapBytes: Math.max(...runs.map((r) => r.memory.usedSize)),
    backingBytes: Math.max(...runs.map((r) => r.memory.backingStorageSize)),
    ...runs[0].stats,
  };
};

async function measure(name, engine, pass) {
  const page = await browser.newPage({ viewport, deviceScaleFactor: 1 });
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('console', (m) => {
    if (m.type() === 'error' || /validation error|device lost/i.test(m.text()))
      errors.push(m.text());
  });
  const cdp = await page.context().newCDPSession(page);
  try {
    await page.goto(host.url + 'sample.html');
    const run = await page.evaluate(
      async ({ name, engine, warmup, count, sameBackend, batchFrames, batchCount }) => {
        if (!crossOriginIsolated)
          throw Error('Cross-origin isolation required for high-resolution timings');
        let queue;
        // Capture the actual device once at setup, never intercept the timed draws.
        if (sameBackend) {
          const request = GPUAdapter.prototype.requestDevice;
          GPUAdapter.prototype.requestDevice = async function (...args) {
            const device = await request.apply(this, args);
            queue = device.queue;
            GPUAdapter.prototype.requestDevice = request;
            return device;
          };
        }
        const { openScene, input } = await import('./host.js');
        const canvas = document.querySelector('canvas');
        const scene = await openScene(canvas, name, engine);
        const frame = () => new Promise((resolve) => requestAnimationFrame(resolve));
        const ids = [],
          cpu = [],
          intervals = [];
        let tick = 181,
          stats,
          firstDraws;
        for (let i = 0; i < warmup; i++, tick++) {
          await frame();
          scene.frame(...input(name, tick));
          if (i === 0) firstDraws = scene.stats().draws;
        }
        let prev = await frame();
        for (let i = 0; i < count; i++, tick++) {
          const args = input(name, tick);
          const start = performance.now();
          const id = scene.frame(...args);
          cpu.push(performance.now() - start);
          // three.js resets WebGPU statistics at the beginning of the next RAF.
          if (i === count - 1) stats = scene.stats();
          ids.push(id);
          const now = await frame();
          intervals.push(now - prev);
          prev = now;
        }
        const batches = [];
        // Throughput on the two WebGPU pairs only. Include CPU + submission
        // and GPU completion, exclude presentation pacing. A batch is not FPS.
        if (sameBackend) {
          if (!queue) throw Error('Expected WebGPU queue');
          await queue.onSubmittedWorkDone();
          for (let b = 0; b < batchCount; b++) {
            const before = performance.now();
            for (let j = 0; j < batchFrames; j++, tick++) scene.frame(...input(name, tick));
            await queue.onSubmittedWorkDone();
            batches.push((performance.now() - before) / batchFrames);
          }
        }
        window.renderAt = (tick) => scene.frame(...input(name, tick));
        return { ids, cpu, intervals, stats, batches, firstDraws };
      },
      {
        name,
        engine,
        warmup,
        count,
        sameBackend: manifest.scenes[name].backend === 'WebGPU',
        batchFrames: report.batchFrames,
        batchCount: report.batchesPerPass,
      },
    );
    await cdp.send('HeapProfiler.collectGarbage');
    run.memory = await cdp.send('Runtime.getHeapUsage');
    assert(Number.isFinite(run.memory.backingStorageSize));
    const [, draws, ticks] = contracts[name];
    if (engine === 'rs' || manifest.scenes[name].backend === 'WebGL 2')
      assert.equal(run.stats.draws, draws);
    else {
      assert.equal(run.stats.backend, 'WebGPU');
      assert(run.firstDraws > 0);
    }
    assert(run.intervals.every((x) => x > 0));
    if (engine === 'rs') {
      // Small draws can stay direct. Keep the large and small Auto fixtures explicit.
      if (name === 'instancing_dynamic') assert.equal(run.stats.driven, 1);
      if (name === 'geometry_cube') assert.equal(run.stats.driven, 0);
    }
    if (pass === 0) {
      for (const tick of ticks) {
        run.checkId = await page.evaluate((t) => window.renderAt(t), tick);
        const label = tick === ticks[0] ? name : name + '-' + tick;
        await page.screenshot({ path: out + label + '-' + engine + '.png' });
      }
      if (!report.webgl && engine === 'js' && manifest.scenes[name].backend === 'WebGL 2') {
        report.webgl = await page.evaluate(() => {
          const gl = document.querySelector('canvas').getContext('webgl2');
          return { samples: gl.getParameter(gl.SAMPLES), version: gl.getParameter(gl.VERSION) };
        });
      }
      if (!report.adapter && engine === 'rs') {
        report.adapter = await page.evaluate(async () => {
          const { info } = await navigator.gpu.requestAdapter();
          return {
            vendor: info.vendor,
            architecture: info.architecture,
            fallback: info.isFallbackAdapter,
          };
        });
      }
    }
    assert.deepEqual(errors, []);
    return run;
  } finally {
    await page.close();
  }
}

async function visual(name) {
  const encoded = await Promise.all(
    ['js', 'rs'].map((k) => readFile(out + name + '-' + k + '.png', 'base64')),
  );
  const page = await browser.newPage({ viewport });
  try {
    const { image, ...stats } = await page.evaluate(async (imgs) => {
      const c = document.createElement('canvas');
      c.width = 768;
      c.height = 512;
      const ctx = c.getContext('2d', { willReadFrequently: true });
      const [a, b] = await Promise.all(
        imgs.map(async (src) => {
          const img = new Image();
          img.src = 'data:image/png;base64,' + src;
          await img.decode();
          ctx.drawImage(img, 0, 0);
          return ctx.getImageData(0, 0, c.width, c.height).data;
        }),
      );
      let sum = 0,
        large = 0,
        nonblack = 0;
      const diff = ctx.createImageData(c.width, c.height);
      for (let i = 0; i < a.length; i += 4) {
        let peak = 0;
        if (a[i] + a[i + 1] + a[i + 2] > 32) nonblack++;
        for (let j = i; j < i + 3; j++) {
          const err = Math.abs(a[j] - b[j]);
          sum += err;
          peak = Math.max(peak, err);
          diff.data[j] = err * 4;
        }
        diff.data[i + 3] = 255;
        if (peak > 16) large++;
      }
      ctx.putImageData(diff, 0, 0);
      const pixels = a.length / 4;
      return {
        mae: +(sum / (3 * pixels)).toFixed(3),
        over16: +((100 * large) / pixels).toFixed(3),
        nonblack,
        image: c.toDataURL().split(',')[1],
      };
    }, encoded);
    await writeFile(out + name + '-diff.png', Buffer.from(image, 'base64'));
    assert(stats.nonblack > 10000, 'Blank reference render');
    return stats;
  } finally {
    await page.close();
  }
}

try {
  await mkdir(out, { recursive: true });
  for (const [name, loc] of Object.entries(manifest.scenes)) {
    const runs = { js: [], rs: [] };
    for (let pass = 0; pass < 2; pass++) {
      for (const engine of pass === 0 ? ['js', 'rs'] : ['rs', 'js']) {
        const run = await measure(name, engine, pass);
        runs[engine].push(run);
        console.log(name, engine, pass, summary([run]));
      }
    }
    await writeFile(out + name + '.json', JSON.stringify(runs, null, 2));
    const entry = { js: summary(runs.js), rs: summary(runs.rs), visual: await visual(name), loc };
    const [instances, , ticks] = contracts[name];
    entry.frames = [{ tick: ticks[0], ...entry.visual }];
    for (const tick of ticks.slice(1))
      entry.frames.push({ tick, ...(await visual(name + '-' + tick)) });
    console.log(name, entry.frames);
    assert.equal(entry.js.instances, entry.rs.instances);
    assert.equal(entry.js.instances, instances);
    if (name === 'instancing_raycast') {
      assert.equal(runs.js[0].checkId, 0);
      assert.equal(runs.rs[0].checkId, 0);
      for (const k of [0, 1]) assert.deepEqual(runs.rs[k].ids, runs.js[k].ids);
      entry.distinctHits = new Set(runs.js[0].ids.filter((i) => i >= 0)).size;
      assert(entry.distinctHits > 10);
    }
    const thresholds = {
      geometry_cube: 4,
      instancing_dynamic: 30,
      instancing_raycast: 3,
      instancing_scatter: 6,
      performance_renderbundle: 4,
      lights_dynamic: 5,
    };
    for (const v of entry.frames) {
      assert(v.mae < thresholds[name], name + ' visual regression on frame ' + v.tick);
      if (ticks.length > 1) assert(v.over16 < 22, name + ' pixel regression on frame ' + v.tick);
    }
    report.scenes[name] = entry;
  }
  assert.deepEqual(errors, []);
  const data = JSON.stringify(report, null, 2) + '\n';
  await writeFile(out + 'results.json', data);
  for (const name of Object.keys(report.scenes)) {
    for (const suffix of ['js', 'rs', 'diff']) {
      const file = name + '-' + suffix + '.png';
      await copyFile(out + file, root + file);
    }
  }
  await writeFile(root + 'results.json', data);
  console.log('Results and comparison frames in ' + out);
} finally {
  await browser.close();
  host.close();
}
