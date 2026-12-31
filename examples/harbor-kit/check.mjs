import { launch } from '../../tools/compare/browser.mjs';
import { pathToFileURL } from 'node:url';
import assert from 'node:assert/strict';
const b = await launch();
try {
  const p = await b.newPage({ viewport: { width: 1280, height: 760 } });
  const errors = [];
  p.on('pageerror', (e) => {
    console.log(e.message.slice(0, 600));
    errors.push(e.message);
  });
  await p.goto(pathToFileURL('target/tide-city/港城资产展厅.html').href);
  await p.waitForSelector('#boot', { state: 'hidden', timeout: 11000 });
  const shot = async (label) => {
    await p.waitForTimeout(280);
    await p.screenshot({ path: 'target/tide-city/asset-' + label + '.jpg', quality: 94 });
  };
  const n = await p.locator('nav button').count();
  assert.equal(n, 12);
  for (let i = 0; i < n; i++) {
    await p.locator('nav button').nth(i).click();
    const dim = await p.locator('#dim').textContent();
    assert.doesNotMatch(dim, /NaN|Infinity/);
    console.log(i, await p.locator('h1').innerText(), dim);
    await shot(i);
  }
  await p.click('#next');
  await p.click('[title=朱红]');
  await p.mouse.move(690, 400);
  await p.mouse.down();
  await p.mouse.move(830, 410, { steps: 5 });
  await p.mouse.up();
  await p.mouse.wheel(0, -110);
  await shot('detail');
  await p.click('#reset');
  await p.click('#spin');
  await p.waitForTimeout(250);
  await p.click('#spin');
  await p.keyboard.press('ArrowLeft');
  await p.keyboard.press('ArrowRight');
  assert.equal(await p.locator('h1').innerText(), '运动轿车');
  await p.setViewportSize({ width: 390, height: 844 });
  await shot('mobile');
  assert.deepEqual(errors, []);
} finally {
  await b.close();
}
