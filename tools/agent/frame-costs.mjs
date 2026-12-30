// Count the same frame indices in every component. Independent component
// percentiles cannot explain a difference in end-to-end timings.
import assert from 'node:assert/strict';

const rounded = (x) => +x.toFixed(5);
const categories = ['view', 'lighting', 'shadow', 'instance', 'geometry', 'texture'];

function transfers(rows) {
  if (!rows || rows.every((row) => row == null)) return null;
  const draws = rows.filter((row) => row != null);
  for (const row of draws) {
    assert.equal(row.length, 2 * categories.length);
    assert(row.every((v) => Number.isSafeInteger(v) && v >= 0));
  }
  const sum = (column) => draws.reduce((n, row) => n + row[column], 0);
  return {
    measuredFrames: draws.length,
    ...Object.fromEntries(
      categories.map((key, i) => [key, { bytes: sum(i * 2), writes: sum(i * 2 + 1) }]),
    ),
  };
}

export function frameCosts(p, warmup = 30) {
  const cpu = p.cpuMs.samples,
    full = p.queueMs.samples,
    count = cpu.length;
  assert(Number.isInteger(warmup) && warmup >= 0 && warmup < count);
  for (const series of [
    full,
    p.submitMs,
    p.callbackMs,
    p.stepMs,
    p.renderPhases,
    p.frameUploads,
    p.colorPassMs,
  ])
    if (series != null) assert.equal(series.length, count);
  for (let i = 0; i < count; ++i) {
    assert(cpu[i] >= 0 && Number.isFinite(full[i]) && full[i] >= cpu[i]);
    if (p.callbackMs) {
      assert(p.callbackMs[i] >= 0 && p.submitMs[i] >= 0);
      assert(cpu[i] + 1e-6 >= p.callbackMs[i] + p.submitMs[i]);
    }
  }
  const indices = Array.from({ length: count - warmup }, (_, i) => warmup + i);
  const rows = p.renderPhases;
  function components(ids) {
    const average = (read) => rounded(ids.reduce((acc, i) => acc + read(i), 0) / ids.length);
    return {
      frames: ids.length,
      fullMs: average((i) => full[i]),
      cpuMs: average((i) => cpu[i]),
      waitMs: average((i) => full[i] - cpu[i]),
      // Includes synchronous host calls within the JS turn. Encoding here
      // covers the rest of the host, including encoder creation and finish.
      callbackMs: p.callbackMs ? average((i) => p.callbackMs[i]) : null,
      hostEncodeMs: p.callbackMs ? average((i) => cpu[i] - p.callbackMs[i] - p.submitMs[i]) : null,
      submitMs: p.submitMs ? average((i) => p.submitMs[i]) : null,
      ...(rows && {
        stepMs: average((i) => p.stepMs[i]),
        ...Object.fromEntries(
          ['materialMs', 'overlayMs', 'renderMs', 'classifyMs', 'backendMs'].map((key) => [
            key,
            rows.every((r) => Number.isFinite(r[key])) ? average((i) => rows[i][key]) : null,
          ]),
        ),
      }),
    };
  }
  const sorted = indices.toSorted((a, b) => full[a] - full[b]);
  const trim = Math.floor(sorted.length / 4);
  const color = p.colorPassMs?.slice(warmup).filter((x) => Number.isFinite(x) && x > 0);
  return {
    warmup,
    mean: components(indices),
    middleHalf: components(sorted.slice(trim, sorted.length - trim)),
    // GPU samples are optional and may overlap with host work.
    colorPass: color?.length
      ? {
          frames: color.length,
          meanMs: rounded(color.reduce((s, x) => s + x, 0) / color.length),
        }
      : null,
    uploads: transfers(p.frameUploads?.slice(warmup)),
  };
}

// Whole run, including first use and the tail fence. Summing per-frame
// latencies would count overlapping work more than once.
export function pipelineCosts(p) {
  const { maxInFlight, peakTracked, checks, throttleMs, drainMs, elapsedMs } = p.pipeline;
  const samples = p.cpuMs.samples;
  const frames = samples.length;
  assert(frames > 0 && p.queueMs == null);
  assert([1, 2, 3].includes(maxInFlight));
  assert.equal(peakTracked, Math.min(frames, maxInFlight));
  assert(Number.isSafeInteger(checks) && checks >= 0 && checks <= frames - peakTracked);
  assert(elapsedMs > 0 && Number.isFinite(elapsedMs));
  for (const v of [throttleMs, drainMs, ...samples]) assert(Number.isFinite(v) && v >= 0);
  assert.equal(p.starts.length, frames);
  const intervals = p.starts.slice(1).map((t, i) => t - p.starts[i]);
  assert(intervals.every((t) => t >= 0 && Number.isFinite(t)));
  intervals.sort((a, b) => a - b);
  const rank = (q) => rounded(intervals[Math.ceil(q * intervals.length) - 1]);
  const cpu = samples.reduce((a, b) => a + b, 0);
  assert(cpu + throttleMs + drainMs <= elapsedMs + 1e-5);
  return {
    ...p.pipeline,
    frames,
    // Includes stalls at the slot limit. These are host frame starts, not presents.
    startIntervalMs: intervals.length ? { p50: rank(0.5), p95: rank(0.95) } : null,
    cpuPerFrameMs: rounded(cpu / frames),
    throttlePerFrameMs: rounded(throttleMs / frames),
    framesPerSecond: rounded((frames * 1000) / elapsedMs),
  };
}

// Binding time includes argument and result conversion. The remainder still
// contains dispatch, uncovered calls and instrumentation, not pure script time.
export function bridgeCosts(p, warmup = 30) {
  const { callbackMs, bridge } = p;
  assert.equal(bridge.length, callbackMs.length);
  assert(Number.isSafeInteger(warmup) && warmup >= 0 && warmup < bridge.length);
  const names = Object.keys(bridge[0].groups).sort();
  for (const [i, row] of bridge.entries()) {
    assert.deepEqual(Object.keys(row.groups).sort(), names);
    let ms = 0,
      calls = 0;
    for (const group of Object.values(row.groups)) {
      assert(Number.isFinite(group.ms) && group.ms >= 0);
      assert(Number.isSafeInteger(group.calls) && group.calls >= 0);
      ms += group.ms;
      calls += group.calls;
    }
    assert.equal(row.calls, calls);
    assert(Math.abs(row.rustMs - ms) < 1e-6 && row.remainderMs >= 0);
    assert(Math.abs(row.rustMs + row.remainderMs - callbackMs[i]) < 1e-6);
  }
  const rows = bridge.slice(warmup);
  const mean = (read) => rounded(rows.reduce((sum, row) => sum + read(row), 0) / rows.length);
  return {
    warmup,
    frames: rows.length,
    calls: mean((r) => r.calls),
    rustMs: mean((r) => r.rustMs),
    remainderMs: mean((r) => r.remainderMs),
    groups: Object.fromEntries(
      names.map((key) => [
        key,
        {
          ms: mean((r) => r.groups[key].ms),
          calls: mean((r) => r.groups[key].calls),
        },
      ]),
    ),
  };
}
