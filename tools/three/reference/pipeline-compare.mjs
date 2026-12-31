// Each input is a world-profile pipeline directory. Group by release and queue
// mode, so probing submissions cannot silently skew an ordinary release run.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { hash } from '../../agent/archive.mjs';

function median(values) {
  assert(values.every((v) => Number.isFinite(v) && v >= 0), 'Invalid pipeline measurement');
  const sorted = values.toSorted((a, b) => a - b);
  const middle = sorted.length >> 1;
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

export function comparePipelines(samples) {
  assert(samples.length, 'Supply one or more pipeline samples');
  const reference = samples[0];
  const groups = new Map();
  for (const sample of samples) {
    for (const field of ['game', 'host', 'backend', 'adapter', 'drawHash', 'triangleHash', 'png'])
      assert.ok(sample[field], 'Missing ' + field);
    for (const field of ['game', 'host', 'backend', 'adapter', 'browser', 'modeOverride',
      'drawHash', 'triangleHash', 'png', 'ticks', 'market', 'pilot'])
      assert.deepEqual(sample[field], reference[field], 'Mismatch in ' + field);
    assert.equal(sample.mode, 'pipeline');
    assert.ok(sample.pilot || sample.market, 'Missing gameplay checkpoint');
    assert.ok(sample.engineId && sample.buildId);
    assert(Number.isSafeInteger(sample.ticks) && sample.ticks > 0);
    assert([1, 2, 3].includes(sample.pipeline.maxInFlight));
    assert.equal(sample.pipeline.frames, sample.ticks);
    assert.equal(sample.pipeline.maxInFlight, reference.pipeline.maxInFlight, 'Queue depth changed');
    assert(sample.pipeline.elapsedMs > 0 && Number.isFinite(sample.pipeline.elapsedMs));
    const fps = sample.pipeline.framesPerSecond;
    assert(Math.abs(fps - 1000 * sample.ticks / sample.pipeline.elapsedMs) < 1e-4,
      'Throughput must include the final drain');
    const key = JSON.stringify([
      sample.engineId, sample.buildId, sample.queueProbe, !!sample.measureTimings,
      !!sample.immediateMatrices, sample.instrumented, !!sample.queueTiming,
    ]);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(sample);
  }
  return Array.from(groups.values(), (rows) => {
    const { engineId, buildId, queueProbe, queueSubmits } = rows[0];
    if (queueProbe) {
      assert(Number.isSafeInteger(queueSubmits) && queueSubmits > 0);
      assert(rows.every((r) => r.queueSubmits === queueSubmits), 'Unstable submission count');
    }
    // Match each latency to its own submit boundary. Two strategies may
    // issue the same number of commands at different points in a frame.
    let queueMeanMs;
    if (rows[0].queueTiming) {
      assert(queueProbe, 'Queue timings need an explicit submission probe');
      for (const {queueTiming: timing} of rows)
        assert(timing.firstSubmitMs?.mean <= timing.lastSubmitMs?.mean, 'Invalid submit order');
      queueMeanMs = Object.fromEntries(['firstSubmitMs', 'lastSubmitMs', 'callbackMs'].map(
        (key) => [key, median(rows.map((r) => r.queueTiming[key]?.mean))],
      ));
    }
    const fps = rows.map((r) => r.pipeline.framesPerSecond);
    return {
      engineId, buildId, queueProbe, queueSubmits, fps,
      ...(queueMeanMs && { queueMeanMs }),
      ...(rows[0].measureTimings && { measureTimings: true }),
      ...(rows[0].immediateMatrices && { immediateMatrices: true, instrumented: rows[0].instrumented }),
      medianFps: median(fps),
      cpuP50Ms: median(rows.map((r) => r.cpuMs.p50)),
      cpuP95Ms: median(rows.map((r) => r.cpuMs.p95)),
      cpuMeanMs: median(rows.map((r) => r.pipeline.cpuPerFrameMs)),
      throttleMs: median(rows.map((r) => r.pipeline.throttlePerFrameMs)),
    };
  });
}

if (import.meta.main) {
  const runs = await Promise.all(process.argv.slice(2).map(async (dir) => {
    const sample = JSON.parse(await readFile(join(dir, 'summary.json'), 'utf8'));
    assert.equal(sample.png, hash(await readFile(join(dir, 'frame.png'))), dir + ' final PNG');
    return sample;
  }));
  console.log(JSON.stringify(comparePipelines(runs), null, 2));
}
