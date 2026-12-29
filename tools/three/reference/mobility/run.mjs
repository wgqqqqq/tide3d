import { join } from 'node:path';
import { writeFileSync as write, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import assert from 'node:assert/strict';
import { native, captureWeb } from '../capture-run.mjs';
import { webkit, removeWebkitProfile } from '../rift/webkit.mjs';
import { runtimeFiles, out, build, check, html, hosts, upstream, names } from './build.mjs';
const args = process.argv.slice(2);
for (const a of args) assert.ok(hosts.includes(a) || Object.hasOwn(names, a), 'Unknown case ' + a);
const choose = (list) =>
  list.some((i) => args.includes(i)) ? list.filter((i) => args.includes(i)) : list;
for (const game of choose(Object.keys(names))) {
  check(game);
  for (const host of choose(hosts)) {
    const pure = upstream(host),
      dir = join(out, game, host);
    mkdirSync(dir, { recursive: true });
    const folder = mkdtempSync(join(dir, 'profile-'));
    const start = Date.now();
    const report = { game, host, runtime: runtimeFiles(host) };
    try {
      report.playable = (await build(game, pure)).buildId;
      const { bundle, buildId } = await build(game, pure, true);
      const result =
        host === 'metal'
          ? native(dir, bundle, folder, false)
          : host === 'webkit'
            ? await webkit(dir, bundle, folder, html(game, true))
            : await captureWeb(dir, bundle, pure, folder, html(game, pure));
      Object.assign(report, { buildId }, result);
      const end = Object.values(result.states).at(-1);
      assert.ok(end.done);
      assert.equal(end.costs.length, 90);
      for (const [key, { trial: s }] of Object.entries(result.states))
        console.log(
          game,
          host,
          key,
          s.state,
          s.ticks ?? s.tick,
          s.place ?? s.delivered,
          s.closed,
          s.flow?.waiting ?? s.waiting,
          s.barrierHits ?? s.agents,
        );
      report.complete = true;
      console.log('Done', game, host, Date.now() - start);
    } catch (e) {
      report.error = String(e);
      console.error(e);
      process.exitCode = 1;
    } finally {
      write(join(dir, 'result.json'), JSON.stringify(report, null, 2) + '\n');
      if (host === 'webkit') removeWebkitProfile(folder);
      rmSync(folder, { recursive: true, force: true });
    }
  }
}
