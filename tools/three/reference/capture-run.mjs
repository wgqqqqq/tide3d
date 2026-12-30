// Capture the same checkpoints from a visible Metal window or a browser.
// Isolated persistent profiles let the caller verify actual process restarts.
import { launch } from '../../compare/browser.mjs';
import { png } from '../../compare/frame-metrics.mjs';
import { execFileSync, spawnSync } from 'node:child_process';
import { readFileSync as read, writeFileSync as write } from 'node:fs';
import { join } from 'node:path';
import assert from 'node:assert/strict';
const load = (path) => JSON.parse(read(path, 'utf8'));
export const width = 1280,
  height = 800;

export function native(dir, bundle, profile, cold) {
  const file = join(dir, 'probe.js');
  write(file, bundle);
  const result = spawnSync('/usr/bin/time', ['-l', 'target/release/tide-view', file], {
    stdio: 'pipe',
    encoding: 'utf8',
    env: {
      ...process.env,
      ...(profile ? { TIDE_SAVE_DIR: profile } : {}),
      TIDE_VIEW_SIZE: width + 'x' + height,
      TIDE_VIEW_RECORD: dir,
      TIDE_VIEW_SURFACE_REPLAY: '1',
    },
    timeout: 240000,
  });
  if (result.status !== 0) throw Error(result.stderr || result.error);
  const peakRssMiB = Math.round(
    Number(result.stderr.match(/(\d+)\s+maximum resident set size/)[1]) / 1048576,
  );
  const offscreenFramesBeforeHero = load(
    join(dir, cold ? 'reload.json' : 'hero.json'),
  ).offscreenFrames;
  const states = {};
  for (const [, name] of result.stderr.matchAll(/^Captured ([a-z0-9-]+)$/gm)) {
    const data = load(join(dir, name + '.json'));
    const tag = data.state.capture;
    assert.deepEqual(data.size, [width, height]);
    assert.equal(data.backend, 'Metal');
    assert.equal(data.surface, true, 'Metal surface was occluded');
    assert.equal(data.offscreenFrames, offscreenFramesBeforeHero);
    write(join(dir, tag + '.png'), png(read(join(dir, tag + '.rgba')), width, height));
    states[tag] = data.state;
  }
  return {
    states,
    peakRssMiB,
    backend: 'Metal',
    offscreenFramesBeforeHero,
    offscreenFramesDuringRun: 0,
  };
}
export async function captureWeb(dir, bundle, reference, profile, html) {
  const context = profile ? await launch(profile) : undefined;
  const browser = context ? context.browser() : await launch();
  try {
    const files = {
      '/': ['text/html', html],
      '/game.js': ['text/javascript', bundle],
      '/backend.js': ['text/javascript', read('target/tide3d-three/backend.js')],
      '/backend_bg.wasm': ['application/wasm', read('target/tide3d-three/backend_bg.wasm')],
    };
    const page = context
      ? await context.newPage()
      : await browser.newPage({ viewport: { width, height } });
    if (context) await page.setViewportSize({ width, height });
    await page.route('http://127.0.0.1/**', (r) => {
      const f = files[new URL(r.request().url()).pathname];
      return f ? r.fulfill({ contentType: f[0], body: f[1] }) : r.fulfill({ status: 404 });
    });
    page.on('pageerror', (e) => console.error(e.message));
    page.on('console', (m) => {
      if (m.type() === 'error') console.error(m.text().slice(0, 360));
    });
    await page.addInitScript(() =>
      window.addEventListener('error', (e) => (window.__fault = e.message)),
    );
    await page.goto('http://127.0.0.1/');
    const states = {};
    for (;;) {
      const h = await page.waitForFunction(
        () => globalThis.__fault || globalThis.__tideReplayProbe,
        null,
        { timeout: 180000, polling: 200 },
      );
      const state = await h.jsonValue();
      if (typeof state === 'string') throw Error(state);
      states[state.capture] = state;
      await page.screenshot({ path: join(dir, state.capture + '.png') });
      if (state.done) break;
      await page.evaluate(() => {
        globalThis.__tideReplayProbe = null;
      });
    }
    const backend = await page.evaluate(async (ref) => {
      const canvas = document.querySelector('canvas');
      if (!ref) {
        const { vendor, architecture, description } = (await navigator.gpu.requestAdapter()).info;
        return ['WebGPU', vendor, architecture, description].join(' ').trim();
      }
      const gl = canvas.getContext('webgl2'),
        ext = gl.getExtension('WEBGL_debug_renderer_info');
      return 'WebGL2 ' + gl.getParameter(ext?.UNMASKED_RENDERER_WEBGL || gl.RENDERER);
    }, reference);
    const session = await browser.newBrowserCDPSession();
    const { processInfo } = await session.send('SystemInfo.getProcessInfo');
    const renderer = processInfo.filter((p) => p.type === 'renderer').map((p) => p.id);
    const rss = execFileSync('ps', ['-o', 'rss=', '-p', renderer.join(',')], {
      encoding: 'utf8',
    });
    const maxRendererRssMiB = Math.round(Math.max(...rss.trim().split(/\s+/).map(Number)) / 1024);
    return { backend, states, maxRendererRssMiB, browser: browser.version() };
  } finally {
    await browser.close();
  }
}

export async function frameDiff(
  page,
  a,
  b,
  width = 1280,
  height = 800,
  rect = [0, 0, width, height],
  // Optional second state of the reference. Select only pixels visibly
  // affected by that change, independent of the renderer under test.
  referenceOff,
) {
  return page.evaluate(
    async ({ files, width, height, rect }) => {
      const [x, y, right, bottom] = rect;
      if (x < 0 || y < 0 || right > width || bottom > height || right <= x || bottom <= y)
        throw Error('Invalid capture region');
      const canvas = document.createElement('canvas');
      const ctx = canvas.getContext('2d', { willReadFrequently: true });
      const pixels = await Promise.all(
        files.map(async (data) => {
          const img = new Image();
          img.src = 'data:image/png;base64,' + data;
          await img.decode();
          if (img.width !== width || img.height !== height)
            throw Error('Unexpected capture extent');
          canvas.width = img.width;
          canvas.height = img.height;
          ctx.drawImage(img, 0, 0);
          return ctx.getImageData(x, y, right - x, bottom - y).data;
        }),
      );
      let total = 0,
        changedPixels = 0,
        different = 0,
        large = 0;
      let n = 0;
      const mask = pixels[2];
      for (let i = 0; i < pixels[0].length; i += 4) {
        if (mask && Math.abs(pixels[0][i] - mask[i]) <= 2 &&
          Math.abs(pixels[0][i+1] - mask[i+1]) <= 2 &&
          Math.abs(pixels[0][i+2] - mask[i+2]) <= 2) continue;
        n++;
        let max = 0;
        for (let c = 0; c < 3; c++) {
          const v = Math.abs(pixels[0][i + c] - pixels[1][i + c]);
          total += v;
          max = Math.max(max, v);
        }
        if (max > 0) changedPixels++;
        if (max > 2) different++;
        if (max > 16) large++;
      }
      if (!n) throw Error('No visible reference response');
      return {
        ...(mask ? {pixels:n} : {}),
        mae: +(total / (n * 3)).toFixed(4),
        changedPixels,
        pixelsOver2: different,
        pctOver16: +((100 * large) / n).toFixed(3),
      };
    },
    {
      width,
      height,
      rect,
      files: (referenceOff ? [a,b,referenceOff] : [a,b]).map((p) => read(p).toString('base64')),
    },
  );
}
