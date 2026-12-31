// Called by hallway-control.mjs --bench. Compare completed batches, not
// submission rates. No rAF, readbacks, pacing or per-frame IPC in the timer.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { readFileSync as read, writeFileSync as write } from 'node:fs';
import { join } from 'node:path';
import { png } from '../../compare/frame-metrics.mjs';
import { sha } from '../official/assets.mjs';
import { frameDiff } from './capture-run.mjs';
import { settings, orbit } from './hallway-scene.mjs';

const hosts = ['three', 'web', 'metal'];
const warmup = 24,
  frames = 120,
  limit = 2;
const { width, height } = settings;
const commands = [
  [warmup, warmup, 0, limit],
  [frames, frames, 0, limit],
];

// Called once for warm-up and once for the measured batch in the same page.
// Keep the validation and the screenshot of each endpoint outside the timer.
async function browserBatch({ count, limit }) {
  const { draw, completion, camera, adapter, materials } = globalThis.__hallwayBench;
  const pending = [];
  const starts = new Array(count);
  let checks = 0,
    peakTracked = 0;
  const start = performance.now();
  for (let i = 0; i < count; i++) {
    if (pending.length === limit) {
      await pending.shift();
      checks++;
    }
    starts[i] = performance.now() - start;
    draw();
    const done = completion();
    if (typeof done?.then !== 'function') throw Error('Missing GPU completion fence');
    pending.push(done);
    peakTracked = Math.max(peakTracked, pending.length);
  }
  await Promise.all(pending);
  const ms = performance.now() - start;
  return {
    adapter,
    starts,
    materials,
    ms,
    checks,
    peakTracked,
    eye: camera.position.toArray(),
    orientation: camera.quaternion.toArray(),
  };
}

async function measureWeb({ browser, openPage, image }, host, phase, game, tag) {
  const { page, errors } = await openPage(browser, host, phase, game);
  try {
    await page.waitForFunction(() => globalThis.__hallwayBench);
    const batches = [];
    for (const count of [warmup, frames]) {
      const batch = await page.evaluate(browserBatch, { count, limit });
      assert.equal(batch.checks, count - limit);
      assert.equal(batch.peakTracked, limit);
      assert.match(batch.adapter, /^WebGPU/);
      await page.evaluate(
        () => new Promise((res) => requestAnimationFrame(() => requestAnimationFrame(res))),
      );
      await page.screenshot({ path: image(host, count === warmup ? tag : tag + '-end') });
      assert.deepEqual(errors, []);
      batches.push(batch);
    }
    const [first, last] = batches;
    assert.deepEqual(first.eye, last.eye);
    assert.deepEqual(first.orientation, last.orientation);
    // Sample only the processes started by the isolated comparison browser.
    const session = await browser.newBrowserCDPSession();
    const { processInfo } = await session.send('SystemInfo.getProcessInfo');
    await session.detach();
    const pid = processInfo.filter((p) => p.type === 'renderer').map((p) => p.id);
    assert.ok(pid.length);
    const rss = execFileSync('ps', ['-o', 'rss=', '-p', pid.join(',')], { encoding: 'utf8' });
    last.maxRendererRssMiB = Math.max(...rss.trim().split(/\s+/).map(Number)) / 1024;
    return last;
  } finally {
    await page.close();
  }
}

function measureNative({ nativeHost, root, image, report }, path, tag) {
  const capture = join(root, tag + '.rgba');
  const env = { ...process.env };
  delete env.TIDE_FRAME_DIAGNOSTICS;
  delete env.TIDE_GPU_TIMESTAMPS;
  assert.equal(sha(read(nativeHost)), report.metalHost);
  const processRun = spawnSync(
    '/usr/bin/time',
    ['-l', nativeHost, path, String(width), String(height), capture],
    {
      input: commands.map((c) => JSON.stringify(c) + '\n').join(''),
      encoding: 'utf8',
      env,
    },
  );
  assert.equal(processRun.status, 0, processRun.stderr);
  const peakRssMiB =
    Number(processRun.stderr.match(/(\d+)\s+maximum resident set size/)[1]) / 1048576;
  const result = processRun.stdout;
  const [gpu, first, last] = result
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line));
  assert.equal(gpu.backend, 'Metal');
  assert.equal(gpu.debug, false);
  assert.equal(gpu.gpuTimestamps, false);
  for (const [batch, count] of [
    [first, warmup],
    [last, frames],
  ]) {
    assert.equal(batch.maxInFlight, limit);
    assert.equal(batch.peakTracked, limit);
    assert.equal(batch.groups.length, 1);
    assert.equal(batch.starts.length, count);
    assert.ok(batch.draws >= count);
    assert.equal(batch.trace.length, 0);
  }
  assert.equal(first.draws / warmup, last.draws / frames);
  write(image('metal', tag), png(read(capture), width, height));
  write(join(root, tag + '-native.jsonl'), result);
  return {
    adapter: gpu.adapter,
    ms: last.ms,
    starts: last.starts,
    peakRssMiB,
    peakTracked: last.peakTracked,
    draws: last.draws,
  };
}

