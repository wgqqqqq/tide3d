import { launch } from '../compare/browser.mjs';
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';
import assert from 'node:assert/strict';

const root = resolve(process.env.TIDE_JS_OUT || 'target/campus');
const url = pathToFileURL(resolve(root, 'play.html')).href;
const browser = await launch();
try {
  for (const [engine, view] of [
    ['tide', 'avenue'],
    ['r180', 'rain'],
    ['r188', 'aerial'],
  ]) {
    const page = await browser.newPage({ viewport: { width: 800, height: 500 } });
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message.slice(0, 200)));
    page.on('request', (request) => {
      if (/^https?:/.test(request.url())) errors.push('External request');
    });
    await page.goto(url + '#engine=' + engine + '&view=' + view);
    await page.click('#go');
    await page
      .waitForFunction(() => window.campus?.renderer.info.render.frame > 2, null, {
        timeout: 15000,
      })
      .catch(async (e) => {
        throw Error(
          errors.join(' ') + ' ' + (await page.locator('#welcome').innerText()) + ' ' + e.message,
        );
      });
    assert.equal(await page.evaluate(() => !!campus.renderer.isTideRenderer), engine === 'tide');
    await page.mouse.move(650, 270);
    await page.waitForFunction(() => campus.state.lane > 2);
    await page.mouse.move(100, 280);
    await page.waitForFunction(() => campus.state.lane < -2);
    await page.evaluate(() => {
      campus.state.lives = 0;
    });
    await page.waitForSelector('#end', { state: 'visible' });
    await page.mouse.move(400, 275);
    await page.waitForFunction(
      () => campus.state.lives === 3 && campus.state.distance < 30 && campus.state.target === 0,
    );
    assert.deepEqual(errors, []);
    console.log(engine, view, 'rendered offline, steered, restarted');
    await page.close();
  }
} finally {
  await browser.close();
}
