// Verify the recorded two-host suite without a GPU. Use a directory argument
// to check fresh compare.mjs and pixels.mjs output before publishing it.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import assert from 'node:assert/strict';

const root = process.argv[2];
const captures = ['all', 'cull', 'window', 'open'];
const rows = [];
for (const count of [10000, 100000]) {
  const read = (name, timing = false) =>
    JSON.parse(
      readFileSync(
        root
          ? join(
              root,
              String(count),
              timing ? name : 'ios-simulator',
              timing ? 'compare.json' : name + '.json',
            )
          : new URL('../../../../docs/motion/' + name + '-' + count + '.json', import.meta.url),
        'utf8',
      ),
    );
  const pixels = read('pixels');
  assert.deepEqual(
    pixels.map((p) => p.capture),
    captures,
  );
  const variants = [
    'r29',
    'motion',
    'delta',
    'full',
    ...(count === 100000 ? ['unfused', 'scan'] : []),
  ];
  for (const mode of variants) {
    const images = read('vs-' + mode);
    assert.deepEqual(
      images.map((p) => p.capture),
      captures,
    );
    for (const [i, frame] of images.entries()) {
      assert.equal(frame.rgbMAE, 0, mode + ' changed ' + frame.capture);
      assert.equal(frame.fractionOver16, 0);
      for (const key of ['top', 'width', 'height']) assert.equal(frame[key], pixels[i][key]);
    }
  }
  const ios = read('ios-simulator', true);
  for (const platform of ['ios-simulator', 'macos']) {
    const runs = platform === 'macos' ? read(platform, true) : ios;
    const { gpu, r29, three } = runs;
    assert.deepEqual(
      gpu.states.map((s) => s.tick),
      [120, 240, 360, 480],
    );
    for (const name of ['gpu', 'three', ...variants]) {
      const run = runs[name];
      assert.equal(run.platform, platform);
      assert.equal(run.mode, name);
      assert.deepEqual(run.states, gpu.states);
      for (const [i, key] of captures.entries()) {
        const s = run.states[i],
          stage = run.stages[key];
        assert.equal(s.capture, key);
        assert.equal(s.count, count);
        assert.equal(s.submitted, key === 'window' ? 100 : count);
        assert(s.moving > count * 0.8 && !s.violations && !s.stranded);
        for (const k of ['moving', 'delivered', 'waiting', 'rerouted', 'tick', 'submitted'])
          assert.equal(s[k], ios.gpu.states[i][k]);
        assert(stage.workMs.mean > 0 && stage.workMs.p95 > 0);
        if (platform === 'ios-simulator') {
          assert.equal(s.width, pixels[i].width);
          assert.equal(s.height, pixels[i].height);
          assert(stage.hostProcess.rssKiB > 0);
        }
        if (name === 'three') continue;
        assert.equal(stage.poseBytes, 0);
        assert.equal(stage.summaryBytes, 72);
        assert(stage.retainedScene);
        assert(stage.retainedChecks > 0);
        assert.equal(stage.retainedTracking, ['r29', 'scan'].includes(name) ? 'scan' : 'events');
        const p = stage.profile,
          b = p.batches,
          bytes = p.streamByteStats;
        const fullView = key !== 'window';
        assert.equal(bytes.mean, bytes.total / 100);
        assert(bytes.mean >= 0 && bytes.max <= (fullView ? 16 * count : 6800));
        assert.equal(b.probing, 0);
        assert.equal(b.full + b.delta + b.motion, fullView ? 100 : 0);
        assert.equal(b.fused, fullView && !['r29', 'unfused'].includes(name) ? 100 : 0);
        assert.equal(p.planarDispatches, Number(fullView));
        assert.equal(p.planarInstances, fullView ? count : 0);
        if (!fullView) {
          assert.equal(bytes.mean, 6800);
          continue;
        }
        const pinned = name === 'r29' ? 'delta' : name;
        if (['motion', 'delta', 'full'].includes(pinned)) assert.equal(b[pinned], 100);
        const route = ['motion', 'delta', 'full'].find((m) => b[m] === 100);
        assert(route, 'Expected a stable selection for these 480 steps');
        assert.deepEqual(bytes, ios[route].stages[key].profile.streamByteStats);
        if (route === 'full') assert.equal(bytes.mean, 16 * count);
        else assert(bytes.mean < 16 * count);
      }
    }
    const mean = (r) => Number(r.stages.all.workMs.mean.toFixed(3));
    rows.push({
      platform,
      count,
      nativeMs: mean(gpu),
      r29Ms: mean(r29),
      webViewMs: mean(three),
      poseBytes: gpu.stages.all.profile.streamByteStats.mean,
      strategy: Object.keys(gpu.stages.all.profile.batches).find(
        (k) => ['full', 'motion', 'delta'].includes(k) && gpu.stages.all.profile.batches[k] === 100,
      ),
      r29Bytes: r29.stages.all.profile.streamByteStats.mean,
    });
  }
}
console.table(rows);
