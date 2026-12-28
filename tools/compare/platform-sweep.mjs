// After building the four targets, collect balanced samples without overlapping GPU work.
import { execFileSync } from 'node:child_process';
import { copyFile, mkdir } from 'node:fs/promises';
import assert from 'node:assert/strict';
import { advanced } from './advanced.mjs';

const [ios, android] = process.argv.slice(2);
assert(
  /^[a-f0-9-]{36}$/i.test(ios) && /^emulator-\d+$/.test(android),
  'Usage: node tools/compare/platform-sweep.mjs IOS_UDID emulator-PORT',
);
const run = (script, args, env = process.env) =>
  execFileSync(process.execPath, ['tools/compare/' + script + '.mjs', ...args], {
    env,
    stdio: 'inherit',
  });
const dirs = [];
for (const [rotation, hosts] of [
  ['ios', 'android', 'macos', 'web'],
  ['web', 'macos', 'android', 'ios'],
  ['android', 'web', 'ios', 'macos'],
].entries()) {
  console.log('Sweep', rotation + 1, 'of 3');
  const root = 'target/platforms/';
  const snapshot = root + 'sweep-' + rotation;
  for (const host of hosts) {
    run('platforms', [host, { ios, android }[host] ?? ''], {
      ...process.env,
      TIDE_SWEEP: String(rotation),
    });
    if (rotation === 2) continue;
    const copy = (f) => copyFile(root + host + '/' + f, snapshot + '/' + host + '/' + f);
    await mkdir(snapshot + '/' + host, { recursive: true });
    for (const name of Object.keys(advanced)) {
      await copy(name + '.json');
      for (const mode of ['auto', 'direct', 'gpu']) {
        for (const tick of [90, 221, 420]) await copy([name, mode, tick].join('-') + '.rgba');
      }
    }
  }
  if (rotation !== 2) dirs.push(snapshot);
}
run('platform-report', dirs);
run('platform-smoke', []);
