// A paced, single-outstanding-frame workload using the same trusted bundle,
// input validation, renderer and offscreen hosts as the Agent CLI.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { arch, cpus, release } from 'node:os';
import { join } from 'node:path';
import { difference } from '../compare/frame-metrics.mjs';
import { launch } from '../compare/browser.mjs';
import { hash, load } from './archive.mjs';
import { execute } from './cli.mjs';
import * as runtime from './host.mjs';
import { pixels } from './pixels.mjs';

const revision = () => execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
const hz = 60;
const longMs = 25;
const round = (n) => +n.toFixed(4);

function stats(samples) {
  if (!samples?.length || samples.includes(null)) return null;
  const sorted = samples.toSorted((a, b) => a - b);
  const n = sorted.length;
  return {
    mean: round(samples.reduce((a, b) => a + b, 0) / n),
    median: round((sorted[(n - 1) >> 1] + sorted[n >> 1]) / 2),
    p95: round(sorted[Math.ceil(0.95 * n) - 1]),
    p99: round(sorted[Math.ceil(0.99 * n) - 1]),
    max: round(sorted.at(-1)),
  };
}

export function measure(profile, ticks) {
  const { frames, steppedFrames, starts, stepMs, draws, triangles, submitMs, callbackMs } = profile;
  const cpu = profile.cpuMs?.samples,
    full = profile.queueMs?.samples;
  assert.equal(frames, ticks);
  assert.equal(steppedFrames, ticks);
  for (const [key, xs] of Object.entries({ starts, stepMs, draws, triangles, cpu, full })) {
    assert.equal(xs?.length, ticks, key);
    assert(
      xs.every((v) => Number.isFinite(v) && v >= 0),
      key,
    );
  }
  assert(
    draws.every((n) => Number.isInteger(n) && n > 0),
    'Missing draw calls',
  );
  assert(
    triangles.every((n) => Number.isInteger(n) && n > 0),
    'Missing geometry',
  );
  assert(Math.abs(profile.logicMs - stepMs.reduce((a, b) => a + b)) < 1e-5);
  if (profile.backend === 'Metal') {
    for (const xs of [submitMs, callbackMs]) {
      assert.equal(xs?.length, ticks);
      assert(xs.every((v, i) => v >= 0 && v <= cpu[i]));
    }
  }
  const wait = full.map((v, i) => {
    assert(v >= cpu[i] && cpu[i] >= stepMs[i], 'Invalid frame timing');
    return v - cpu[i];
  });
  // Interval i ends at the start of tick i+2. Its work belongs to tick i+1.
  const gaps = starts.slice(1).map((t, i) => t - starts[i]);
  const idle = gaps.map((v, i) => {
    assert(v + 1e-6 >= full[i], 'Unexpected overlapping frames');
    return Math.max(0, v - full[i]);
  });
  const long = gaps.flatMap((v, i) =>
    v > longMs
      ? [
          {
            tick: i + 1,
            intervalMs: round(v),
            logicMs: round(stepMs[i]),
            cpuMs: round(cpu[i]),
            submitMs: submitMs ? round(submitMs[i]) : null,
            waitMs: round(wait[i]),
            fullMs: round(full[i]),
            afterCompletionMs: round(idle[i]),
          },
        ]
      : [],
  );
  const elapsed = starts.at(-1) - starts[0] + full.at(-1);
  const history = profile.rasterPipelineCreations;
  let pipelines;
  if (history?.some((value) => value != null)) {
    for (const series of [history, profile.rasterPipelineCount]) {
      assert.equal(series?.length, ticks);
      assert(series.every((n) => Number.isSafeInteger(n) && n >= 0));
    }
    pipelines = {
      prewarm: profile.prewarm ?? null,
      firstCreations: history[0],
      laterCreations: history.slice(1).reduce((sum, n) => sum + n, 0),
      lastCount: profile.rasterPipelineCount.at(-1),
    };
  }
  const phases = profile.renderPhases;
  let breakdown;
  if (phases) {
    assert.equal(phases.length, ticks);
    const series = (key) => stats(phases.map((row) => row[key] ?? null));
    breakdown = {
      materialMs: series('materialMs'),
      overlayMs: series('overlayMs'),
      renderMs: series('renderMs'),
      collectMs: series('collectMs'),
      viewMs: series('viewMs'),
      classifyMs: series('classifyMs'),
      backendMs: series('backendMs'),
      nodesVisited: series('nodesVisited'),
      // renderMs contains matrix, batch, sync and the backend call.
      // Subtract related intervals on the SAME frame, before computing quantiles.
      otherCallbackMs: callbackMs
        ? stats(phases.map((r, i) =>
            callbackMs[i] - stepMs[i] - r.materialMs - r.overlayMs - r.renderMs))
        : null,
    };
  }
  return {
    frames,
    ...(breakdown && { breakdown }),
    ...(pipelines && { pipelines }),
    membershipHits: stats(profile.membershipHits),
    membershipChecks: stats(profile.membershipChecks),
    worldBytes: stats(profile.worldBytes),
    worldPatchRows: stats(profile.worldPatchRows),
    // A paced replay requests exactly one tick per draw, with no catch-up.
    // This is schedule lag, not dropped steps in the interactive scheduler.
    replayLagMs: round(Math.max(0, elapsed - (1000 * ticks) / hz)),
    steppedFrames,
    backend: profile.backend,
    adapter: profile.adapter,
    browser: profile.browser ?? null,
    three: profile.three,
    gameSetupMs: profile.gameSetupMs,
    deviceSetupMs: profile.deviceSetupMs,
    firstMs: round(full[0]),
    elapsedMs: round(elapsed),
    completedFps: round((1000 * ticks) / elapsed),
    draws: stats(draws),
    triangles: stats(triangles),
    logicMs: stats(stepMs),
    matrixMs: stats(profile.matrixMs?.samples),
    batchMs: stats(profile.batchMs),
    syncMs: stats(profile.syncMs),
    callbackMs: stats(callbackMs),
    submitMs: stats(submitMs),
    cpuMs: stats(cpu),
    waitMs: stats(wait),
    fullMs: stats(full),
    intervalMs: stats(gaps),
    afterCompletionMs: stats(idle),
    gpuTimestampMs: null,
    presentMs: null,
    overBudget: full.filter((v) => v > 1000 / hz).length,
    longIntervals: long.length,
    longAfterOverBudget: long.filter(({ tick }) => full[tick - 1] > 1000 / hz).length,
    longest: long.toSorted((a, b) => b.intervalMs - a.intervalMs).slice(0, 5),
  };
}

