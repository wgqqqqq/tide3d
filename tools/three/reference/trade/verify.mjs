// Run after obtaining both sets of captures. Paired images use the same tick,
// camera, animation pose and simulation. Each game run includes a full host restart.
import { join } from 'node:path';
import { readFileSync as read, writeFileSync as write } from 'node:fs';
import assert from 'node:assert/strict';
import { launch } from '../../../compare/browser.mjs';
import { frameDiff } from '../capture-run.mjs';

const root = 'target/trade',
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
    const images = {};
    for (const tag of Object.keys({ ...web.before.states, ...web.after.states })) {
      images[tag] = await frameDiff(
        page,
        join(folder, 'web', tag + '.png'),
        join(folder, 'macos', tag + '.png'),
      );
    }
    assert.equal(Object.keys(images).length, 14);
    const { result, finish } = web.after.states;
    const { fleet } = web.before.states;
    summary[policy] = {
      playable: web.playable,
      pairs: Object.keys(images).length,
      images,
      first: result.trade.last,
      goal: result.trade.goal,
      fleet: fleet.trade.carriers,
      won: finish.trade.won,
      delivered: finish.trade.delivered,
      decisions: finish.trade.decisions,
      credits: finish.trade.credits,
      profit: finish.trade.profit,
      merchants: finish.trade.sites,
    };
  }
  assert.equal(summary.mill.playable, summary.yard.playable);
  assert.notEqual(summary.mill.first, summary.yard.first);
  assert.ok(
    summary.mill.delivered < summary.yard.delivered && summary.mill.profit < summary.yard.profit,
  );
  console.log(summary);
  write(join(root, 'summary.json'), JSON.stringify(summary, null, 2) + '\n');
} finally {
  await browser.close();
}
