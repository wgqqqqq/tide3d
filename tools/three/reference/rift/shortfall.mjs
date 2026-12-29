// Independent controls. Reach the end alive with only five of six cores.
// The race code is never informed about this route.
import { readFileSync, writeFileSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import { build, html, out } from './build.mjs';
import { native, captureWeb } from '../capture-run.mjs';
import { webkit, removeWebkitProfile } from './webkit.mjs';
const plans = JSON.parse(readFileSync(new URL('./shortfall.json', import.meta.url)));
for (const host of process.argv.length > 2
  ? process.argv.slice(2)
  : ['three', 'web', 'metal', 'webkit']) {
  const pure = ['three', 'webkit'].includes(host);
  const controls = plans[pure ? 'three' : 'tide'];
  const commands = [
    [0, '', 'hero'],
    [1, 'G'],
  ];
  let now = 0;
  for (const [tick, key] of controls) {
    assert.ok(tick > now && tick < 3600);
    commands.push([tick - now, ''], [1, key]);
    now = tick + 1;
  }
  commands.push([3600 - now, '', 'shortfall'], [1, 'R', 'restart']);
  const { bundle, buildId } = await build(pure, commands);
  const folder = join(out, host, 'shortfall');
  mkdirSync(folder, { recursive: true });
  const profile = mkdtempSync(join(folder, 'profile-'));
  try {
    const result =
      host === 'metal'
        ? native(folder, bundle, profile, false)
        : host === 'webkit'
          ? await webkit(folder, bundle, profile, html(true))
          : await captureWeb(folder, bundle, pure, profile, html(pure));
    writeFileSync(
      join(folder, 'result.json'),
      JSON.stringify({ buildId, ...result }, null, 2) + '\n',
    );
    const s = result.states.shortfall.trial;
    console.log(host, s.tick, s.phase, s.hp, s.cores);
    assert.ok(s.tick === 3600 && s.phase === 'loss' && s.hp > 0 && s.cores === 5);
    assert.equal(result.states.restart.trial.phase, 'ready');
  } catch (e) {
    console.error(e);
    process.exitCode = 1;
  } finally {
    if (host === 'webkit') removeWebkitProfile(profile);
    rmSync(profile, { recursive: true, force: true });
  }
}