// QuickJS serializes via a Rust JSON round trip. Preserve exact integer,
// enum and key comparisons. Record machine rounding of fractional values.
export function compareCheckpoints(actual, expected) {
  const drift = { count: 0, max: 0, path: null };
  function check(a, b, path) {
    if (a === b) return;
    if (Number.isFinite(a) && Number.isFinite(b) && !Number.isInteger(a) && !Number.isInteger(b)) {
      const d = Math.abs(a - b);
      assert(d <= Number.EPSILON * Math.max(Math.abs(a), Math.abs(b)), path);
      drift.count++;
      if (d > drift.max) Object.assign(drift, { max: d, path });
    } else if (a && b && typeof a === 'object' && typeof b === 'object') {
      assert.equal(Array.isArray(a), Array.isArray(b), path);
      assert.deepEqual(Object.keys(a).sort(), Object.keys(b).sort(), path);
      for (const key of Object.keys(a)) check(a[key], b[key], path + '.' + key);
    } else assert.equal(a, b, path);
  }
  check(JSON.parse(JSON.stringify(actual)), expected, 'checkpoints');
  return drift;
}

export async function replay({
  entry, input, ticks, out, stillTick, levelTicks, verify,
  renderPhases = process.env.TIDE_RENDER_PHASES === '1',
  prewarm = process.env.TIDE_PREWARM === '1',
}) {
  assert(Number.isInteger(stillTick) && stillTick > 0 && stillTick < ticks);
  const rev = revision();
  await mkdir(out, { recursive: true });
  const { status, report: logic } = await execute(
    ['simulate', '--headless', '--entry', entry, '--input', input, '--ticks', String(ticks)],
    { runtime: { ...runtime, run: (req) => runtime.run({ ...req, levelTicks }) } },
  );
  assert.equal(status, 0, JSON.stringify(logic.diagnostics));
  assert.equal(logic.ignoredInputEvents, 0);
  const { bundle, record } = await load(process.cwd(), logic.runId);
  const { seed, buildId, engineId } = logic;
  const { events } = record.input;
  const summary = {
    version: 1,
    rev,
    entry,
    input,
    buildId,
    engineId,
    seed,
    ticks,
    stillTick,
    tickHz: hz,
    maxInFlight: 1,
    longThresholdMs: longMs,
    resolution: [640, 400],
    shadows: true,
    layers: '3d+hud',
    system: { arch: arch(), release: release(), cpu: cpus()[0].model },
    inputEvents: events.length,
    inputHash: hash(JSON.stringify(record.input)),
    logic: { runId: logic.runId, logicMs: logic.profile.logicMs, frames: logic.frames },
    hosts: {},
  };
  const checkpoints = logic.profile.checkpoints;
  if (levelTicks)
    assert.deepEqual(
      checkpoints.map((c) => c.tick),
      levelTicks,
    );
  summary.gameplay = verify(logic.final, checkpoints);
  const shots = {};
  for (const host of ['web', 'macos']) {
    const base = { bundle, seed, host, capture: true, headless: false, prewarm };
    const run = await runtime.run({
      ...base,
      ticks,
      events,
      frames: ticks,
      paced: true,
      renderPhases,
      levelTicks,
    });
    const end = run.snapshots.at(-1);
    assert.equal(end.tick, ticks);
    assert.equal(run.profile.backend, host === 'web' ? 'WebGPU' : 'Metal');
    assert.deepEqual(run.diagnostics, logic.diagnostics);
    assert.deepEqual(run.events, logic.events);
    const result = measure(run.profile, ticks);
    if (levelTicks) result.rounding = compareCheckpoints(run.profile.checkpoints, checkpoints);
    assert.deepEqual(verify(end, run.profile.checkpoints), summary.gameplay);
    result.gameplayMatched = true;
    summary.hosts[host] = result;
    console.error(
      host,
      ticks,
      'frames, p95',
      result.fullMs.p95,
      'ms, long intervals',
      result.longIntervals,
    );
    await writeFile(join(out, host + '.json'), JSON.stringify(run.profile) + '\n');

    // Replay the prefix with a fresh target. Do not read back or pause the measured loop.
    const prefix = await runtime.run({
      ...base,
      ticks: stillTick,
      frames: stillTick,
      events: events.filter((e) => e.tick <= stillTick),
    });
    assert.equal(prefix.snapshots.at(-1).tick, stillTick);
    assert.equal(prefix.profile.steppedFrames, stillTick);
    assert.deepEqual(prefix.diagnostics, []);
    for (const [tick, data] of [
      [ticks, run.png],
      [stillTick, prefix.png],
    ]) {
      const name = host + '-' + tick;
      shots[name] = data;
      await writeFile(join(out, name + '.png'), data);
    }
  }
  const browser = await launch();
  try {
    const page = await browser.newPage();
    for (const name of Object.keys(shots)) shots[name] = await pixels(page, shots[name]);
  } finally {
    await browser.close();
  }
  for (const [host, result] of Object.entries(summary.hosts)) {
    result.change = difference(shots[host + '-' + stillTick], shots[host + '-' + ticks]);
    assert(result.change.over16 > 0, host + ' did not change between captures');
  }
  summary.crossHost = {};
  for (const tick of [stillTick, ticks]) {
    summary.crossHost[tick] = difference(shots['web-' + tick], shots['macos-' + tick]);
  }
  assert.equal(runtime.engineId(), engineId, 'Engine changed during measurement');
  assert.equal(revision(), rev, 'Git revision changed during measurement');
  summary.ok = true;
  await writeFile(join(out, 'summary.json'), JSON.stringify(summary, null, 2) + '\n');
  return summary;
}
