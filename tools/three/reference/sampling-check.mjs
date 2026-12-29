// Run from the repo root after node tools/three/build.mjs and
// cargo build --release -p tide3d-js --bin tide-js.
import { readFileSync as read, writeFileSync as write, mkdirSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { launch } from '../../compare/browser.mjs';
import { png } from '../../compare/frame-metrics.mjs';
import { bundleGame } from '../native/game-bundle.mjs';

const out = resolve('target/sampling-check');
const size = { width: 640, height: 400 };
const samples = [0.125, 0.375, 0.625, 0.875].map((x) => [x, 0.5]);
const roi = [160, 140, 320, 120];
const cards = ['ambient', 'hemi', 'sun', 'dark'];
const colors = {
  'custom-min': 'green',
  'custom-wide': 'red',
  'custom-base': 'red',
  'custom-lod': 'green',
  'basic-min': 'green',
  'basic-wide': 'red',
  'basic-base': 'red',
};
const names = [...cards, ...Object.keys(colors), 'slant-base', 'slant-mip'];
const hosts = ['three', 'web', 'macos'];
mkdirSync(out, { recursive: true });
write(join(out, 'manifest.json'), JSON.stringify({ cases: names.map((name) => ({ name })) }));
const source = 'tools/three/reference/sampling-fixture.js';
const bundles = {};
for (const id of ['three', 'web'])
  bundles[id] = (await bundleGame(source, { reference: id === 'three' })).bundle.toString();
const files = {
  '/backend.js': ['text/javascript', read('target/tide3d-three/backend.js')],
  '/backend_bg.wasm': ['application/wasm', read('target/tide3d-three/backend_bg.wasm')],
};
const browser = await launch();
const code = (name, id) => 'globalThis.probeName=' + JSON.stringify(name) + ';' + bundles[id];
async function web(name, id, path) {
  const page = await browser.newPage({ viewport: size });
  const route = {
    ...files,
    '/': [
      'text/html',
      id === 'three'
        ? '<style>body{margin:0}</style><body><script type=module src="/game.js"></script>'
        : read('tools/three/native/game.html'),
    ],
    '/game.js': ['text/javascript', code(name, id)],
  };
  const errors = [];
  try {
    await page.route('http://127.0.0.1/**', (req) => {
      const f = route[new URL(req.request().url()).pathname];
      return f ? req.fulfill({ contentType: f[0], body: f[1] }) : req.fulfill({ status: 404 });
    });
    page.on('pageerror', (e) => errors.push(e.message));
    page.on('console', (m) => {
      if (m.type() === 'error' && !m.text().includes('404')) errors.push(m.text().slice(0, 600));
    });
    await page.addInitScript(() =>
      addEventListener('error', (e) => (globalThis.__samplingError = e.message)),
    );
    await page.goto('http://127.0.0.1/');
    await page.waitForFunction(
      () => {
        const probe = globalThis.__tideReplayProbe;
        return globalThis.__samplingError || probe?.error || probe?.frames >= 4;
      },
      null,
      { timeout: 15000 },
    );
    const state = await page.evaluate(() => globalThis.__tideReplayProbe);
    if (state?.error) return state;
    await page.screenshot({ path });
    if (errors.length) throw Error(errors[0]);
    return state;
  } finally {
    await page.close();
  }
}
function native(name, path) {
  write(join(out, name + '.js'), code(name, 'web'));
  const proc = spawnSync(process.env.TIDE_JS_BIN || 'target/release/tide-js', [out, name], {
    encoding: 'utf8',
    timeout: 30000,
  });
  if (proc.error) throw proc.error;
  if (proc.status !== 0)
    throw Error(proc.stderr.trim().slice(0, 1800) || 'native exit ' + proc.status);
  const prefix = join(out, 'results/macos', name);
  const { width, height, probe, backend } = JSON.parse(read(prefix + '.json', 'utf8'));
  if (backend !== 'Metal') throw Error('Expected Metal, got ' + backend);
  write(path, png(read(prefix + '.rgba'), width, height));
  return { ...probe, backend };
}
async function pixels(reader, path, slant) {
  return reader.evaluate(
    async ({ samples, size, roi, data }) => {
      const img = new Image();
      img.src = 'data:image/png;base64,' + data;
      await img.decode();
      if (img.width !== size.width || img.height !== size.height)
        throw Error('Unexpected image size');
      const canvas = document.createElement('canvas');
      canvas.width = img.width;
      canvas.height = img.height;
      const ctx = canvas.getContext('2d', { willReadFrequently: true });
      ctx.drawImage(img, 0, 0);
      const rgb = samples.map(([x, y]) =>
        Array.from(ctx.getImageData(img.width * x, img.height * y, 1, 1).data).slice(0, 3),
      );
      if (!roi) return { rgb };
      const pixels = ctx.getImageData(...roi).data;
      let sum = 0,
        squares = 0;
      for (let i = 0; i < pixels.length; i += 4) {
        const y = 0.2126 * pixels[i] + 0.7152 * pixels[i + 1] + 0.0722 * pixels[i + 2];
        sum += y;
        squares += y * y;
      }
      const count = pixels.length / 4;
      const mean = sum / count;
      return { rgb, mean, variance: Math.max(0, squares / count - mean * mean) };
    },
    { samples, size, roi: slant ? roi : null, data: read(path).toString('base64') },
  );
}

const results = {},
  failures = [],
  observations = [];
function delta(a, b) {
  return Math.max(...a.flatMap((rgb, i) => rgb.map((v, j) => Math.abs(v - b[i][j]))));
}
function check(name, id, item) {
  if (item.error) return item.error;
  if (name === 'slant-base') return item.variance > 1000 ? 'pass' : 'missing checker contrast';
  if (name === 'slant-mip') {
    const base = results['slant-base'][id];
    item.varianceRatio = item.variance / base.variance;
    return item.varianceRatio < 0.5 && Math.abs(item.mean - 188) <= 3
      ? 'pass'
      : 'unexpected filtered checker';
  }
  if (colors[name]) {
    const target = colors[name] === 'green' ? [0, 255, 0] : [255, 0, 0];
    return delta(
      item.rgb,
      samples.map(() => target),
    ) <= 2
      ? 'pass'
      : 'expected ' + colors[name];
  }
  const reference = results[name].three.rgb;
  if (!reference) return 'missing three.js reference';
  item.maxDelta = delta(item.rgb, reference);
  if (name === 'dark') return Math.max(...item.rgb.flat()) <= 2 ? 'pass' : 'expected darkness';
  if (item.rgb.flat().some((v) => v < 50 || v > 250)) return 'blank or clipped card';
  // Directional light exercises a separate direct BRDF, record residuals separately.
  if (name === 'sun' && id !== 'three') return 'observe';
  return item.maxDelta <= 3 ? 'pass' : 'indirect light mismatch';
}
try {
  const reader = await browser.newPage();
  for (const name of names) {
    const row = (results[name] = {});
    for (const id of hosts) {
      const path = join(out, name + '-' + id + '.png');
      rmSync(path, { force: true });
      try {
        const result = id === 'macos' ? native(name, path) : await web(name, id, path);
        if (!result.error)
          Object.assign(result, await pixels(reader, path, name.startsWith('slant-')));
        row[id] = result;
      } catch (e) {
        row[id] = { error: e.message };
      }

      const item = row[id];
      item.status = check(name, id, item);
      if (item.status === 'observe') observations.push(name + '/' + id);
      else if (item.status !== 'pass') failures.push(name + '/' + id + ' ' + item.status);
    }
    console.log(
      name,
      ...hosts.map((id) => {
        const r = row[id];
        const metric =
          r.variance != null
            ? 'variance=' + r.variance.toFixed(2)
            : cards.includes(name)
              ? r.rgb?.map((p) => p[0]).join(',') + ' Δ=' + r.maxDelta
              : r.rgb?.[0];
        return id + '=' + r.status + ' ' + metric;
      }),
    );
    write(join(out, 'results.json'), JSON.stringify(results, null, 2) + '\n');
  }
} finally {
  await browser.close();
}
const total = hosts.length * names.length;
const summary = {
  reference: 'three.js r188',
  total,
  pass: total - failures.length - observations.length,
  observations,
  failures,
  samples,
  colors,
  cards: ['Lambert', 'Standard metalness 0', 'Standard metalness 0.5', 'Standard metalness 1'],
  maxDelta: Object.fromEntries(
    cards.map((name) => [
      name,
      Object.fromEntries(hosts.map((id) => [id, results[name][id].maxDelta])),
    ]),
  ),
  checker: {
    roi,
    variance: Object.fromEntries(
      hosts.map((id) => [
        id,
        {
          base: results['slant-base'][id].variance,
          mip: results['slant-mip'][id].variance,
          ratio: results['slant-mip'][id].varianceRatio,
        },
      ]),
    ),
  },
};
write(join(out, 'summary.json'), JSON.stringify(summary, null, 2) + '\n');
console.log(
  'Sampling check',
  summary.pass,
  'passed,',
  observations.length,
  'observations,',
  failures.length,
  'failed',
);
if (failures.length) {
  console.error(failures.join('\n'));
  process.exitCode = 1;
}
