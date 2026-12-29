// Run from the repo root after node tools/three/build.mjs and
// cargo build --release -p tide3d-js --bin tide-js.
import { readFileSync as read, writeFileSync as write, mkdirSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { launch } from '../../compare/browser.mjs';
import { png } from '../../compare/frame-metrics.mjs';
import { bundleGame } from '../native/game-bundle.mjs';

const out = resolve('target/material-check');
const size = { width: 640, height: 400 };
// Left centre, right centre, low on the left, and the gap between instances.
// Test the upstream result too, so two identical blank frames cannot pass.
const samples = [
  [0.25, 0.5],
  [0.75, 0.5],
  [0.25, 0.83],
  [0.5, 0.5],
];
const palette = { G: [0, 255, 0], R: [255, 0, 0], B: [0, 0, 0], W: [255, 255, 255] };
const expectations = {
  control: 'GGGB',
  coplanar: 'GGGG',
  wave: 'GGBB',
  derivative: 'GGBB',
  screen: 'GGGB',
  mixed: 'GGGW',
  attribute: 'RGRB',
  automatic: 'GGGB',
  matrices: 'GGBB',
  msaa: 'GGGB',
  hook: 'GGGB',
  coord: 'GGRB',
  'coord-screen': 'GGRB',
  ids: 'RGRB',
  'depth-target': 'RGGR',
  'depth-screen': 'RGGR',
  'never-depth-screen': 'RRBR',
  'never-depth-target': 'RRBR',
  'always-depth-screen': 'GGGR',
  'always-depth-target': 'GGGR',
  shared: 'BGBB',
  independent: 'BGBB',
  'lambert-mask': 'BGBB',
  'spot-left': 'GBBB',
  'spot-right': 'BGBB',
  'spot-off': 'BBBB',
  'spot-range': 'BBBB',
};
const names = Object.keys(expectations);
const hosts = ['three', 'web', 'macos'];
mkdirSync(out, { recursive: true });
write(join(out, 'manifest.json'), JSON.stringify({ cases: names.map((name) => ({ name })) }));
const source = 'tools/three/reference/material-fixture.js';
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
      addEventListener('error', (e) => (globalThis.__materialError = e.message)),
    );
    await page.goto('http://127.0.0.1/');
    await page.waitForFunction(
      () => {
        const probe = globalThis.__tideReplayProbe;
        return globalThis.__materialError || probe?.error || probe?.frames >= 4;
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
async function pixels(reader, path) {
  return reader.evaluate(
    async ({ samples, size, data }) => {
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
      return samples.map(([x, y]) =>
        Array.from(ctx.getImageData(img.width * x, img.height * y, 1, 1).data).slice(0, 3),
      );
    },
    { samples, size, data: read(path).toString('base64') },
  );
}
function classify(name, id, result) {
  if (result.error) {
    if (
      name === 'hook' &&
      id !== 'three' &&
      /onBeforeCompile/.test(result.error) &&
      /not supported|unsupported|not implemented/i.test(result.error)
    )
      return 'unsupported';
    return 'error';
  }
  if (name === 'hook' && !(result.hooks >= 1)) return 'callback skipped';
  const expected = [...expectations[name]].map((c) => palette[c]);
  if (result.rgb.some((p, i) => p.some((v, j) => Math.abs(v - expected[i][j]) > 2)))
    return 'pixel mismatch';
  return 'pass';
}
const results = {},
  failures = [],
  unsupported = [];
try {
  const reader = await browser.newPage();
  for (const name of names) {
    const row = (results[name] = {});
    for (const id of hosts) {
      const path = join(out, name + '-' + id + '.png');
      rmSync(path, { force: true });
      try {
        const result = id === 'macos' ? native(name, path) : await web(name, id, path);
        if (!result.error) result.rgb = await pixels(reader, path);
        row[id] = result;
      } catch (e) {
        row[id] = { error: e.message };
      }
      const item = row[id];
      item.status = classify(name, id, item);
      const label = name + '/' + id;
      if (item.status === 'unsupported') unsupported.push(label);
      else if (item.status !== 'pass')
        failures.push(label + ' ' + item.status + ' ' + (item.error || JSON.stringify(item.rgb)));
    }
    console.log(name, ...hosts.map((id) => id + '=' + row[id].status));
    write(join(out, 'results.json'), JSON.stringify(results, null, 2) + '\n');
  }
} finally {
  await browser.close();
}
const total = names.length * hosts.length;
const summary = {
  total,
  pass: total - failures.length - unsupported.length,
  unsupported,
  failures,
  samples,
  expectations,
  palette,
};
write(join(out, 'summary.json'), JSON.stringify(summary, null, 2) + '\n');
console.log(
  'Material check',
  summary.pass + '/' + total,
  'matched,',
  unsupported.length,
  'explicitly unsupported,',
  failures.length,
  'failed',
);
if (failures.length) {
  console.error(failures.join('\n'));
  process.exitCode = 1;
}
