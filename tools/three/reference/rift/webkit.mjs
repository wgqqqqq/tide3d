// Reuse Polar's standalone macOS player. The normal game takes only index.html.
import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { height, width } from '../capture-run.mjs';

const player = resolve(process.env.RIFT_WEBKIT || 'target/rift-wk/Rift-WebKit');
const run = promisify(execFile);
const storeFile = (profile) => join(profile, 'webkit.uuid');

// A test profile holds the identifier. WebKit keeps the data outside that folder.
// Call after the last cold launch, before removing the caller's temporary profile.
export function removeWebkitProfile(profile) {
  const path = storeFile(profile);
  if (!existsSync(path)) return;
  execFileSync(player, ['--remove-test-store', readFileSync(path, 'utf8')], { timeout: 15000 });
  unlinkSync(path);
}

// Installed only in the capture page, before the unmodified bundle.
function observe() {
  addEventListener(
    'error',
    (e) => {
      window.__fault = e.message || 'Failed to load ' + e.target.src;
    },
    true,
  );
  addEventListener('unhandledrejection', (e) => (window.__fault = String(e.reason)));
  window.__tideCaptureInfo = () => {
    const canvas = document.querySelector('canvas[data-engine^="three.js"]');
    const gl = canvas?.getContext('webgl2');
    if (!gl || gl.isContextLost()) throw Error('Missing three.js WebGL2 context');
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    return {
      browser: navigator.userAgent,
      version: gl.getParameter(gl.VERSION),
      renderer: gl.getParameter(ext?.UNMASKED_RENDERER_WEBGL || gl.RENDERER),
      viewport: [innerWidth, innerHeight],
      drawingBuffer: [gl.drawingBufferWidth, gl.drawingBufferHeight],
      devicePixelRatio,
    };
  };
}

export async function webkit(dir, bundle, profile, html) {
  mkdirSync(dir, { recursive: true });
  mkdirSync(profile, { recursive: true });
  const store = storeFile(profile);
  if (!existsSync(store)) writeFileSync(store, randomUUID(), { flag: 'wx' });
  const path = resolve(dir, 'index.html');
  assert.match(html, /<script\b/i);
  writeFileSync(
    path,
    html.replace(/<script\b/i, (s) => `<script>(${observe})()</script>${s}`),
  );
  writeFileSync(join(dir, 'game.js'), bundle);
  const { stdout, stderr } = await run(player, [path, resolve(dir), readFileSync(store, 'utf8')], {
    timeout: 220000,
  });
  // Limit reads to files the current process confirmed writing, even on retries.
  const states = {};
  let last;
  for (const [, tag] of stderr.matchAll(/^Captured ([a-z0-9-]+) \d+x\d+$/gm)) {
    assert.ok(!Object.hasOwn(states, tag), 'Duplicate capture ' + tag);
    const frame = readFileSync(join(dir, tag + '.png'));
    assert.deepEqual([frame.readUInt32BE(16), frame.readUInt32BE(20)], [width, height], tag);
    last = JSON.parse(readFileSync(join(dir, tag + '.json'), 'utf8'));
    assert.equal(last.capture, tag);
    states[tag] = last;
  }
  assert.ok(last?.done, 'WebKit exited before the final capture');
  const info = JSON.parse(stdout);
  assert.match(info.version, /^WebGL 2\.0/);
  assert.deepEqual(info.viewport, [width, height]);
  assert.deepEqual(info.drawingBuffer, [width, height]);
  return { states, backend: 'WKWebView / WebGL2 ' + info.renderer, ...info };
}
