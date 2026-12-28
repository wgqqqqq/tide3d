// Verify the self-contained report in Chrome. Save a compact 3 x 4 contact sheet.
import { pathToFileURL } from 'node:url';
import assert from 'node:assert/strict';
import { launch } from './browser.mjs';
const browser = await launch();
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 980 }, offline: true });
  const errors = [];
  page.on('pageerror', (err) => errors.push(err.message));
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(m.text());
  });
  page.setDefaultTimeout(10000);
  await page.goto(pathToFileURL('target/platforms/report.html').href);
  const fits = () => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth);
  const click = (group, index) =>
    page
      .locator(group + ' button')
      .nth(index)
      .click();
  const pictures = async () => {
    const sizes = await page.locator('#shots img').evaluateAll((list) =>
      Promise.all(
        list.map(async (img) => {
          await img.decode();
          return [img.naturalWidth, img.naturalHeight];
        }),
      ),
    );
    assert.deepEqual(sizes, Array(4).fill([768, 512]));
  };
  await pictures();
  assert(await fits());
  await page.screenshot({ path: 'target/platforms/report.png', fullPage: true });
  for (let i = 0; i < 3; i++) {
    await click('#scenes', i);
    for (let j = 0; j < 3; j++) {
      await click('#ticks', j);
      await pictures();
      assert.equal(await page.locator('#quality td').count(), 15);
    }
  }
  await click('#shots', 0);
  await page.selectOption('#right', 'macos');
  await page.selectOption('#left', 'android');
  await page.locator('#glass input').press('ArrowLeft');
  assert.equal(await page.inputValue('#glass input'), '49');
  await page.selectOption('#right', 'web');
  await click('#operation', 1);
  await page.waitForSelector('#glass canvas:visible');
  await click('#operation', 2);
  await page.waitForSelector('#glass canvas:visible');
  assert.match(await page.textContent('#metrics'), /黄圈|完全一致/);
  await page.click('#close');
  await click('#mode', 2);
  assert.equal(await page.locator('#paths tbody tr').count(), 4);
  assert.equal(
    await page.locator('#speed .num').first().textContent(),
    await page.evaluate(() => {
      const data = JSON.parse(document.querySelector('#data').textContent);
      return data.scenes.instancing_scatter.gpu.ios.batch.p50.toFixed(3);
    }),
  );
  for (const group of ['#mode', '#metric', '#percentile']) await click(group, 1);
  const values = await page.locator('#speed .num').allTextContents();
  assert.deepEqual(
    values,
    await page.evaluate(() => {
      const { scenes, hosts } = JSON.parse(document.querySelector('#data').textContent);
      return Object.values(scenes).flatMap((s) => hosts.map((h) => s.direct[h].cpu.p95.toFixed(3)));
    }),
  );
  await page.setViewportSize({ width: 390, height: 844 });
  assert(await fits());
  await page.click('#inspect');
  assert(await page.locator('dialog').evaluate((d) => d.scrollWidth <= d.clientWidth));
  await page.keyboard.press('Escape');
  await page.screenshot({ path: 'target/platforms/phone.png', fullPage: true });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.reload();
  await page.evaluate(async () => {
    const main = document.querySelector('main');
    const grid = document.createElement('div');
    grid.innerHTML =
      '<div class="row"><h1>自适应渲染 · 四端复测</h1><small>第 221 帧　/　自动模式　/　批量耗时 P50，越低越快</small></div>';
    for (const button of document.querySelectorAll('#scenes button')) {
      button.click();
      const row = document.querySelector('#shots').cloneNode(true);
      row.removeAttribute('id');
      const title = document.createElement('div');
      title.className = 'row';
      title.style.margin = '13px 0 8px';
      const h = document.createElement('h2');
      h.textContent = button.textContent.trim();
      const info = document.createElement('small');
      info.textContent = document.querySelector('#hint').textContent;
      title.append(h, info);
      grid.append(title, row);
    }
    const note = document.createElement('p');
    note.className = 'note';
    note.textContent =
      '每 12 帧等待一次队列完成，耗时折算至单帧。画面回读、系统合成和屏幕刷新不计时。两台模拟器共用 Mac 的 GPU，数据仅用于比较本机的渲染路径。';
    const before = document.querySelector('#comparison');
    if (!before.hidden) {
      before.querySelectorAll('.active').forEach((row) => row.classList.remove('active'));
      grid.append(before);
    }
    main.replaceChildren(grid, note);
    main.style.paddingBottom = '5px';
    await Promise.all([...main.querySelectorAll('img')].map((image) => image.decode()));
  });
  await page.screenshot({ path: 'target/platforms/overview.png', fullPage: true });
  assert.deepEqual(errors, []);
  console.log('Offline report checked. Contact sheet saved in target/platforms/overview.png');
} finally {
  await browser.close();
}
