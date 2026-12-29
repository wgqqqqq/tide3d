// Build target/release/tide-js and target/tide3d-three first.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { launch } from '../../compare/browser.mjs';
import { bundleGame } from '../native/game-bundle.mjs';

import { strict } from './relay/compiler.mjs';
const diagnostics = strict('tools/three/reference/kernel-lifecycle.ts');
if (diagnostics) throw Error(diagnostics);
const out = resolve('target/kernel-lifecycle');
mkdirSync(out, { recursive: true });
const { bundle, buildId } = await bundleGame('tools/three/reference/kernel-lifecycle.ts');
writeFileSync(join(out, 'lifecycle.js'), bundle);
writeFileSync(join(out, 'manifest.json'), JSON.stringify({ cases: [{ name: 'lifecycle' }] }));
execFileSync(process.env.TIDE_JS_BIN || 'target/release/tide-js', [out], { stdio: 'inherit' });
const host = process.platform === 'darwin' ? 'macos' : process.platform;
const { backend, probe } = JSON.parse(readFileSync(join(out, 'results', host, 'lifecycle.json')));
function verify(name, rows) {
  const checks = [
    [0, 0],
    [1, 1],
    [2, 120],
    [3, 121],
    [12, 1000],
    [13, 1000],
    [14, 1001],
    [15, 1001],
  ];
  assert.equal(rows.length, checks.length, name);
  for (const [index, [frame, tick]] of checks.entries()) {
    const row = rows[index];
    assert.equal(row.error, '');
    assert.equal(row.frame, frame);
    const sum = 2 * Math.min(tick, 120) + 5 * Math.max(tick - 120, 0);
    for (const [j, visible] of [1, +(frame >= 13), +(frame >= 13), 0].entries()) {
      const label = name + ' frame ' + frame + ' job ' + j;
      assert.equal(row.requested[j], tick, label);
      assert.equal(row.submitted[j], tick, label);
      assert.deepEqual(row.reports[j], [tick, sum, visible], label);
    }
  }
  console.log(
    name,
    'verified 4 producers × 8 checkpoints, including hidden 1,000, resume and two cameras',
  );
}
verify(backend, probe);
const browser = await launch();
try {
  const page = await browser.newPage({ viewport: { width: 640, height: 400 } });
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('console', (m) => {
    if (m.type() === 'error' || /validation error/i.test(m.text())) errors.push(m.text());
  });
  const files = {
    '/': ['text/html; charset=utf-8', readFileSync('tools/three/native/game.html')],
    '/game.js': ['text/javascript', bundle],
    '/backend.js': ['text/javascript', readFileSync('target/tide3d-three/backend.js')],
    '/backend_bg.wasm': ['application/wasm', readFileSync('target/tide3d-three/backend_bg.wasm')],
  };
  await page.route('http://127.0.0.1/**', (r) => {
    const file = files[new URL(r.request().url()).pathname];
    return file ? r.fulfill({ contentType: file[0], body: file[1] }) : r.fulfill({ status: 204 });
  });
  await page.goto('http://127.0.0.1/');
  try {
    await page.waitForFunction(
      () => {
        const p = globalThis.__tideReplayProbe;
        return p?.length === 8 && p.every((r) => r.error || r.reports.filter(Boolean).length === 4);
      },
      null,
      { timeout: 15000 },
    );
  } finally {
    assert.deepEqual(errors, []);
  }
  const web = await page.evaluate(() => globalThis.__tideReplayProbe);
  verify('WebGPU', web);
  assert.deepEqual(web, probe);
  writeFileSync(
    join(out, 'summary.json'),
    JSON.stringify({ buildId, backend, browser: browser.version(), native: probe, web }, null, 2) +
      '\n',
  );
} finally {
  await browser.close();
}
