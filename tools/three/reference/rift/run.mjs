import { writeFileSync as write, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import { native, captureWeb } from '../capture-run.mjs';
import { webkit, removeWebkitProfile } from './webkit.mjs';
import { check, html, build, out } from './build.mjs';
import { plan, route } from './routes.mjs';

async function run(host) {
  const pure = host === 'three' || host === 'webkit';
  const folder = join(out, host);
  mkdirSync(folder, { recursive: true });
  const file = join(folder, 'result.json');
  const profile = mkdtempSync(join(folder, 'profile-'));
  const report = { host, parts: {} };
  try {
    check(pure);
    report.playable = (await build(pure)).buildId;
    report.keys = route(pure);
    const { checkpoint, parts } = plan(report.keys);
    report.checkpoint = checkpoint;
    for (const [name, commands] of Object.entries(parts)) {
      const dir = join(folder, name);
      mkdirSync(dir, { recursive: true });
      const labels = commands.flatMap(([, , tag]) => (tag ? [tag] : []));
      assert.equal(labels.length, new Set(labels).size);
      assert.ok(commands.at(-1)[2] && labels.every((tag) => /^[a-z0-9-]+$/.test(tag)));
      const { bundle, buildId } = await build(pure, commands);
      const result =
        host === 'metal'
          ? native(dir, bundle, profile, name !== 'drive')
          : host === 'webkit'
            ? await webkit(dir, bundle, profile, html(pure))
            : await captureWeb(dir, bundle, pure, profile, html(pure));
      report.parts[name] = { buildId, ...result };
      assert.deepEqual(Object.keys(result.states), labels);
      for (const [tag, { trial: s }] of Object.entries(result.states))
        console.log(
          host,
          name,
          tag,
          s.phase,
          s.tick,
          s.lane,
          s.hp,
          s.cores,
          s.score,
          s.blocks,
          s.shield,
          s.cooldown,
        );
      write(file, JSON.stringify(report, null, 2) + '\n');
    }
    report.complete = true;
  } catch (e) {
    report.error = String(e);
    throw e;
  } finally {
    write(file, JSON.stringify(report, null, 2) + '\n');
    if (host === 'webkit') removeWebkitProfile(profile);
    rmSync(profile, { recursive: true, force: true });
  }
}

const hosts = ['three', 'web', 'webkit', 'metal'];
for (const host of process.argv.length > 2 ? process.argv.slice(2) : hosts) {
  assert.ok(hosts.includes(host));
  try {
    await run(host);
  } catch (error) {
    console.error(host, error);
    process.exitCode = 1;
  }
}
