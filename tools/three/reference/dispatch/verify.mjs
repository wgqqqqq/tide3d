// Run after obtaining both sets of captures. Paired images use the same tick,
// camera, animation pose and simulation. Only the spotlight is switched off.
import { join } from 'node:path';
import { readFileSync as read, writeFileSync as write } from 'node:fs';
import assert from 'node:assert/strict';
import { launch } from '../../../compare/browser.mjs';
import { frameDiff } from '../capture-run.mjs';

const root = 'target/dispatch',
  browser = await launch(),
  summary = {};
try {
  const page = await browser.newPage();
  for (const policy of ['yard', 'mill']) {
    const folder = join(root, policy);
    const [web, macos] = ['web', 'macos'].map((p) =>
      JSON.parse(read(join(folder, p, 'result.json'), 'utf8')),
    );
    assert.equal(web.buildId, macos.buildId);
    assert.equal(web.playable, macos.playable);
    assert.equal(macos.before.backend, 'Metal');
    assert.equal(macos.after.backend, 'Metal');
    assert.match(web.before.backend, /^WebGPU/);
    for (const part of ['before', 'after']) assert.deepEqual(web[part].states, macos[part].states);
    const report = {},
      images = {};
    for (const tag of Object.keys({ ...web.before.states, ...web.after.states })) {
      images[tag] = await frameDiff(
        page,
        join(folder, 'web', tag + '.png'),
        join(folder, 'macos', tag + '.png'),
      );
    }
    assert.equal(Object.keys(images).length, 14);
    for (const host of ['web', 'macos']) {
      const dir = join(folder, host),
        delta = await frameDiff(page, join(dir, 'approach.png'), join(dir, 'dark.png'));
      assert.ok(delta.pixelsOver2 > 100, 'No visible change when disabling the dispatch light');
      report[host] = delta;
    }
    const data = web.after.states.result.dispatch;
    summary[policy] = {
      playable: web.playable,
      pairs: Object.keys(web.before.states).length + Object.keys(web.after.states).length,
      spotLight: report,
      images,
      goal: data.goal,
      result: data.last,
      credits: data.credits,
      spent: data.spent,
      offsite: data.offsite,
    };
  }
  assert.equal(summary.mill.playable, summary.yard.playable);
  assert.notEqual(summary.mill.credits, summary.yard.credits);
  console.log(summary);
  write(join(root, 'summary.json'), JSON.stringify(summary, null, 2) + '\n');
} finally {
  await browser.close();
}
