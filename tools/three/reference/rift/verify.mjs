import assert from 'node:assert/strict';
import { readFileSync as read, writeFileSync as write } from 'node:fs';
import { join } from 'node:path';
import { launch } from '../../../compare/browser.mjs';
import { frameDiff } from '../capture-run.mjs';
import { out, build } from './build.mjs';
import { plan } from './routes.mjs';

function same(a, b) {
  if (a === b) return true;
  if (typeof a === 'number' && typeof b === 'number') return Math.abs(a - b) < 1e-5;
  if (
    !a ||
    !b ||
    typeof a !== 'object' ||
    typeof b !== 'object' ||
    Array.isArray(a) !== Array.isArray(b)
  )
    return false;
  return (
    Object.keys(a).length === Object.keys(b).length &&
    Object.keys(a).every((k) => Object.hasOwn(b, k) && same(a[k], b[k]))
  );
}
const fields = [
  'tick',
  'lane',
  'hp',
  'cores',
  'score',
  'shield',
  'cooldown',
  'sector',
  'hits',
  'blocks',
];
const matching = (a, b) => fields.every((key) => same(a[key], b[key]));
const cleared = (s, base) => s.phase === 'ready' && matching(s, base);
const won = (s) =>
  s.phase === 'win' && s.tick === 3600 && s.hp > 0 && s.cores >= 6 && s.sector === 3;
function evaluate(result) {
  const [a, b, c] = Object.values(result.parts).map((part) =>
    Object.fromEntries(Object.entries(part.states).map(([tag, state]) => [tag, state.trial])),
  );
  const states = Object.values(result.parts).flatMap((part) => Object.values(part.states));
  const straight = result.parts.drive.states;
  const order = Object.keys(straight);
  const run = order
    .slice(order.indexOf('retry') + 1, order.indexOf('win') + 1)
    .flatMap((k) => straight[k].history);
  const sectors = [...new Set(run.filter((s) => s.phase === 'play').map((s) => s.sector))];
  return {
    canvas: states.every((x) => x.width === 1280 && x.height === 800),
    fields: states.every(
      ({ trial: s }) =>
        fields.every((key) => Number.isFinite(s[key])) &&
        ['ready', 'play', 'pause', 'win', 'loss'].includes(s.phase),
    ),
    launch:
      a.hero.tick === 0 &&
      a.hero.phase === 'ready' &&
      a.hero.lane === 0 &&
      a.hero.hp > 0 &&
      a.start.phase === 'play' &&
      a.start.tick === 0,
    lanes: a.left.lane === -1 && a.center.lane === 0 && a.center.tick === 57,
    shield:
      a.shield.shield > 0 &&
      a.shield.cooldown > 0 &&
      a.again.cooldown < a.shield.cooldown &&
      a.again.shield < a.shield.shield,
    pause:
      a.pause.phase === 'pause' &&
      a.still.phase === 'pause' &&
      matching(a.pause, a.still) &&
      a.go.phase === 'play' &&
      matching(a.pause, a.go),
    reset: cleared(a.reset, a.hero),
    idleLoss:
      a.idle.phase === 'loss' &&
      a.idle.tick <= 3600 &&
      (a.idle.hp <= 0 || (a.idle.tick === 3600 && a.idle.cores < 6)),
    damage: [a.idle, a.win, a.left, a.center].some((s) => s.hits > 0 && s.hp < a.hero.hp),
    retry: cleared(a.retry, a.hero),
    sectors: same(sectors, [1, 2, 3]),
    protected: a.win.blocks >= 1,
    win: won(a.win) && a.win.score > a.hero.score,
    replay: cleared(a['after-win'], a.hero),
    checkpoint:
      a.save.tick === result.checkpoint &&
      a.save.phase === 'play' &&
      a.save.tick === a.before.tick + 1 &&
      a.later.tick > a.save.tick,
    uninterrupted: matching(a.reference, a.save),
    activeShieldSave: a.save.shield > 0 && a.save.cooldown > 0,
    cold: b.reload.phase === 'pause' && matching(a.save, b.reload),
    persistedPause: b.wait.phase === 'pause' && matching(b.reload, b.wait),
    resumed:
      b.resume.phase === 'play' &&
      matching(b.wait, b.resume) &&
      b.running.tick === b.resume.tick + 60 &&
      b.running.phase === 'play' &&
      matching(a.control, b.running),
    finish: won(b.finish) && matching(a.win, b.finish),
    restart:
      cleared(b.restart, a.hero) &&
      cleared(c.reload, a.hero) &&
      c.next.phase === 'play' &&
      c.next.tick === 12,
  };
}

const readRun = (host) => JSON.parse(read(join(out, host, 'result.json')));
const items = [];
let success = true;
const browser = await launch();
try {
  const page = await browser.newPage();
  for (const [pure, web, desktop] of [
    [true, 'three', 'webkit'],
    [false, 'web', 'metal'],
  ]) {
    const pair = [readRun(web), readRun(desktop)];
    const checks = Object.fromEntries(pair.map((x) => [x.host, evaluate(x)]));
    const playable = (await build(pure)).buildId;
    const mismatch = [],
      extras = [],
      images = {};
    const { parts } = plan(pair[0].keys);
    for (const run of pair) {
      assert.ok(run.complete);
      assert.equal(run.playable, playable);
      assert.deepEqual(run.keys, pair[0].keys);
      assert.deepEqual(Object.keys(run.parts), Object.keys(parts));
      for (const [segment, commands] of Object.entries(parts)) {
        const { states } = run.parts[segment];
        assert.deepEqual(Object.keys(states), commands.map((c) => c[2]).filter(Boolean));
        if (run.host === 'metal') {
          assert.equal(run.parts[segment].backend, 'Metal');
          assert.equal(run.parts[segment].offscreenFramesDuringRun, 0);
        }
      }
    }
    for (const [part, commands] of Object.entries(parts)) {
      const [first, second] = pair.map((x) => x.parts[part]);
      assert.equal(first.buildId, second.buildId);
      assert.equal(first.buildId, (await build(pure, commands)).buildId);
      for (const [tag, x] of Object.entries(first.states)) {
        const key = part + '/' + tag,
          y = second.states[tag];
        if (
          x.steps !== y.steps ||
          x.trial.phase !== y.trial.phase ||
          !matching(x.trial, y.trial) ||
          !same(x.history, y.history)
        )
          mismatch.push(key);
        if (!same(x.trial, y.trial) || !same(x.eye, y.eye)) extras.push(key);
        images[key] = await frameDiff(
          page,
          ...[web, desktop].map((host) => join(out, host, key + '.png')),
        );
      }
    }
    const values = Object.values(images).map((d) => d.mae);
    const mean = +(values.reduce((sum, v) => sum + v, 0) / values.length).toFixed(4);
    const max = Math.max(...values);
    const failed = Object.entries(checks).flatMap(([host, list]) =>
      Object.keys(list)
        .filter((k) => !list[k])
        .map((k) => host + '/' + k),
    );
    const report = { web, desktop, playable, checks, failed, mismatch, extras, mean, max, images };
    console.log(
      web,
      'frames',
      values.length,
      'mean',
      mean,
      'max',
      max,
      'failed',
      failed,
      'different states',
      mismatch,
      'extra fields/eye',
      extras,
    );
    items.push(report);
    if (failed.length || mismatch.length || extras.length) success = false;
  }
  write(join(out, 'summary.json'), JSON.stringify(items, null, 2) + '\n');
} finally {
  await browser.close();
}
if (!success) process.exitCode = 1;
