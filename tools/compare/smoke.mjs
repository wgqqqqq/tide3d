import { pathToFileURL } from 'node:url';
import { serve } from './serve.mjs';
import { mkdir } from 'node:fs/promises';
import assert from 'node:assert/strict';
import { launch } from './browser.mjs';
const browser = await launch();
const server = await serve();
const out = 'target/compare-results/';
const errors = [];
try {
  await mkdir(out, { recursive: true });
  const page = await browser.newPage({ viewport: { width: 1360, height: 944 } });
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('console', (m) => {
    if (m.type() === 'error' || /validation error|device lost/i.test(m.text()))
      errors.push(m.text());
  });
  const ready = async () => {
    await page.waitForSelector('body[data-ready], #error:not([hidden])', { timeout: 45000 });
    assert.equal(await page.locator('#error').textContent(), '');
    await page.waitForFunction(() => document.body.scrollWidth <= innerWidth);
    assert.deepEqual(errors, []);
  };
  const shot = async (f) => page.screenshot({ path: out + f + '.png', fullPage: true });
  await page.goto(server.url + '?scene=instancing_dynamic');
  await ready();
  await shot('comparison');
  assert.equal(await page.locator('#measure tr').count(), 2);
  await page.click('#play');
  await page.waitForFunction(() => +document.body.dataset.tick > 235);
  await page.click('#play');
  await page.click('#reset');
  assert.equal(await page.getAttribute('body', 'data-tick'), '228');
  await page.click('[data-src=rs]');
  await page.waitForSelector('dialog[open] pre');
  assert.match(await page.textContent('pre'), /add_instances/);
  await page.keyboard.press('Escape');
  {
    await page.click('#images');
    assert.equal(await page.locator('#stills img').count(), 3);
    await page.waitForFunction(() =>
      Array.from(document.querySelectorAll('#stills img')).every((i) => i.naturalWidth === 768),
    );
    await shot('difference');
    await page.click('#close');
  }
  await page.click('#method');
  assert.match(await page.textContent('pre'), /Wasm/);
  await page.click('#close');
  await page.click('#geometry_cube');
  await ready();
  await page.locator('#timeline').press('End');
  assert.equal(await page.getAttribute('body', 'data-tick'), '720');
  await page.click('#reset');
  await shot('cube');
  await page.setViewportSize({ width: 390, height: 844 });
  await shot('portrait');
  await page.click('#instancing_raycast');
  await ready();
  const box = await page.locator('#js').boundingBox();
  await page.mouse.move(box.x + box.width * 0.5, box.y + box.height * 0.5);
  assert.equal(await page.textContent('#summary'), '命中实例 #0');
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.68, box.y + box.height * 0.6, { steps: 8 });
  await page.mouse.up();
  assert.doesNotMatch(await page.textContent('#summary'), /差异/);
  await shot('pick');
  for (const name of ['instancing_scatter', 'lights_dynamic', 'performance_renderbundle']) {
    await page.click('#' + name);
    await ready();
    await shot(name + '-portrait');
    await page.setViewportSize({ width: 1360, height: 944 });
    const initial = await page.locator('#rs').screenshot();
    await shot(name + '-pair');
    await page.locator('#timeline').press('End');
    await page.click('#reset');
    assert.equal(await page.getAttribute('body', 'data-tick'), '221');
    assert(initial.equals(await page.locator('#rs').screenshot()), 'seek mismatch in ' + name);
    assert.equal(await page.locator('#measure tr').count(), 2);
    await page.setViewportSize({ width: 390, height: 844 });
  }
  // Open the same file as a reader would, without a server or a GPU dependency.
  await page.setViewportSize({ width: 1360, height: 944 });
  await page.goto(pathToFileURL(out + 'advanced.html').href);
  const fits = async () => {
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await page.evaluate(() => Promise.all(Array.from(document.images, (img) => img.decode())));
  };
  await fits();
  assert.equal(await page.locator('#stats tr').count(), 3);
  await shot('report');
  await page.click('#modes [data-key=overlay]');
  await page.locator('#overlay input').press('ArrowRight');
  assert.equal(
    await page.evaluate(() => document.querySelector('#overlay').style.getPropertyValue('--cut')),
    '51%',
  );
  await page.click('#modes [data-key=diff]');
  await page.click('#frames [data-key="420"]');
  await page.click('#scenes [data-key=lights_dynamic]');
  await fits();
  assert.match(await page.textContent('#numbers'), /420/);
  assert(await page.isVisible('#diff img'));
  await page.click('#code');
  assert.match(await page.textContent('#text'), /PointLight/);
  await page.click('#sources [data-key=js]');
  assert.match(await page.textContent('#text'), /DynamicLighting/);
  await page.click('#close');
  await page.click('#modes [data-key=pair]');
  await page.setViewportSize({ width: 390, height: 844 });
  await fits();
  await shot('report-portrait');
  assert.deepEqual(errors, []);
  console.log(
    JSON.stringify({
      chrome: browser.version(),
      desktop: true,
      portrait: true,
      code: true,
      timeline: true,
      orbit: true,
      offline: true,
      centerHit: 0,
    }),
  );
} finally {
  await browser.close();
  server.close();
}
