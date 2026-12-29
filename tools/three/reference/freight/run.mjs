import { resolve, join } from 'node:path';
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync as write,
  readFileSync as read,
} from 'node:fs';
import assert from 'node:assert/strict';
import { native, captureWeb } from '../capture-run.mjs';
import { hosts, build, isGL, shell } from './build.mjs';
const root = resolve(process.env.FREIGHT_OUT || 'target/freight');
const [mode = 'voyage', select = 'all', list = '48', round = '1'] = process.argv.slice(2);
assert.ok(['voyage', 'load', 'soak'].includes(mode));
const save = (path, data) => write(path, JSON.stringify(data, null, 2) + '\n');
const num = (x) => +x.toFixed(3);
export function stats(frames) {
  const length = mode === 'soak' ? 1800 : 180;
  assert.equal(frames.length, length);
  const times = frames.map((row) => row[0]).sort((x, y) => x - y);
  assert.ok(times.every((x) => Number.isFinite(x) && x > 0));
  const avg = (i) => frames.reduce((a, row) => a + row[i], 0) / frames.length;
  const at = (q) => times[Math.ceil(length * q) - 1];
  const fps = 1000 / avg(0),
    p95 = at(0.95),
    p99 = at(0.99);
  const range = (i) => [Math.min(...frames.map((a) => a[i])), Math.max(...frames.map((a) => a[i]))];
  return {
    fps: num(fps),
    p50: num(at(0.5)),
    p95: num(p95),
    p99: num(p99),
    max: num(at(1)),
    over25: times.filter((v) => v > 25).length,
    update: num(avg(1)),
    draw: num(avg(2)),
    active: range(3),
    moving: range(4),
    yielding: range(5),
    visible: range(6),
    submitted: range(7),
    deliveries: range(8),
    detours: range(9),
    cells: range(11),
    pass: fps >= 59.5 && p95 <= 17.5 && p99 <= 25,
  };
}
async function run(host, count) {
  const dir = join(root, mode, String(count), round, host);
  mkdirSync(dir, { recursive: true });
  const { bundle, buildId } = await build(host, count, mode);
  const profile = mkdtempSync(join(dir, 'profile-'));
  try {
    console.log(new Date().toISOString(), host, count, mode, round);
    const start = (cold) =>
      host === 'macos'
        ? native(dir, bundle, profile, cold)
        : captureWeb(dir, bundle, isGL(host), mode === 'voyage' ? profile : null, shell(host));
    const data = await start(false);
    Object.assign(data, { host, count, buildId, mode, round });
    const s = data.states;
    if (mode === 'voyage') {
      const restart = await start(true);
      Object.assign(s, restart.states);
      console.log(host, JSON.stringify(s.home?.shipping));
      save(join(dir, 'result.json'), data);
      assert.ok(s.blocked.harbor.blocked > 0 && !s.blocked.harbor.broken);
      assert.ok(s.breach.harbor.broken && s.overview.shipping.overview);
      const h = s.home.shipping,
        r = s.reload.shipping;
      assert.ok(h.active === count && h.tick === 634 && h.checkpoint === 634);
      assert.ok(
        h.deliveries === h.settled &&
          h.contracts >= 1 &&
          h.detours > 0 &&
          h.level === 2 &&
          h.closed,
      );
      assert.ok(s.away.shipping.awayDeliveries > 0 && !s.away.harbor.inPort);
      assert.ok(s.home.harbor.inPort && s.home.harbor.visits > 1);
      assert.ok(
        r.tick === h.tick + 1 && r.checkpoint === h.tick && r.closed && s.reload.harbor.broken,
      );
      assert.equal(r.credits, h.credits + 8 * r.delivered);
      assert.equal(r.deliveries, h.deliveries + r.delivered);
      assert.ok(!s.reset.shipping.closed && !s.reset.harbor.broken && s.reset.shipping.level === 1);
    } else {
      const { frames, shipping, harbor } = s.hero;
      assert.equal(shipping.active, count);
      assert.ok(shipping.closed && shipping.overview && harbor.broken && !harbor.inPort);
      assert.equal(shipping.tick, mode === 'soak' ? 1901 : 281);
      if (mode === 'soak') {
        assert.ok(
          shipping.checkpoint === 1800 && shipping.awayDeliveries > 0 && harbor.visits >= 3,
        );
      }
      data.metrics = stats(frames);
      assert.ok(data.metrics.cells[1] > data.metrics.cells[0]);
      assert.ok(frames.every((row) => row[3] === count));
      if (count >= 48)
        assert.ok(
          shipping.deliveries > 0 &&
            shipping.detours > 0 &&
            new Set(frames.map((row) => row[10])).size >= 180,
        );
      console.log(host, count, JSON.stringify(data.metrics));
    }
    save(join(dir, 'result.json'), data);
  } finally {
    rmSync(profile, { recursive: true, force: true });
  }
}
for (const count of list.split(',').map(Number)) {
  for (const host of select === 'all' ? hosts : select.split(',')) {
    await run(host, count);
  }
}