const median = (values) => values.toSorted((a, b) => a - b)[Math.floor(values.length / 2)];
const summary = (ms) => ({
  ms,
  msPerFrame: ms / frames,
  completedFramesPerSecond: (frames * 1000) / ms,
});
export async function runBench(context) {
  const { browser, image, root, bundle, report } = context;
  assert.equal(orbit.period, frames);
  delete report.bloomComparison.raw;
  delete report.effects;
  const sysctl = (key) => execFileSync('sysctl', ['-n', key], { encoding: 'utf8' }).trim();
  report.hardware = {
    model: sysctl('machdep.cpu.brand_string'),
    memoryBytes: Number(sysctl('hw.memsize')),
    macOS: execFileSync('sw_vers', ['-productVersion'], { encoding: 'utf8' }).trim(),
  };
  report.protocol = {
    warmup,
    frames,
    maxInFlight: limit,
    commands,
    rounds: hosts.length,
    orbit,
    quality:
      '1280x800 single sample. All eight GLB PBR materials, four point lights, HDR environment, SSR, filtered GTAO, gain-matched Bloom, ACES. No temporal accumulation.',
    scope:
      'Unpaced, completed full frames including moving camera, host, CPU and queue waits through final drain. Headless Chrome canvas and offscreen Metal. Excludes setup, readback, screenshots and warm-up. No window, display cadence or GPU-only timing. This workload is not a peak throughput limit.',
    completion: {
      three: 'renderer.backend.device.queue.onSubmittedWorkDone()',
      web: 'captured connect(canvas) backend.completion()',
      metal: 'offscreen-throughput submission fences + final device.poll',
    },
    memory:
      'MiB outside the timer. Chrome largest renderer RSS after each orbit excludes the separate GPU process. Native process peak RSS from macOS time -l includes startup and readback. Different scopes, do not rank.',
    intervals:
      '119 frame start intervals per orbit, measured after the oldest fence. Full batch mean includes final drain. Intervals measure submission cadence, not individual GPU durations.',
    poses:
      'Each round rotates the same set of 120 camera samples by 40 frames. Pose checks use the last warm-up image. Browser end images repeat that pose after the full orbit.',
  };
  report.rounds = [];
  report.summary = {};
  for (let i = 0; i < hosts.length; i++) {
    const tag = 'pose-' + (i + 1);
    const phase = (i * frames) / hosts.length;
    const order = [...hosts.slice(i), ...hosts.slice(0, i)];
    const game = Buffer.concat([Buffer.from('globalThis.__hallwayPhase=' + phase + ';\n'), bundle]);
    const path = join(root, tag + '.js');
    write(path, game);
    const round = { phase, order, tideBundle: sha(game), results: {} };
    for (const host of order) {
      const data =
        host === 'metal'
          ? measureNative(context, path, tag)
          : await measureWeb(context, host, phase, game, tag);
      const { materials, eye, orientation, ...timing } = data;
      if (host !== 'metal') {
        report.materials ??= materials;
        assert.deepEqual(report.materials, materials);
        const view = { eye, orientation };
        report.views[tag] ??= view;
        assert.deepEqual(report.views[tag], view);
      }
      assert.ok(data.ms > 0);
      round.results[host] = { ...timing, ...summary(data.ms) };
      console.log(tag, host, round.results[host].completedFramesPerSecond.toFixed(2));
    }
    report.rounds.push(round);
    write(join(root, tag + '.json'), JSON.stringify(round, null, 2) + '\n');
  }
  report.model.triangles = report.materials.reduce((n, m) => n + m.triangles, 0);
  assert.equal(report.materials.length, 8);
  assert.equal(report.model.triangles, 53400);
  for (const host of hosts) {
    const ms = report.rounds.map((r) => r.results[host].ms);
    const timings = report.rounds.map((r) => r.results[host]);
    const intervals = timings
      .flatMap(({ starts }) => starts.slice(1).map((v, i) => v - starts[i]))
      .sort((a, b) => a - b);
    assert.equal(intervals.length, (frames - 1) * hosts.length);
    const percentile = (p) => intervals[Math.ceil(intervals.length * p) - 1];
    report.summary[host] = {
      ...summary(median(ms)),
      samplesMs: ms,
      startIntervalsMs: { p50: percentile(0.5), p95: percentile(0.95), p99: percentile(0.99) },
      rssMiB: timings.map((r) => r.peakRssMiB ?? r.maxRendererRssMiB),
    };
  }
  // Verify the motion, the two browser endpoints and the cross-renderer
  // images only once every host has completed all of its timed work.
  const page = await browser.newPage();
  const compare = (a, b) => frameDiff(page, a, b, width, height);
  for (const [tag, view] of Object.entries(report.views)) {
    const three = image('three', tag),
      web = image('web', tag),
      metal = image('metal', tag);
    view.threeToWeb = await compare(three, web);
    view.threeToMetal = await compare(three, metal);
    view.webToMetal = await compare(web, metal);
    for (const host of ['three', 'web']) {
      const loop = await compare(image(host, tag), image(host, tag + '-end'));
      view[host + 'Loop'] = loop;
      assert.equal(loop.pixelsOver2, 0, host + ' orbit endpoint mismatch');
    }
    if (tag !== 'pose-1') {
      view.motion = await compare(image('metal', 'pose-1'), metal);
      assert.ok(view.motion.pixelsOver2 > 10000);
    }
    console.log(tag, view.threeToWeb.mae, view.threeToMetal.mae, view.webToMetal.mae);
  }
  await page.close();
  console.log(report.summary);
}
