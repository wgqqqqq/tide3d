// Validate a complete, interleaved 1/2/3/3/2/1 sweep against a serial trace.
// Only compare images on the same backend. The measured run includes its
// cold start and last fence but excludes setup, reporting and PNG readback.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { hash } from '../../agent/archive.mjs';
import { engineId } from '../../agent/host.mjs';

const [out = 'target/r58/pipeline', flag] = process.argv.slice(2);
assert(!flag || flag === '--verify');
const id = engineId();
const order = ['1a', '2a', '3a', '3b', '2b', '1b'];
const games = {};
for (const game of ['last-oil', 'orbit-foundry']) {
  const hosts = {};
  for (const host of ['macos', 'web']) {
    function sample(label, mode) {
      const dir = join(out, game, host + '-' + label);
      if (!flag)
        execFileSync(
          process.execPath,
          ['tools/three/reference/world-profile.mjs', dir, host, mode, game, label[0]],
          { stdio: 'inherit' },
        );
      const r = JSON.parse(readFileSync(join(dir, 'summary.json')));
      assert.equal(r.engineId, id);
      assert.equal(r.host, host);
      assert.equal(r.game, game);
      assert.equal(r.mode, mode);
      assert.equal(hash(readFileSync(join(dir, 'frame.png'))), r.png);
      return r;
    }
    const reference = sample('trace', 'trace');
    const { backend, browser, ticks, buildId, drawHash, triangleHash, png } = reference;
    // Web exposes vendor through a requestDevice hook only during tracing.
    // Keep the uninstrumented backend label separate from that observation.
    let adapter;
    assert(drawHash && triangleHash);
    const samples = {};
    for (const label of order) {
      const r = sample(label, 'pipeline');
      for (const key of [
        'backend',
        'buildId',
        'ticks',
        'png',
        'market',
        'pilot',
        'drawHash',
        'triangleHash',
        'modeOverride',
      ])
        assert.deepEqual(r[key], reference[key], game + '/' + host + '/' + label + ' ' + key);
      assert.equal(r.browser ?? null, browser ?? null);
      adapter ??= r.adapter;
      assert.equal(r.adapter, adapter);
      if (host === 'macos' || adapter !== 'WebGPU') assert.equal(adapter, reference.adapter);
      assert.equal(r.pipeline.maxInFlight, Number(label[0]));
      assert.equal(r.pipeline.frames, ticks);
      assert.equal(r.fullMs, null);
      samples[label] = { ...r.pipeline, cpuMs: r.cpuMs };
    }
    const byDepth = {};
    for (const depth of [1, 2, 3]) {
      const pair = [samples[depth + 'a'], samples[depth + 'b']];
      const mean = (f) => +((f(pair[0]) + f(pair[1])) / 2).toFixed(5);
      byDepth[depth] = {
        framesPerSecond: +((2000 * ticks) / (pair[0].elapsedMs + pair[1].elapsedMs)).toFixed(2),
        cpuPerFrameMs: mean((r) => r.cpuPerFrameMs),
        throttlePerFrameMs: mean((r) => r.throttlePerFrameMs),
        startIntervalP95Ms: mean((r) => r.startIntervalMs.p95),
      };
    }
    console.log(game, host, byDepth);
    hosts[host] = {
      backend,
      adapter,
      traceAdapter: reference.adapter,
      browser,
      ticks,
      buildId,
      drawHash,
      triangleHash,
      png,
      byDepth,
      samples,
    };
    if (host === 'macos') {
      const r = sample('bridge', 'bridge');
      for (const key of ['ticks', 'buildId', 'backend', 'adapter', 'png', 'market', 'pilot'])
        assert.deepEqual(r[key], reference[key], game + '/bridge ' + key);
      assert.equal(r.bridge.frames + r.bridge.warmup, ticks);
      hosts[host].callback = { ...r.bridge, callbackMs: r.costs.mean.callbackMs };
    }
  }
  for (const key of ['buildId', 'drawHash', 'triangleHash', 'ticks'])
    assert.equal(hosts.web[key], hosts.macos[key]);
  games[game] = hosts;
}
writeFileSync(
  join(out, 'pipeline.json'),
  JSON.stringify({ engineId: id, resolution: [640, 400], seed: 42, order, games }, null, 2) + '\n',
);
