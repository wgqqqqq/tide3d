// Real host clocks. Only synthesize key edges and report the rendered states.
// The observer never replaces the game's animation loop, step or renderer.
import { build, webkit, out } from './harness.mjs';
import { native } from '../capture-run.mjs';
import { writeFileSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import assert from 'node:assert/strict';
import { join } from 'node:path';
function control(scene, pure) {
  const start = Date.now();
  const plan = [
    [0.55, pure ? 'A' : 'D'],
    [2, ''],
    [2.25, 'E'],
    [2.5, ''],
    [pure ? 27 : 22, pure ? 'D' : 'A'],
    [pure ? 30 : 25, ''],
    [pure ? 30.3 : 25.3, 'E'],
    [pure ? 30.55 : 25.55, ''],
    ...(!pure
      ? [70, 95, 120, 143, 165].flatMap((t) => [
          [t, 'E'],
          [t + 0.2, ''],
        ])
      : []),
  ];
  const photos = [
    [0.4, 'hero'],
    [4, 'start'],
    [32, 'online'],
    [95, 'storm'],
    [165, 'last'],
  ];
  let held = '',
    restartAt;
  function key(k, pressed) {
    if (!k) return;
    const code = 'Key' + k;
    if (!pure) globalThis.__keyboard(code, pressed);
    else
      dispatchEvent(
        new KeyboardEvent(pressed ? 'keydown' : 'keyup', {
          code,
          key: k.toLowerCase(),
          bubbles: true,
        }),
      );
  }
  function poll() {
    const elapsed = (Date.now() - start) / 1000;
    const s = scene.userData.trial;
    const photo = (capture, done = false) => ({ capture, done, elapsed, trial: { ...s } });
    if (restartAt !== undefined) {
      if (elapsed >= restartAt && s.outcome !== 'play') key('R', true);
      if (s.outcome === 'play') {
        key('R', false);
        return photo('reset', true);
      }
      return null;
    }
    if (s.outcome !== 'play') {
      restartAt = elapsed + 1;
      return photo('end');
    }
    if (plan.length && s.tick >= plan[0][0] * 60) {
      key(held, false);
      held = plan.shift()[1];
      key(held, true);
    }
    if (photos.length && s.tick >= photos[0][0] * 60) return photo(photos.shift()[1]);
    return null;
  }
  Object.defineProperty(globalThis, '__tideReplayProbe', { get: poll, set() {} });
}
const host = process.argv[2];
assert.ok(['metal', 'webkit'].includes(host));
const pure = host === 'webkit',
  dir = join(out, 'live', host);
mkdirSync(dir, { recursive: true });
const tags = ['hero', 'start', 'online', 'storm', 'last', 'end', 'reset'];
for (const tag of tags)
  for (const suffix of ['.png', '.json', '.rgba']) rmSync(join(dir, tag + suffix), { force: true });
const profile = mkdtempSync(join(dir, 'profile-'));
try {
  const { bundle } = await build(pure, 'v2', control.toString(), true);
  writeFileSync(join(dir, 'expected.json'), JSON.stringify(tags));
  const result = pure ? webkit(dir, bundle, randomUUID()) : native(dir, bundle, profile, false);
  writeFileSync(join(dir, 'log.json'), JSON.stringify(result, null, 2) + '\n');
  const { start, online, end, reset } = result.states;
  assert.equal(start.trial.heater, pure);
  assert.ok(online.trial.heater && online.trial.mine);
  assert.equal(end.trial.outcome, 'win');
  assert.equal(end.trial.tick, 10800);
  assert.ok(reset.trial.tick < 90 && !reset.trial.heater && !reset.trial.mine);
  console.log(host, end.elapsed, end.trial.heat);
} finally {
  rmSync(profile, { recursive: true, force: true });
}
