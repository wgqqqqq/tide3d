// Smoke-test both macOS game loops at their normal cadence. Only the host's
// readback poll sends key edges. No calls to step(), render() or draw().
import { mkdirSync, mkdtempSync, rmSync, writeFileSync as write } from 'node:fs';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import { native } from '../capture-run.mjs';
import { webkit, removeWebkitProfile } from './webkit.mjs';
import { out, html, build } from './build.mjs';

function keys(scene) {
  const native = globalThis.__tideHost?.native;
  function key(k, on) {
    const code = 'Key' + k;
    if (native) globalThis.__keyboard(code, on);
    else
      dispatchEvent(
        new KeyboardEvent(on ? 'keydown' : 'keyup', { code, key: k.toLowerCase(), bubbles: true }),
      );
  }
  const start = Date.now();
  const plan = [
    [0.4, '', 'hero'],
    [0.6, 'G'],
    [0.78, ''],
    [1.15, 'A'],
    [1.44, ''],
    [1.65, '', 'left'],
    [1.86, 'D'],
    [2.05, ''],
    [2.25, 'E'],
    [2.42, ''],
    [2.48, '', 'shield'],
    [2.56, 'P'],
    [2.82, ''],
    [2.95, 'G'],
    [3.19, ''],
    [3.28, '', 'paused'],
    [3.66, '', 'still'],
    [3.9, 'G'],
    [4.08, ''],
    [4.45, '', 'moving'],
    [4.8, 'R'],
    [5.01, ''],
    [5.3, '', 'reset'],
  ];
  let held = '';
  function poll() {
    const elapsed = (Date.now() - start) / 1000;
    if (!plan.length || elapsed < plan[0][0]) return null;
    const [, next, capture] = plan.shift();
    if (held !== next) {
      if (held) key(held, false);
      if (next) key(next, true);
      held = next;
    }
    return capture
      ? { capture, done: !plan.length, elapsed, trial: { ...scene.userData.trial } }
      : null;
  }
  Object.defineProperty(globalThis, '__tideReplayProbe', { get: poll, set() {} });
}

async function run(pure) {
  const host = pure ? 'webkit' : 'metal';
  const dir = join(out, 'live', host);
  mkdirSync(dir, { recursive: true });
  const profile = mkdtempSync(join(dir, 'profile-'));
  try {
    const { bundle, buildId } = await build(pure, keys);
    const report = pure
      ? await webkit(dir, bundle, profile, html(true))
      : native(dir, bundle, profile, false);
    write(join(dir, 'result.json'), JSON.stringify({ host, buildId, ...report }, null, 2) + '\n');
    const { hero, left, shield, paused, still, moving, reset } = Object.fromEntries(
      Object.entries(report.states).map(([tag, s]) => [tag, s.trial]),
    );
    assert.equal(hero.phase, 'ready');
    assert.equal(left.lane, -1);
    assert.ok(shield.lane === 0 && shield.shield > 0);
    assert.equal(paused.phase, 'pause');
    assert.equal(paused.tick, still.tick);
    assert.ok(moving.phase === 'play' && moving.tick > still.tick);
    assert.equal(reset.phase, 'ready');
    console.log(host, 'pause', still.tick, 'resumed', moving.tick, 'reset', reset.tick);
  } finally {
    if (pure) removeWebkitProfile(profile);
    rmSync(profile, { recursive: true, force: true });
  }
}
for (const host of process.argv.length > 2 ? process.argv.slice(2) : ['webkit', 'metal']) {
  assert.ok(['webkit', 'metal'].includes(host));
  try {
    await run(host === 'webkit');
  } catch (e) {
    console.error(e);
    process.exitCode = 1;
  }
}
