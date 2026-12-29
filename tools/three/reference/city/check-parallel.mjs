// Check committed records (no arguments) or a fresh suite (pass its root).
import { strict as assert } from 'node:assert';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { mobileReport } from './mobile-report.mjs';
const root = process.argv[2];
const read = (file, raw) =>
  JSON.parse(
    readFileSync(
      root
        ? join(root, raw)
        : new URL('../../../../docs/parallel/' + file + '.json', import.meta.url),
    ),
  );
const table = [];
const circuit = [];
const stages = ['all', 'cull', 'window', 'open'];
const variants = ['r30', 'parallel', 'delta', 'full'];
const codecs = ['full', 'motion', 'delta', 'parallel'];
for (const count of [10000, 100000]) {
  const get = (platform) => read(platform + '-' + count, count + '/' + platform + '/compare.json');
  const ios = get('ios-simulator');
  const pixels = read('pixels-' + count, count + '/ios-simulator/pixels.json');
  const mobile = mobileReport(ios);
  assert.equal(mobile.count, count);
  assert.throws(() => mobileReport(ios, true), /Physical iPhone/);
  assert.deepEqual(
    pixels.map((x) => x.capture),
    stages,
  );
  for (const variant of variants) {
    const frames = read(
      'vs-' + variant + '-' + count,
      count + '/ios-simulator/vs-' + variant + '.json',
    );
    assert.deepEqual(
      frames.map((x) => x.capture),
      stages,
    );
    for (const [i, frame] of frames.entries()) {
      assert.equal(frame.rgbMAE, 0);
      assert.equal(frame.fractionOver16, 0);
      for (const field of ['top', 'width', 'height']) assert.equal(frame[field], pixels[i][field]);
      assert.equal(frame.width, ios.gpu.states[i].width);
      assert.equal(frame.height, ios.gpu.states[i].height);
    }
  }
  for (const platform of ['ios-simulator', 'macos']) {
    const runs = platform === 'macos' ? get(platform) : ios;
    for (const name of ['gpu', 'three', ...variants]) {
      const run = runs[name];
      assert.equal(run.mode, name);
      assert.equal(run.platform, platform);
      assert.equal(run.cycles, 1);
      assert.deepEqual(run.states, runs.gpu.states);
      assert.deepEqual(
        run.states.map((s) => s.capture),
        stages,
      );
      for (const [i, key] of stages.entries()) {
        const stage = run.stages[key],
          state = run.states[i];
        const all = key !== 'window';
        assert.equal(state.count, count);
        assert.equal(state.tick, (i + 1) * 120);
        assert.equal(state.submitted, all ? count : 100);
        assert.equal(state.visible, state.submitted);
        assert(state.moving > count * 0.8 && !state.stranded && !state.violations);
        for (const f of ['moving', 'waiting', 'delivered', 'rerouted', 'closed', 'night'])
          assert.equal(state[f], ios.gpu.states[i][f]);
        assert(stage.workMs.mean > 0 && stage.workMs.p99 >= stage.workMs.p95);
        if (name === 'three') continue;
        assert.equal(stage.poseBytes, 0);
        assert.equal(stage.summaryBytes, 72);
        assert.equal(stage.retainedTracking, 'events');
        assert(stage.retainedScene);
        assert(stage.retainedChecks > 0);
        assert.equal(stage.transferBytes, name === 'r30' ? 288 : 64);
        const {
          batches: b,
          streamByteStats: bytes,
          planarInstances,
          planarDispatches,
        } = stage.profile;
        assert.equal(planarInstances, all ? count : 0);
        assert.equal(planarDispatches, Number(all));
        assert.equal(b.fused, all ? 100 : 0);
        assert.equal(
          codecs.reduce((a, k) => a + b[k], 0),
          all ? 100 : 0,
        );
        assert.equal(bytes.mean, bytes.total / 100);
        if (!all) {
          assert.equal(bytes.mean, 6800);
          continue;
        }
        assert(bytes.mean > 0 && bytes.max <= 16 * count);
        if (name === 'r30') assert.equal(b.parallel, 0);
        if (codecs.includes(name)) assert.equal(b[name], 100);
        const pinned = codecs.find((k) => b[k] === 100);
        if (pinned && ios[pinned])
          assert.deepEqual(bytes, ios[pinned].stages[key].profile.streamByteStats);
        if (name === 'full') assert.equal(bytes.mean, 16 * count);
        if (name === 'parallel')
          assert(bytes.mean < runs.delta.stages[key].profile.streamByteStats.mean);
      }
    }
    // Each stage has exactly 100 samples. The window stage keeps the
    // simulation running, but only uploads 100 dense instances.
    const mean = (name, metric) =>
      stages.reduce((total, key) => total + metric(runs[name].stages[key]), 0) / stages.length;
    const meanMs = (name) => Number(mean(name, (stage) => stage.workMs.mean).toFixed(3));
    const meanB = (name) => Math.round(mean(name, (stage) => stage.profile.streamByteStats.mean));
    circuit.push({
      platform,
      count,
      defaultMs: meanMs('gpu'),
      previousMs: meanMs('r30'),
      threeMs: meanMs('three'),
      defaultB: meanB('gpu'),
      previousB: meanB('r30'),
    });
    const first = (k) => runs[k].stages.all;
    const ms = (k) => Number(first(k).workMs.mean.toFixed(3));
    table.push({
      platform,
      count,
      defaultMs: ms('gpu'),
      previousMs: ms('r30'),
      threeMs: ms('three'),
      packedMs: ms('parallel'),
      defaultB: first('gpu').profile.streamByteStats.mean,
      previousB: first('r30').profile.streamByteStats.mean,
      packedB: first('parallel').profile.streamByteStats.mean,
    });
  }
}
console.log('Full city, daylight, 100 callbacks');
console.table(table);
console.log('Four stages, 400 callbacks, including local submission');
console.table(circuit);
if (!root) {
  assert.deepEqual(mobileReport(read('sustained')), read('sustained-summary'));
  const result = read('autonomous');
  for (const count of [10000, 100000]) {
    assert.deepEqual(result.differingPixels[count], { start: 0, end: 0 });
    for (const host of ['macos', 'webgpu']) {
      const shots = result.hosts[host][count];
      assert(shots.changedPixels > 0);
      for (const name of ['move', 'hold', 'reset']) {
        assert.equal(shots[name].seedBytes, count * 24);
        assert.equal(shots[name].steadyInstanceBytes, 0);
      }
    }
  }
}
