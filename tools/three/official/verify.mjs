// Full-batch acceptance. A partial report remains usable for single-case debugging.
import { pathToFileURL } from 'node:url';
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import { launch } from '../../compare/browser.mjs';
import { archive } from './archive.mjs';
import { variationsFor } from './checks.mjs';
import { root, cases, thirdBatch } from './assets.mjs';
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
  if (results[0].effect === 'ssr')
    for (const x of results.slice(1)) {
      assert.equal(x.evidence.reflectionPath, 'camera-reprojection');
      assert.equal(x.action.reflectionPath, 'camera-reprojection');
    }
  const windowed = process.env.OFFICIAL_WINDOW === '1';
  assert.equal(results[2].captureMode, windowed ? 'window' : 'headless', id);
  assert.equal(results[2].surface, windowed, id);
  assert.ok(
    windowed
      ? results[2].offscreenFrames === 0
      : results[2].offscreenFrames >= results[2].evidence.tick,
    id,
  );
  for (const [i, x] of results.entries()) {
    const label = id + ' ' + x.host;
    assert.equal(x.interaction, 'pass', label);
    assert.equal(x.changedLines, 0, label);
    assert.match(x.primaryPngHash, /^[a-f0-9]{64}$/, label);
    assert.ok(['partial', 'pass'].includes(x.status), label);
    if (process.env.OFFICIAL_PREVIOUS && !row.newEntry) {
      assert.match(x.replay.primaryPngHash, /^[a-f0-9]{64}$/, label);
      assert.ok(Number.isInteger(x.replay.changedPixels) && x.replay.changedPixels >= 0, label);
    }
    if (i) {
      assert.equal(!!x.baseline, !row.newEntry, label);
      assert.ok(x.sameAction && x.diff, label);
      assert.ok(
        Number.isInteger(x.diff.changedPixels) && x.diff.changedPixels >= x.diff.pixelsOver2,
        label,
      );
      assert.equal(x.visual === 'pass', x.diff.changedPixels === 0, label);
      for (const field of ['actionDiff', 'offDiff']) {
        const previous = x.baseline?.[field];
        if (previous)
          assert.equal(previous.delta, +(x[field].mae - previous.mae).toFixed(4), label);
      }
      if (row.batch >= 2) assert.ok(x.actionCaptured && x.actionDiff, label);
    }
    if (x.effect) {
      assert.ok(x.effectDiff?.pixelsOver2 > 0, label);
      if (i) {
        assert.equal(x.affected.pixels, results[0].effectDiff.pixelsOver2, label);
        assert.ok(Number.isFinite(x.affected.mae), label);
        if (x.replay) assert.ok(Number.isFinite(x.affected.previousMae), label);
      }
    }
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
  const p = await browser.newPage({ viewport: { width: 1480, height: 1300 } });
  p.on('pageerror', (e) => errors.push(String(e)));
  await p.goto(pathToFileURL(root + '/index.html').href);
  assert.equal(await p.locator('#views button').count(), tested.length);
  let frames = 0;
  for (let i = 0; i < tested.length; i++) {
    await p.locator('#views button').nth(i).click();
    const n = await p.locator('#details button').count();
    if (variationsFor(tested[i].id).length)
      assert.equal(
        n,
        1 +
          Number(tested[i].results.every((x) => x.actionCaptured)) +
          Number(tested[i].results.every((x) => x.effectDiff)) +
          variationsFor(tested[i].id).length,
      );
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
  let states = 0;
  for (const { name, labels, report } of data.experiments) {
    const panel = p.locator('#' + name);
    await panel.locator('summary').click();
    const buttons = await panel.locator('button').all();
    assert.equal(buttons.length, Object.keys(labels).length, name);
    for (const button of buttons) {
      await button.click();
      const sizes = await panel.locator('.shots img').evaluateAll((xs) =>
        Promise.all(
          xs.map(async (x) => {
            await x.decode();
            return [x.naturalWidth, x.naturalHeight];
          }),
        ),
      );
      assert.deepEqual(sizes, Array(3).fill([report.width, report.height]));
      states++;
    }
    await panel.locator('summary').click();
  }
  const pick = async (i) => p.locator('#sets button').nth(i).click();
  for (const [i, sign] of [
    [1, -1],
    [2, 1],
  ]) {
    await pick(i);
    const expected = tested.filter((r) =>
      r.results.slice(1).some((x) => x.baseline?.delta * sign > 0),
    ).length;
    assert.equal(await p.locator('#count').textContent(), expected + ' 项');
  }
  await pick(5);
  assert.equal(await p.locator('#body tr').count(), Object.keys(thirdBatch).length);
  await pick(6);
  assert.equal(await p.locator('#body tr').count(), tested.filter((r) => !r.newEntry).length);
  const areas = [...new Set(tested.flatMap((r) => r.areas))];
  assert.equal(areas.length, 4);
  for (const [i, area] of areas.entries()) {
    await pick(7 + i);
    assert.equal(
      await p.locator('#body tr').count(),
      tested.filter((r) => r.areas.includes(area)).length,
    );
  }
  if (process.env.OFFICIAL_PREVIOUS) {
    for (const [i, check] of [
      (r) => r.results.slice(1).some((x) => x.replay?.changedPixels > 0),
      (r) => r.results[0].replay?.changedPixels > 0,
    ].entries()) {
      await pick(7 + areas.length + i);
      assert.equal(await p.locator('#count').textContent(), tested.filter(check).length + ' 项');
    }
  }
  await pick(4);
  assert.equal(await p.locator('#body tr').count(), data.rows.length);
  await pick(0);
  await p
    .locator('#views button')
    .nth(tested.findIndex((x) => x.id === 'webgpu_postprocessing_ssr_mirror'))
    .click();
  await p.mouse.move(10, 10);
  await p.evaluate(() => window.scrollTo(0, 0));
  await p.screenshot({ path: root + '/dashboard.png' });
  await p.locator('#views button').nth(sky).click();
  await p.locator('#details img').first().click();
  await p.locator('#zoom').click();
  await p.evaluate(() => window.scrollTo(0, 0));
  await p.locator('#analysis summary').click();
  if (process.env.OFFICIAL_PREVIOUS) {
    const index = tested.findIndex((row) => row.results.slice(1).every(x=>x.replay?.changedPixels));
    if (index >= 0) {
      await p.locator('#views button').nth(index).click();
      for (const value of ['31', '42']) {
        await p.locator('#pair').selectOption(value);
        await p.waitForFunction((host) => {
          const label = document.getElementById('selection').textContent;
          return label.includes('R44 Ⅱ') && label.includes(host);
        }, value === '31' ? 'WebGPU' : 'Metal');
      }
      await p.locator('#pair').selectOption('01');
      await p.locator('#views button').nth(sky).click();
    }
  }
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
  archive(root, data);
  console.log({ cases: tested.length, frames, experimentStates: states, errors });
} finally {
  await browser.close();
}
