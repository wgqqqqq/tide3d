// Full-batch acceptance. A partial report remains usable for single-case debugging.
import { pathToFileURL } from 'node:url';
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import { launch } from '../../compare/browser.mjs';
import { variationsFor } from './checks.mjs';
import { root, cases } from './assets.mjs';
const data = JSON.parse(readFileSync(root + '/matrix.json', 'utf8'));
const tested = data.rows.filter((r) => r.results);
assert.equal(tested.length, cases.length);
for (const row of tested) {
  const { id, results } = row;
  assert.deepEqual(
    results.map((x) => x.host),
    ['three', 'web', 'macos'],
    id,
  );
  assert.ok(row.tideDiff, id);
  assert.ok(results[2].surface && results[2].offscreenFrames === 0, id);
  for (const [i, x] of results.entries()) {
    const label = id + ' ' + x.host;
    assert.equal(x.interaction, 'pass', label);
    assert.ok(['partial', 'pass'].includes(x.status), label);
    if (i) assert.ok(x.sameAction && x.baseline && x.diff, label);
    if (x.effect) assert.ok(x.effectDiff?.pixelsOver2 > 0, label);
    if (x.actionCaptured && i) assert.ok(x.actionDiff, label);
  }
}
const sky = tested.findIndex((r) => r.id === 'webgl_animation_keyframes');
for (const r of tested)
  for (const mode of variationsFor(r.id)) {
    assert.ok(r.variantDiff?.[mode]);
    for (const [i, x] of r.results.entries()) {
      assert.ok(x.responses?.[mode]?.pixelsOver2 > 0);
      if (i) assert.ok(x.variantDiff?.[mode]);
    }
  }
const browser = await launch(),
  errors = [];
try {
  const p = await browser.newPage({ viewport: { width: 1480, height: 1020 } });
  p.on('pageerror', (e) => errors.push(String(e)));
  await p.goto(pathToFileURL(root + '/index.html').href);
  assert.equal(await p.locator('#views button').count(), tested.length);
  let frames = 0;
  for (let i = 0; i < tested.length; i++) {
    await p.locator('#views button').nth(i).click();
    const n = await p.locator('#details button').count();
    if (variationsFor(tested[i].id).length) assert.equal(n, 2 + variationsFor(tested[i].id).length);
    if (tested[i].focus)
      for (const result of tested[i].results.slice(1))
        assert.deepEqual(Object.keys(result.regions), Object.keys(tested[i].focus));
    for (let k = 0; k < Math.max(1, n); k++) {
      if (k) await p.locator('#details button').nth(k).click();
      const sizes = await p.locator('#details img').evaluateAll((xs) =>
        Promise.all(
          xs.map(async (x) => {
            await x.decode();
            return [x.naturalWidth, x.naturalHeight];
          }),
        ),
      );
      assert.deepEqual(sizes, Array(3).fill([768, 512]));
      frames += sizes.length;
    }
  }
  if (data.nodeSurfaces) {
    await p.locator('#nodes summary').click();
    for (const button of await p.locator('#nodeModes button').all()) {
      await button.click();
      const sizes = await p.locator('#nodeShots img').evaluateAll((xs) =>
        Promise.all(
          xs.map(async (x) => {
            await x.decode();
            return [x.naturalWidth, x.naturalHeight];
          }),
        ),
      );
      assert.deepEqual(sizes, Array(3).fill([640, 400]));
    }
    await p.locator('#nodes summary').click();
  }
  const pick = async (i) => p.locator('#sets button').nth(i).click();
  for (const [i, sign] of [
    [1, -1],
    [2, 1],
  ]) {
    await pick(i);
    const expected = tested.filter((r) =>
      r.results.slice(1).some((x) => x.baseline.delta * sign > 0),
    ).length;
    assert.equal(await p.locator('#count').textContent(), expected + ' 项');
  }
  await pick(4);
  assert.equal(await p.locator('#body tr').count(), data.rows.length);
  await pick(0);
  await p.locator('#views button').nth(sky).click();
  await p.locator('#details img').first().click();
  await p.locator('#zoom').click();
  await p.evaluate(() => window.scrollTo(0, 0));
  await p.screenshot({ path: root + '/dashboard.png' });
  await p.locator('#analysis summary').click();
  await p.locator('#focus').selectOption({ index: 1 });
  await p.waitForFunction(() => document.getElementById('wipe').width === 205);
  await p.locator('#focus').selectOption('');
  await p.waitForFunction(() => document.getElementById('wipe').width === 768);
  await p.locator('#pair').selectOption('02');
  await p.locator('#compareBar').fill('25');
  await p.waitForFunction(
    () =>
      document.getElementById('selection').textContent.includes('Metal') &&
      document.getElementById('wipe').getContext('2d').getImageData(192, 40, 1, 1).data[0] === 255,
  );
  await p.locator('#heat').check();
  await p.waitForFunction(() => document.getElementById('compareBar').hidden);
  await p.locator('#pair').selectOption('12');
  await p.locator('#details button').nth(3).click();
  await p.waitForFunction(
    () =>
      document.getElementById('wipe').getContext('2d').getImageData(100, 40, 1, 1).data[3] === 255,
  );
  assert.deepEqual(errors, []);
  console.log({ cases: tested.length, frames, errors });
} finally {
  await browser.close();
}
