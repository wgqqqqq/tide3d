import assert from 'node:assert/strict';
import { readFileSync as read, writeFileSync as write } from 'node:fs';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { spawn } from 'node:child_process';
import { bundleGame } from '../../three/native/game-bundle.mjs';
import { png } from '../frame-metrics.mjs';

export function child(file, args = [], env = process.env) {
  const p = spawn(file, args, { env, stdio: ['pipe', 'pipe', 'inherit'] });
  const lines = createInterface({ input: p.stdout })[Symbol.asyncIterator]();
  const receive = async () => {
    const { value, done } = await lines.next();
    if (done) throw Error('Unexpected end of ' + file);
    return value;
  };
  return {
    receive,
    send: async (line) => {
      p.stdin.write(line + '\n');
      return JSON.parse(await receive());
    },
    close: () => p.stdin.end(),
  };
}
export const warm = 48;
export const stills = [3.65, 0.64, 3.12, 1.25];

// Keep the baseline QuickJS runtime paired with the JS bridge it shipped.
// Core modules are still resolved by the same pinned r188 bundler.
function snapshot(dir) {
  return {
    name: 'benchmark-sdk',
    setup(api) {
      api.onLoad({ filter: /\.js$/ }, ({ path, namespace }) => {
        if (namespace !== 'file') return;
        const root = resolve('packages/three') + '/';
        if (path.startsWith(root) || path === resolve('tools/three/native/binding.js'))
          return { contents: read(join(dir, path.split('/').pop())) };
      });
    },
  };
}

export async function native({
  out,
  chapter,
  width,
  height,
  shot,
  time = stills[chapter],
  warmup = warm,
  binary = 'target/release/examples/offscreen-throughput',
  previous,
  timestamps = false,
  sequence,
}) {
  const src = join(out, 'bench.js'),
    bundlePath = join(out, 'bundle.js');
  write(
    src,
    `
  import {schedule} from ${JSON.stringify(resolve('tools/compare/lumen/workloads.js'))};
  import {TideRenderer} from '@tide3d/three';
  const r=new TideRenderer();
  r.setSize(innerWidth,innerHeight,false);
  const draw=schedule(r,${chapter},${JSON.stringify(sequence)});
  let tick=-${warmup};
  r.setAnimationLoop(()=>{
    draw(tick,tick===-1?${time}:((tick+480)%480)/60);
    tick++;
  });`,
  );
  const { bundle } = await bundleGame(src, { plugins: previous ? [snapshot(previous)] : [] });
  write(bundlePath, bundle);
  const rgba = join(out, 'capture.rgba');
  const job = child(
    resolve(binary),
    [bundlePath, String(width), String(height), rgba],
    sequence
      ? {
          ...process.env,
          TIDE_FRAME_DIAGNOSTICS: '1',
          ...(timestamps ? { TIDE_GPU_TIMESTAMPS: '1' } : {}),
        }
      : process.env,
  );
  try {
    const info = JSON.parse(await job.receive());
    assert.equal(info.backend, 'Metal');
    assert.equal(info.debug, false);
    const run = (cfg) => job.send(JSON.stringify(cfg));
    if (warmup) await run([warmup, 8, 0]);
    if (shot) write(shot, png(read(rgba), width, height));
    return { info, run, close: job.close };
  } catch (e) {
    job.close();
    throw e;
  }
}

export async function web({
  browser,
  host,
  chapter,
  width,
  height,
  shot,
  time = stills[chapter],
  warmup = warm,
  sdk = 'target/tide3d-three',
  sequence,
}) {
  const page = await browser.newPage({ viewport: { width, height }, deviceScaleFactor: 1 });
  const errors = [];
  const fail = (err) => {
    errors.push(String(err).slice(0, 650));
    console.error(errors.at(-1));
  };
  page.on('pageerror', fail);
  page.on('console', (m) => {
    if (m.type() === 'error' || /validation error|device lost/i.test(m.text())) fail(m.text());
  });
  try {
    const alias = host === 'three' ? '/three/three.module.js' : '/sdk/index.js';
    await page.route('**/*', (r) => {
      const { origin, pathname: p } = new URL(r.request().url());
      if (origin !== 'http://127.0.0.1') return r.abort();
      const headers = {
        'Cross-Origin-Opener-Policy': 'same-origin',
        'Cross-Origin-Embedder-Policy': 'require-corp',
      };
      if (p === '/')
        return r.fulfill({
          headers,
          contentType: 'text/html',
          body: `<!doctype html>
      <script>window.config=${JSON.stringify({ width, height, chapter, sequence })}</script>
      <script type="importmap">{"imports":{"@tide3d/three":"${alias}"}}</script>
      <script type="module" src="/browser.js"></script>`,
        });
      if (p === '/favicon.ico') return r.fulfill({ status: 204 });
      if (!/^\/(three\/|sdk\/|examples\/(?:lumen|kinetic)\/)?[a-zA-Z0-9_.-]+\.(js|wasm)$/.test(p))
        return r.abort();
      const file = p.startsWith('/sdk/')
        ? join(sdk, p.slice(5))
        : p.startsWith('/three/')
          ? join(process.env.THREE_DIR || '../three.js', 'build', p.slice(7))
          : p === '/browser.js' || p === '/workloads.js' || p === '/kinetic-probe.js'
            ? 'tools/compare/lumen' + p
            : p.startsWith('/examples/')
              ? p.slice(1)
              : 'examples/lumen' + p;
      return r.fulfill({
        contentType: p.endsWith('.wasm') ? 'application/wasm' : 'text/javascript',
        body: read(file),
      });
    });
    await page.goto('http://127.0.0.1/');
    await page.waitForFunction(() => !!window.bench, null, { timeout: 45000 });
    const info = await page.evaluate(() => ({ adapter: bench.backend, revision: bench.revision }));
    assert.doesNotMatch(info.adapter, /swiftshader|llvmpipe|software/i);
    assert.equal(info.revision, '188');
    const run = async (cfg) => {
      const result = await page.evaluate((args) => bench.run(args), cfg);
      assert.deepEqual(errors, []);
      return result;
    };
    if (warmup) await run([warmup, 8, 0]);
    if (shot) {
      const img = await page.evaluate((t) => bench.still(t), time);
      write(shot, Buffer.from(img, 'base64'));
      assert(img.length > 30000, 'Unexpectedly small image');
    }
    return { info, run, close: () => page.close() };
  } catch (e) {
    await page.close();
    throw e;
  }
}
