// Isolate the aerial colour difference. Render the SAME final state again
// after removing only scene.fog. The extra draw is outside timing samples.
import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { launch } from '../compare/browser.mjs';
import { serve } from '../three/serve.mjs';
import { difference } from '../compare/frame-metrics.mjs';
const root = resolve(process.env.TIDE_JS_OUT || 'target/campus');
const browser = await launch();
const measured = JSON.parse(await readFile(join(root, 'source.json')));
async function capture(dir) {
  const server = await serve(join(root, dir));
  const page = await browser.newPage({ viewport: { width: 640, height: 400 } });
  await page.addInitScript(() => {
    window.__testing = true;
    const raf = window.requestAnimationFrame.bind(window);
    let next = [];
    window.requestAnimationFrame = (callback) => next.push(callback);
    window.advanceNoop = () => new Promise(raf);
    window.advance = async (t) => {
      const callbacks = next;
      next = [];
      for (const fn of callbacks) fn(t);
      await new Promise(raf);
    };
  });
  async function rgba() {
    const bytes = await page.screenshot();
    return Buffer.from(
      await page.evaluate(
        async (data) => {
          const img = new Image();
          img.src = data;
          await img.decode();
          const c = document.createElement('canvas');
          c.width = img.width;
          c.height = img.height;
          const ctx = c.getContext('2d');
          ctx.drawImage(img, 0, 0);
          const a = ctx.getImageData(0, 0, c.width, c.height).data;
          let s = '';
          for (let i = 0; i < a.length; i += 8192)
            s += String.fromCharCode(...a.subarray(i, i + 8192));
          return btoa(s);
        },
        'data:image/png;base64,' + bytes.toString('base64'),
      ),
      'base64',
    );
  }
  try {
    await page.goto(server.url + '?scene=aerial', { waitUntil: 'networkidle' });
    await page.waitForFunction(() => !!window.campus, null, { polling: 50 });
    await page.evaluate(async () => {
      const renderer = window.campus.renderer;
      await renderer.ready;
      const render = renderer.render.bind(renderer);
      renderer.render = (scene, camera) => {
        window.drawClear = () => {
          scene.fog = null;
          render(scene, camera);
        };
        render(scene, camera);
      };
      for (let i = 0; i < 36; i++) await window.advance((i * 1000) / 30);
    });
    const normal = await rgba();
    const ref = await readFile(join(root, dir, 'results/web/aerial.rgba'));
    assert(difference(normal, ref).mae < 0.01, 'Aerial did not reproduce');
    await page.evaluate(async () => {
      window.drawClear();
      await window.advanceNoop();
    });

    const clear = await rgba();
    assert(difference(clear, normal).mae > 1);
    return { normal, clear };
  } finally {
    server.close();
    await page.close();
  }
}
try {
  const a = await capture('r180'),
    b = await capture('.');
  const result = {
    source: measured.hash,
    normal: difference(a.normal, b.normal),
    clear: difference(a.clear, b.clear),
  };
  await writeFile(join(root, 'fog.json'), JSON.stringify(result, null, 2) + '\n');
  console.log(result);
} finally {
  await browser.close();
}
