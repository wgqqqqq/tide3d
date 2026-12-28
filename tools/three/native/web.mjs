// Exercise exactly the bundle staged for the native apps. The test clock
// controls animation time and waits for GPU completion *outside* each sample.
import { mkdir, readFile, writeFile, copyFile } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';
import { launch } from '../../compare/browser.mjs';
import { serve } from '../serve.mjs';
const root = resolve(process.env.TIDE_JS_OUT || 'target/three-native');
const webgl = process.argv.includes('--webgl');
const out = join(root, 'results/web');
await mkdir(out, { recursive: true });
const { cases, width, height, frames, warmup } = JSON.parse(
  await readFile(join(root, 'manifest.json'), 'utf8'),
);
if (!webgl) {
  for (const file of ['backend.js', 'backend_bg.wasm'])
    await copyFile('target/tide3d-three/' + file, join(root, file));
  await copyFile('tools/three/native/index.html', join(root, 'index.html'));
}
await copyFile('tools/three/serve.mjs', join(root, 'serve.mjs'));
const server = await serve(root);
const browser = await launch();
async function collect({ name, sha256 }) {
  const page = await browser.newPage({ viewport: { width, height } });
  const errors = [];
  let received;
  page.on('response', (res) => {
    if (res.status() >= 400) errors.push(res.url());
    if (res.url() === server.url + name + '.js')
      received = res.body().then((b) => createHash('sha256').update(b).digest('hex'));
  });
  page.on('pageerror', (e) => errors.push(e.message.slice(0, 180)));
  page.on('console', (e) => {
    if (e.type() === 'error' || /validation error|device lost/i.test(e.text()))
      errors.push(e.text().slice(0, 220));
  });
  await page.addInitScript((reference) => {
    window.__testing = true;
    const raf = requestAnimationFrame.bind(window);
    let id = 0;
    const requests = new Map();
    window.requestAnimationFrame = (cb) => {
      requests.set(++id, cb);
      return id;
    };
    window.cancelAnimationFrame = (key) => requests.delete(key);
    if (!reference) {
      const request = GPUAdapter.prototype.requestDevice;
      GPUAdapter.prototype.requestDevice = async function (...args) {
        const device = await request.apply(this, args);
        window.__device = device;
        return device;
      };
    }
    window.__ready = () => requests.size > 0 && !!(reference ? window.__reference : window.__gpu);
    window.__frame = async (time) => {
      const todo = [...requests.values()];
      requests.clear();
      const start = performance.now();
      for (const callback of todo) callback(time);
      const elapsed = performance.now() - start;
      if (reference) {
        const gl = window.__reference.getContext();
        // Force completion before the next frame without including the readback in CPU time.
        gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(4));
        if (gl.getError() !== gl.NO_ERROR) throw Error('WebGL error');
      } else await window.__device.queue.onSubmittedWorkDone();
      const completion = performance.now() - start;
      await new Promise(raf);
      return { elapsed, completion };
    };
  }, webgl);
  try {
    await page.goto(server.url + '?scene=' + name, { waitUntil: 'networkidle' });
    assert.deepEqual(errors, []);
    assert.equal(await received, sha256);
    await page.waitForFunction(() => window.__ready(), null, { polling: 50, timeout: 15000 });
    const cpu = [],
      completion = [];
    for (let i = 0; i < frames; i++) {
      const sample = await page.evaluate((t) => window.__frame(t), (i * 1000) / 30);
      if (i >= warmup) {
        cpu.push(sample.elapsed);
        completion.push(sample.completion);
      }
      if (i === warmup - 1 || i === frames - 1) {
        const base = join(out, name + (i === warmup - 1 ? '-5' : ''));
        const image = await page.screenshot({ path: base + '.png' });
        const rgba = await page.evaluate(
          async (url) => {
            const img = new Image();
            img.src = url;
            await img.decode();
            const canvas = document.createElement('canvas');
            canvas.width = img.width;
            canvas.height = img.height;
            const ctx = canvas.getContext('2d');
            ctx.drawImage(img, 0, 0);
            const data = ctx.getImageData(0, 0, img.width, img.height).data;
            let raw = '';
            for (let j = 0; j < data.length; j += 8192)
              raw += String.fromCharCode(...data.subarray(j, j + 8192));
            return btoa(raw);
          },
          'data:image/png;base64,' + image.toString('base64'),
        );
        await writeFile(base + '.rgba', Buffer.from(rgba, 'base64'));
      }
    }
    assert.deepEqual(errors, []);
    const stats = webgl
      ? await page.evaluate(() => {
          const renderer = window.__reference;
          if (!(renderer.getContext() instanceof WebGL2RenderingContext))
            throw Error('Expected WebGL 2');
          const { calls, triangles } = renderer.info.render;
          const gl = renderer.getContext(),
            debug = gl.getExtension('WEBGL_debug_renderer_info');
          return {
            backend: 'WebGL2',
            device: debug
              ? gl.getParameter(debug.UNMASKED_RENDERER_WEBGL)
              : gl.getParameter(gl.RENDERER),
            draws: calls,
            triangles,
            ...window.__sceneStats?.(),
          };
        })
      : await page.evaluate(() => ({
          backend: window.__gpu.adapter(),
          path: window.__gpu.path(),
          instances: window.__gpu.instances(),
          draws: window.__gpu.draws(),
          dispatches: window.__gpu.dispatches(),
        }));
    assert(stats.draws > 0);
    const sorted = cpu.toSorted((a, b) => a - b);
    const median = (sorted[(sorted.length >> 1) - 1] + sorted[sorted.length >> 1]) / 2;
    const p95 = sorted[Math.ceil(sorted.length * 0.95) - 1];
    await writeFile(
      join(out, name + '.json'),
      JSON.stringify(
        {
          name,
          width,
          height,
          frames,
          warmup,
          sha256,
          adapter: 'Chrome ' + browser.version(),
          cpu,
          completion,
          median,
          p95,
          ...stats,
        },
        null,
        2,
      ),
    );
    console.log(
      name,
      stats.draws,
      stats.instances ?? stats.triangles,
      median.toFixed(2),
      p95.toFixed(2),
    );
  } finally {
    if (errors.length) console.error(errors);
    await page.close();
  }
}
try {
  for (const spec of cases) await collect(spec);
} finally {
  server.close();
  await browser.close();
}
