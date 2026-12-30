// Run from the repository root with a built Web SDK and headless tide-js.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync as read, writeFileSync as write } from 'node:fs';
import { join, resolve } from 'node:path';
import { launch } from '../../compare/browser.mjs';
import { bundleGame } from '../native/game-bundle.mjs';

const dir = resolve('target/r49/state');
const sdk = resolve(process.env.TIDE_SDK || 'target/tide3d-three');
mkdirSync(dir, { recursive: true });
const { bundle, buildId } = await bundleGame('tools/three/reference/transform-picking.js');
const file = join(dir, 'picking.js');
write(file, bundle);
const expected = [
  // Label, two local X positions, parent X, instances owned by TransformBatch.
  ['initial', [0, 2], 0, 2],
  ['move', [4, 6], 0, 2],
  ['repeat', [4, 6], 0, 2],
  ['parent', [4, 6], 2, 2],
  ['rewind', [0, 2], 2, 2],
  ['unbind', [8, 6], 0, 1],
  ['dispose', [8, 0], 0, 0],
  ['manual', [4, 0], 0, 0],
];
function check(rows) {
  assert.equal(rows.length, expected.length);
  for (const [i, [name, local, parent, bound]] of expected.entries()) {
    const { capture, before, after, hits, pixels, boundInstances, instanceBytes } = rows[i];
    assert.equal(capture, name);
    assert.equal(boundInstances, bound, name);
    if (name === 'repeat') assert.equal(instanceBytes, 0);
    assert.deepEqual(before, local, name);
    assert.deepEqual(after, local, name);
    const ids = [0, 2, 4, 6, 8].map((x) => local.indexOf(x - parent));
    assert.deepEqual(hits, ids, name);
    assert.deepEqual(
      pixels,
      ids.map((id) => (id === -1 ? 0 : 255)),
      name,
    );
  }
}

execFileSync(
  process.env.TIDE_JS_BIN || 'target/release/tide-js',
  ['--record', file, dir, '500', '150', String(expected.length)],
  { timeout: 30000 },
);
let backend;
const native = expected.map(([name], i) => {
  const frame = JSON.parse(read(join(dir, name + '.json')));
  assert.equal(frame.surface, false);
  assert.equal(frame.offscreenFrames, i + 1);
  backend = frame.backend;
  const rgba = read(join(dir, name + '.rgba'));
  const pixels = [50, 150, 250, 350, 450].map((x) => rgba[4 * (75 * 500 + x)]);
  return { ...frame.state, pixels };
});
check(native);

const browser = await launch();
try {
  const page = await browser.newPage({ viewport: { width: 500, height: 150 } });
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('console', (m) => {
    if (m.type() === 'error' || /validation error|device lost/i.test(m.text()))
      errors.push(m.text());
  });
  const files = {
    '/': ['text/html', read('tools/three/native/game.html')],
    '/game.js': ['text/javascript', bundle],
    '/backend.js': ['text/javascript', read(join(sdk, 'backend.js'))],
    '/backend_bg.wasm': ['application/wasm', read(join(sdk, 'backend_bg.wasm'))],
  };
  await page.route('http://127.0.0.1/**', (route) => {
    const entry = files[new URL(route.request().url()).pathname];
    return entry
      ? route.fulfill({ contentType: entry[0], body: entry[1] })
      : route.fulfill({ status: 204 });
  });
  await page.addInitScript(() => {
    globalThis.framesSeen = [];
    Object.defineProperty(globalThis, '__tideReplayProbe', {
      set(row) {
        const snapshot = document.createElement('canvas');
        snapshot.width = 500;
        snapshot.height = 150;
        const ctx = snapshot.getContext('2d');
        ctx.drawImage(document.querySelector('canvas'), 0, 0);
        const pixels = [50, 150, 250, 350, 450].map(
          (x) => ctx.getImageData(x, 75, 1, 1).data[0],
        );
        globalThis.framesSeen.push({ ...row, pixels });
      },
    });
  });
  await page.goto('http://127.0.0.1/');
  try {
    await page.waitForFunction(() => globalThis.framesSeen.at(-1)?.done, null, {
      timeout: 15000,
    });
  } finally {
    assert.deepEqual(errors, []);
  }
  const web = await page.evaluate(() => globalThis.framesSeen);
  check(web);
  assert.deepEqual(web, native);
  const summary = {
    buildId,
    backend,
    browser: browser.version(),
    x: [0, 2, 4, 6, 8],
    native,
    web,
  };
  write(join(dir, 'picking.json'), JSON.stringify(summary, null, 2) + '\n');
  console.log(
    backend,
    'and WebGPU matched',
    web.length,
    'frames in',
    join(dir, 'picking.json'),
  );
} finally {
  await browser.close();
}
