import { run, out } from './harness.mjs';
import { opening, finish, reserve, cancel, complete } from './routes.mjs';
import assert from 'node:assert/strict';
import { writeFileSync as write } from 'node:fs';
import { join } from 'node:path';

const [which = 'all', version = 'v2', suite = 'story'] = process.argv.slice(2);
const hosts = ['three', 'webkit', 'web', 'metal'];
assert.ok(['v1', 'v2'].includes(version));
assert.ok(suite === 'story' || (suite === 'change' && version === 'v2'));
const plan =
  suite === 'story'
    ? [
        ['before', opening],
        ['after', finish],
      ]
    : [
        ['legacy', opening, 'v1'],
        ['upgrade', reserve],
        ['resume', cancel],
        ['finish', complete],
      ];
const selected = which === 'all' ? hosts : which.split(',');
let ok = true;
for (const host of selected) {
  assert.ok(hosts.includes(host));
  try {
    const result = await run(host, version, suite, plan);
    const checks = {};
    const phases = result.parts.map((p) =>
      Object.fromEntries(Object.entries(p.states).map(([k, v]) => [k, v.trial])),
    );
    const [a, b, c, d] = phases;
    const base = a.hero;
    checks.start = base.outcome === 'play' && base.stock > 0 && !base.mine && !base.heater;
    checks.obstacle = a.approach.x > base.x + 2 && Math.abs(a.approach.x - a.blocked.x) < 0.01;
    checks.mine = a.startmine.mine && !a.startmine.heater && a.startmine.stock === 0;
    checks.transit = a.cargo.cargo > 0 && a.save.cargo > 0 && a.save.tick > a.cargo.tick;
    // WebGL saves in the key handler, the Game version commits the save
    // during the input step. Observe both boundaries instead of allowing drift.
    const pure = host === 'three' || host === 'webkit';
    const resumed = (i, key) => {
      const saved = result.parts[i].states[key];
      const save = pure ? saved.before : saved.trial;
      const reload = result.parts[i + 1].states.reload.before;
      return (
        reload.tick === save.tick &&
        save.stock === reload.stock &&
        save.cargo === reload.cargo &&
        save.bot === reload.bot &&
        save.mine === reload.mine &&
        save.heater === reload.heater &&
        Math.abs(save.heat - reload.heat) < 0.1 &&
        Math.abs(save.x - reload.x) < 0.01 &&
        Math.abs(save.z - reload.z) < 0.01
      );
    };
    checks.relaunch = resumed(0, 'save');
    checks.receipt = b.supply.stock >= base.stock && b.supply.tick > b.reload.tick;
    checks.online = b.both.mine && b.both.heater && b.both.stock === b.supply.stock - base.stock;
    if (suite === 'story') {
      checks.storm = b.storm.storm && !b.night.storm && b.late.storm && b.storm.heat < base.heat;
      checks.outside = b.away.z > b.storm.z + 1 && b.away.heat !== b.storm.heat;
      const bot = new Set(
        Object.values(result.parts[1].states).flatMap((v) => v.history.map((t) => t.bot)),
      );
      checks.automation =
        bot.size >= 3 && b.night.tick > b.away.tick && b.night.stock + b.night.cargo > 0;
      checks.win = b.win.outcome === 'win' && b.win.tick === 10800 && b.win.heat > 0;
      const fresh = (s) =>
        s.tick < 10 &&
        s.stock === base.stock &&
        !s.mine &&
        !s.heater &&
        s.cargo === 0 &&
        s.outcome === 'play';
      checks.restart = fresh(b.reset) && fresh(b.fresh) && fresh(b.again);
      checks.alternate =
        b.startheater.heater &&
        !b.startheater.mine &&
        b.startheater.stock === 0 &&
        b.reserve.cargo > 0;
      checks.loss = b.loss.outcome === 'loss' && b.loss.heat <= 0 && b.loss.tick < 10800;
    } else {
      checks.migrate =
        b.reload.reserved === 0 && b.reload.repairs === 0 && b.reload.emergency === 'idle';
      checks.noOverdraft = b.empty.stock === 0 && !b.empty.reserved && b.empty.emergency === 'idle';
      checks.book = b.booked.reserved === 1 && b.booked.stock === b.available.stock - 1;
      checks.double = b.twice.stock === b.booked.stock && b.twice.reserved === 1;
      checks.persist =
        resumed(1, 'booksave') &&
        b.booksave.reserved === 1 &&
        c.reload.reserved === 1 &&
        c.reload.emergency === b.booksave.emergency;
      checks.refund =
        c.cancel.stock === c.reload.stock + 1 &&
        c.cancel.reserved === 0 &&
        c.cancel.emergency === 'idle';
      checks.once = c.repeat.stock === c.cancel.stock && c.repeat.reserved === 0;
      checks.neworder = c.neworder.reserved === 1 && c.neworder.stock === c.repeat.stock - 1;
      checks.continue =
        resumed(2, 'continue') && d.reload.reserved === 1 && d.reload.emergency === 'active';
      checks.warm = d.complete.heat > c.neworder.heat && d.complete.emergency === 'idle';
      const delay = d.complete.tick - c.neworder.tick;
      checks.complete =
        d.complete.repairs === 1 && d.complete.reserved === 0 && delay >= 359 && delay <= 1200;
      checks.after =
        d.latecancel.stock === d.complete.stock &&
        d.latecancel.repairs === 1 &&
        d.latecancel.reserved === 0;
      checks.busy =
        d.busy.cargo > 0 &&
        d.queue.reserved === 1 &&
        d.queue.emergency === 'queued' &&
        d.queue.stock === d.busy.stock - 1 &&
        d.queue.cargo === d.busy.cargo;
      checks.preserve =
        d.unqueue.reserved === 0 &&
        d.unqueue.cargo === d.busy.cargo &&
        d.unqueue.stock === d.busy.stock;
      checks.reset =
        d.reset.reserved === 0 && d.reset.repairs === 0 && d.reset.stock === base.stock;
    }
    write(join(out, version, host, suite, 'checks.json'), JSON.stringify(checks, null, 2) + '\n');
    const failed = Object.keys(checks).filter((k) => !checks[k]);
    console.log(host, version, suite, Object.keys(checks).length, 'checks, failed:', failed);
    if (failed.length) ok = false;
  } catch (e) {
    console.error(host, version, suite, e);
    ok = false;
  }
}
if (!ok) process.exitCode = 1;
