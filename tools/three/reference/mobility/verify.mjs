import { readFileSync as read, writeFileSync as write } from 'node:fs';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import { launch } from '../../../compare/browser.mjs';
import { frameDiff } from '../capture-run.mjs';
import { runtimeFiles, out, build, hosts, upstream, names } from './build.mjs';
export const tags = {
  solara: [
    'hero',
    'start',
    'warning',
    'barrier',
    'exit',
    'pass',
    'ridge',
    'lap',
    'finish',
    'queue',
    'released',
    'merge',
    'impact',
    'switch',
    'switch-back',
  ],
  warehouse: [
    'hero',
    'loading',
    'close',
    'hold',
    'open',
    'drop',
    'delivered',
    'fleet',
    'crowd',
    'sort',
    'complete',
    'reset',
  ],
};
const json = (path) => JSON.parse(read(path, 'utf8'));
function comparable(a, b, path) {
  if (typeof a === 'number') {
    assert.ok(
      Number.isFinite(a) && Number.isFinite(b) && Math.abs(a - b) < 1e-6,
      path + ' ' + a + ' / ' + b,
    );
  } else if (a && typeof a === 'object') {
    assert.deepEqual(Object.keys(a).sort(), Object.keys(b).sort(), path);
    for (const k of Object.keys(a)) comparable(a[k], b[k], path + '.' + k);
  } else assert.equal(a, b, path);
}
function gameplay(name, states) {
  const r = Object.fromEntries(Object.entries(states).map(([k, v]) => [k, v.trial]));
  if (name === 'solara') {
    assert.ok(r.hero.state === 'grid' && r.start.state === 'race' && r.start.ticks > 0);
    assert.ok(r.warning.closed && !r.warning.manual && r.warning.ticks === 210);
    assert.ok(r.queue.closed && r.queue.flow.waiting > 0 && r.queue.place > 1);
    assert.ok(!r.released.closed && r.released.ticks === 510);
    assert.ok(r.merge.agents.every((a, i) => a.s > r.released.agents[i].s));
    assert.ok(
      r.lap.lap === 2 &&
        r.finish.state === 'finish' &&
        r.finish.place === 1 &&
        r.finish.hits === 0 &&
        r.finish.best === r.finish.ticks,
    );
    assert.ok(r.finish.flow.passes > 0 && r.finish.flow.changes > 0 && r.finish.pads > 0);
    assert.ok(r.impact.barrierHits > 0 && r.impact.closed);
    assert.ok(
      !r.switch.closed && r.switch.manual && r['switch-back'].closed && r['switch-back'].manual,
    );
    for (const s of Object.values(r))
      assert.ok(s.flow.violations === 0 && s.flow.tick === s.ticks && s.agents.length === 5);
  } else {
    assert.equal(r.hero.state, 'ready');
    assert.ok(r.loading.closed && r.hold.closed && r.hold.onboard > 0 && r.hold.waiting > 0);
    assert.ok(r.close.close && !r.hold.close && !r.open.closed && r.open.cleared === 1);
    assert.ok(r.drop.delivered > 0 && r.drop.onboard > 0);
    assert.ok(r.crowd.agents === 100 && r.crowd.closed && r.crowd.waiting > 0);
    assert.ok(!r.sort.closed && r.sort.cleared === 1);
    for (const [s, k] of [
      [r.delivered, 4],
      [r.complete, 16],
    ])
      assert.ok(s.state === 'complete' && s.goal === k && s.delivered === k && !s.onboard);
    assert.ok(r.reset.state === 'ready' && r.reset.delivered === 0 && r.reset.tick === 0);
    for (const s of Object.values(r))
      assert.ok(
        s.violations === 0 && s.delivered + s.onboard === s.picked && s.visible === s.agents,
      );
  }
}
const avg = (values) => +(values.reduce((a, b) => a + b, 0) / values.length).toFixed(4);
function timing(samples) {
  assert.equal(samples.length, 90);
  assert.ok(samples.every((s) => s.length === 3 && s.every((v) => Number.isFinite(v) && v >= 0)));
  const intervals = samples.map((s) => s[0]).sort((a, b) => a - b);
  return {
    count: samples.length,
    meanIntervalMs: avg(intervals),
    p95IntervalMs: +intervals[85].toFixed(3),
    meanStepMs: avg(samples.map((s) => s[1])),
    meanRenderCallMs: avg(samples.map((s) => s[2])),
  };
}
const browser = await launch();
try {
  const page = await browser.newPage();
  const report = {};
  for (const game of Object.keys(names)) {
    const root = join(out, game),
      runs = {};
    const meta = (report[game] = { runs: {}, images: {} });
    for (const h of hosts) {
      const path = join(root, h),
        r = (runs[h] = json(join(path, 'result.json')));
      assert.deepEqual(r.runtime, runtimeFiles(h), 'Stale runtime for ' + game + ' ' + h);
      assert.ok(r.complete && r.host === h && r.game === game);
      assert.equal(
        r.playable,
        (await build(game, upstream(h))).buildId,
        'Stale game for ' + game + ' ' + h,
      );
      assert.equal(
        r.buildId,
        (await build(game, upstream(h), true)).buildId,
        'Stale probe for ' + game + ' ' + h,
      );
      assert.deepEqual(Object.keys(r.states), tags[game]);
      gameplay(game, r.states);
      for (const [tag, s] of Object.entries(r.states)) {
        const ref = runs.three.states[tag];
        assert.deepEqual([s.width, s.height], [1280, 800]);
        assert.deepEqual(s.inputs, ref.inputs, 'Different keys ' + tag);
        assert.equal(s.tick, ref.tick);
        comparable(ref.trial, s.trial, game + '/' + h + '/' + tag);
        if (game === 'warehouse') {
          assert.equal(s.fleet.length, s.trial.agents);
          comparable(ref.fleet, s.fleet, game + '/' + h + '/' + tag + '/fleet');
        }
        comparable(ref.eye, s.eye, game + '/' + h + '/' + tag + '/camera');
      }
      // A frozen or flat frame should fail even when the trial counters progress.
      const distinct = new Set();
      for (const tag of tags[game]) {
        const bytes = read(join(path, tag + '.png'));
        const bounds = await page.evaluate(async (data) => {
          const img = new Image();
          img.src = 'data:image/png;base64,' + data;
          await img.decode();
          const canvas = document.createElement('canvas');
          canvas.width = 48;
          canvas.height = 30;
          const ctx = canvas.getContext('2d');
          ctx.drawImage(img, 0, 0, 48, 30);
          const p = ctx.getImageData(8, 6, 32, 18).data;
          let lo = 255,
            hi = 0;
          for (let i = 0; i < p.length; i += 4) {
            const v = (p[i] + p[i + 1] + p[i + 2]) / 3;
            lo = Math.min(lo, v);
            hi = Math.max(hi, v);
          }
          return { contrast: hi - lo, fingerprint: canvas.toDataURL() };
        }, bytes.toString('base64'));
        assert.ok(bounds.contrast > 5, 'Flat picture ' + game + ' ' + h + ' ' + tag);
        assert.ok(
          !distinct.has(bounds.fingerprint),
          'Duplicate picture ' + game + ' ' + h + ' ' + tag,
        );
        distinct.add(bounds.fingerprint);
      }
      const stats = timing(Object.values(r.states).at(-1).costs);
      meta.runs[h] = {
        backend: r.backend,
        runtime: r.runtime,
        playable: r.playable,
        probe: r.buildId,
        ...stats,
      };
      console.log(
        game,
        h,
        'PASS',
        tags[game].length,
        stats.meanIntervalMs,
        stats.meanStepMs,
        stats.meanRenderCallMs,
      );
    }
    for (const [a, b] of [
      ['three', 'web'],
      ['webkit', 'metal'],
      ['web', 'metal'],
      ['three', 'webkit'],
    ]) {
      const rows = {};
      for (const tag of tags[game]) {
        const png = (h) => join(root, h, tag + '.png');
        rows[tag] = await frameDiff(page, png(a), png(b));
      }
      const errors = Object.values(rows).map((v) => v.mae);
      meta.images[a + '-' + b] = { mean: avg(errors), max: Math.max(...errors), rows };
      console.log(game, a, b, 'RGB MAE', avg(errors));
    }
  }
  write(join(out, 'summary.json'), JSON.stringify(report, null, 2) + '\n');
} finally {
  await browser.close();
}
