// Interactive captures wait for screenshots between commands. Isolate simulation
// parity by replaying the same input at the same tick on both backends.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { build, run } from '../../agent/host.mjs';

const root = resolve('target/emberwatch-fixed');
mkdirSync(root, { recursive: true });
const dir = mkdtempSync(join(root, 'run-'));
console.log(dir);
const events = [];
function hold(action, start, end = start + 1) {
  events.push({ tick: start, action, pressed: true }, { tick: end, action, pressed: false });
}
hold('up', 1, 218);
hold('interact', 1, 218);
hold('down', 219, 352);
hold('hearth', 355);
hold('place', 357);
hold('up', 360, 373);
hold('left', 376, 424);
hold('lantern', 426);
hold('place', 428);
hold('right', 431, 527);
hold('lantern', 529);
hold('place', 531);
hold('left', 534, 583);
hold('attack', 631, 5160);
events.sort((a, b) => a.tick - b.tick);
writeFileSync(join(dir, 'route.json'), JSON.stringify({ version: 1, events }, null, 2));
const { bundle, buildId } = await build('examples/emberwatch/main.ts');
const report = { buildId, ticks: 5160, seed: 11 };
for (const host of ['web', 'macos']) {
  const { snapshots, png, profile } = await run({
    host,
    bundle,
    seed: report.seed,
    ticks: report.ticks,
    frames: 1,
    capture: true,
    events,
  });
  const final = snapshots.at(-1).components.run;
  report[host] = final;
  writeFileSync(join(dir, host + '.png'), png);
  console.log(
    host,
    profile.backend,
    final.phase,
    final.frame,
    final.kills,
    final.hp,
    final.hearthHp,
  );
}
writeFileSync(join(dir, 'report.json'), JSON.stringify(report, null, 2));
assert.deepEqual(report.web, report.macos);
assert.equal(report.web.phase, 'won');
assert.equal(report.web.frame, report.ticks);
assert.equal(report.web.kills, 24);
console.log('Verified matching final run components');
