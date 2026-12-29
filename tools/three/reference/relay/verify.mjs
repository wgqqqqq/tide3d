import assert from 'node:assert/strict';
import { readFileSync as read, writeFileSync as write } from 'node:fs';
import { join, resolve } from 'node:path';
import { launch } from '../../../compare/browser.mjs';
import { frameDiff } from '../capture-run.mjs';
import { build, root } from './compiler.mjs';

const out = resolve(process.env.RELAY_OUT || 'target/relay');
const near = (a, b) => Math.abs(a - b) < 1e-5;
// Solver contact can displace a capsule laterally. Allow one Rapier skin
// (0.5% of diameter) from the track, but keep 1e-5 for cross-host and load.
const skin = 0.34 * 2 * 0.005;
const powered = (s, on) => s.lit === on && s.cells === Number(!on) && s.uses === Number(on);
const menu = ['one', 'two', 'three'];
const readGame = (id, host) => JSON.parse(read(join(out, id, host, 'result.json')));
function inspect(parts) {
  const a = parts.save.states,
    b = parts.resume.states,
    c = parts.cleared.states;
  const all = Object.values(parts).flatMap((p) => Object.values(p.states));
  const fresh = (state) => near(state.trial.x, -2) && powered(state.trial, false);
  const right = (state) => state.trial.x >= 0.63 && state.trial.x <= 0.661;
  return {
    viewport: all.length === 18 && all.every((s) => s.size[0] === 1280 && s.size[1] === 800),
    lights:
      a.hero.shadows &&
      a.hero.sun &&
      !a.hero.fill &&
      a.hero.fillFirst &&
      !a['sun-first'].fillFirst &&
      !a.unshadowed.sun &&
      a.again.sun &&
      a.again.fillFirst,
    pose: all.every(
      (s) =>
        near(s.position[0], s.trial.x) &&
        Math.abs(s.position[2] - 0.42) <= skin &&
        Math.abs(s.position[1] - 0.9) < 0.01,
    ),
    start: fresh(a.hero),
    approach: near(a.early.trial.x, 0.5) && near(a['too-soon'].trial.x, 0.6),
    early: powered(a['too-soon'].trial, false) && right(a.held) && powered(a.held.trial, false),
    reset: fresh(a.new),
    edge:
      near(a.approach.trial.x, 0.6) &&
      powered(a.approach.trial, false) &&
      right(a.contact) &&
      powered(a.contact.trial, true) &&
      a.contact.tick === a.approach.tick + 1,
    departure: near(a.leave.trial.x, a.contact.trial.x - 1.8) && powered(a.leave.trial, true),
    cold:
      b.reload.tick === 0 &&
      near(a.contact.trial.x, b.reload.trial.x) &&
      a.contact.position.every((v, i) => near(v, b.reload.position[i])) &&
      powered(b.reload.trial, true),
    resumed: right(b.settle) && powered(b.settle.trial, true),
    repeat: right(b.repeat) && powered(b.repeat.trial, true),
    stop: b.west.trial.x >= -3.661 && b.west.trial.x < -3.63 && powered(b.west.trial, true),
    restart: fresh(b.reset) && c.reload.tick === 0 && fresh(c.reload) && fresh(c['new-game']),
  };
}
const browser = await launch();
let passed = true;
const results = [];
try {
  const page = await browser.newPage();
  for (const id of menu) {
    const folder = join(out, id);
    const [web, metal, q] = ['web', 'metal', 'quickjs'].map((h) => readGame(id, h));
    const entry = join(root, id + '.ts');
    const sha = (await build(entry)).buildId;
    const checks = { release: [web, metal, q].every((g) => g.playable === sha) };
    for (const [test, record] of Object.entries(q.parts)) {
      checks['quickjs-' + test] =
        record.ok &&
        record.save.pid !== record.reload.pid &&
        record.reload.tick === 0 &&
        record.save.tick === (test === 'edge' ? 27 : 26) &&
        powered(record.restored, test === 'edge') &&
        near(record.saved.x, test === 'edge' ? 0.6565 : 0.6);
    }
    assert.ok(q.parts.edge && q.parts.short);
    const light = {},
      maxLateralError = {};
    for (const run of [web, metal]) {
      const { host, parts } = run;
      for (const [name, pass] of Object.entries(inspect(parts))) checks[host + '-' + name] = pass;
      maxLateralError[host] = Math.max(
        ...Object.values(parts).flatMap((p) =>
          Object.values(p.states).map((s) => Math.abs(s.position[2] - 0.42)),
        ),
      );
      const img = (t) => join(folder, host, 'save', t + '.png');
      const changed = await frameDiff(page, img('sun-first'), img('unshadowed'));
      const order = await frameDiff(page, img('hero'), img('sun-first'));
      const restored = await frameDiff(page, img('hero'), img('again'));
      light[host] = { order, changed, restored };
      checks[host + '-shadow'] =
        changed.pctOver16 > 0.1 &&
        order.pixelsOver2 === 0 &&
        restored.pixelsOver2 === 0 &&
        order.mae === 0 &&
        restored.mae === 0;
    }
    const comparison = {};
    for (const phase of ['save', 'resume', 'cleared']) {
      const w = web.parts[phase],
        m = metal.parts[phase];
      assert.match(w.backend, /WebGPU/);
      assert.equal(m.backend, 'Metal');
      assert.equal(m.offscreenFramesDuringRun, 0);
      assert.equal(w.buildId, m.buildId);
      assert.deepEqual(Object.keys(w.states), Object.keys(m.states));
      for (const [tag, a] of Object.entries(w.states)) {
        const b = m.states[tag],
          s = a.trial,
          t = b.trial;
        assert.equal(a.tick, b.tick);
        assert.ok(
          near(s.x, t.x) &&
            s.cells === t.cells &&
            s.lit === t.lit &&
            s.uses === t.uses &&
            a.position.every((x, i) => near(x, b.position[i])),
          phase + '/' + tag,
        );
        comparison[phase + '/' + tag] = await frameDiff(
          page,
          ...['web', 'metal'].map((h) => join(folder, h, phase, tag + '.png')),
        );
      }
    }
    // Registration and gross rendering regressions in this fixed 1280×800 scene.
    // Do not apply these budgets to games with different art or animation timing.
    checks.visual = Object.values(comparison).every(
      ({ mae, pctOver16 }) => mae <= 2 && pctOver16 <= 2,
    );
    const diffs = Object.values(comparison).map((d) => d.mae);
    const summary = {
      id,
      sha,
      checks,
      light,
      maxLateralError,
      mean: +(diffs.reduce((a, b) => a + b) / diffs.length).toFixed(4),
      max: Math.max(...diffs),
      comparison,
    };
    const errors = Object.entries(checks).filter(([, pass]) => !pass);
    if (errors.length) passed = false;
    console.log(
      id,
      Object.keys(checks).length,
      'checks, failed',
      errors,
      'frame pairs',
      diffs.length,
      'MAE',
      summary.mean,
      summary.max,
      'shadows',
      JSON.stringify(light.web),
    );
    results.push(summary);
  }
  write(join(out, 'summary.json'), JSON.stringify(results, null, 2) + '\n');
} finally {
  await browser.close();
}
if (!passed) process.exitCode = 1;
