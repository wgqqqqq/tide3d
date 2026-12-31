// Offline motion comparison. Every encoded frame is a new GPU render.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync as read, unlinkSync, writeFileSync as write } from 'node:fs';
import { join, resolve } from 'node:path';
import { launch } from '../../compare/browser.mjs';
import { bundleGame } from '../native/game-bundle.mjs';

const out = resolve(process.env.TALOS_COMPARE_OUT || 'target/talos-hdr');
const dir = join(out, 'motion');
mkdirSync(dir, { recursive: true });
const track = [];
for (const [eye, target, arc] of [
  [[-10.6, 2.7, 30.4], [-0.15, 7.25, -2.2], 0.25],
  [[-8.4, 3.4, 9.6], [-0.8, 9.4, -2.6], -0.38],
  [[-1.4, 2.55, 11.2], [-6.8, 2.15, 3.2], 0.36],
]) {
  for (let i = 0; i < 60; i++) {
    const a = (i / 59 - 0.5) * arc,
      c = Math.cos(a),
      s = Math.sin(a);
    const x = eye[0] - target[0],
      z = eye[2] - target[2];
    track.push({ eye: [target[0] + x * c - z * s, eye[1] + a, target[2] + x * s + z * c], target });
  }
}
const file = (name) => join(dir, name);
write(file('track.json'), JSON.stringify(track));
write(file('config.js'), 'globalThis.__talosTrack=' + JSON.stringify(track) + ';');
const { bundle, buildId } = await bundleGame('examples/talos-anchor/main.ts', {
  before: [file('config.js'), 'tools/three/reference/talos-probe.js'],
});
write(file('probe.js'), bundle);
execFileSync(process.env.TIDE_JS_BIN || 'target/release/tide-js', [
  '--record',
  file('probe.js'),
  dir,
  '960',
  '600',
  String(track.length),
]);
for (const [i, shot] of track.entries()) {
  const info = JSON.parse(read(file('metal-' + i + '.json')));
  assert.equal(info.backend, 'Metal');
  assert.equal(info.offscreenFrames, i + 1);
  for (const [k, v] of shot.eye.entries()) assert.ok(Math.abs(info.state.eye[k] - v) < 1e-9);
}
execFileSync(process.execPath, ['tools/three/reference/talos-upstream.mjs', '--motion'], {
  stdio: 'inherit',
  env: { ...process.env, TALOS_UPSTREAM_OUT: dir },
});
const browser = await launch();
try {
  const page = await browser.newPage({ viewport: { width: 1920, height: 68 } });
  await page.setContent(`<style>body{margin:0;display:flex;background:#132838;color:white;font:600 25px/68px sans-serif}div{width:50%;text-indent:30px}small{float:right;margin-right:30px;color:#ffd078;font:17px/68px monospace}</style>
  <div>three.js r188　·　WebGPU <small>SSR　 GTAO　 BLOOM　 ACES</small></div>
  <div>Tide3D　·　Metal <small>SSR　 GTAO　 BLOOM　 ACES</small></div>`);
  await page.screenshot({ path: file('header.png') });
} finally {
  await browser.close();
}
execFileSync(
  'ffmpeg',
  [
    '-v',
    'error',
    '-y',
    '-framerate',
    '30',
    '-i',
    file('gl-%d.png'),
    '-framerate',
    '30',
    '-f',
    'image2',
    '-pixel_format',
    'rgba',
    '-video_size',
    '960x600',
    '-vcodec',
    'rawvideo',
    '-i',
    file('metal-%d.rgba'),
    '-loop',
    '1',
    '-framerate',
    '30',
    '-i',
    file('header.png'),
    '-filter_complex',
    '[0:v][1:v]hstack=shortest=1[render];[2:v][render]vstack=shortest=1,format=yuv420p',
    '-frames:v',
    String(track.length),
    '-an',
    '-c:v',
    'libx264',
    '-crf',
    '15',
    '-movflags',
    '+faststart',
    join(out, 'compare.mp4'),
  ],
  { stdio: 'inherit' },
);
write(
  file('timing.json'),
  JSON.stringify(
    { buildId, frames: track.length, simulationHz: 60, stepsPerFrame: 2, playbackHz: 30 },
    null,
    2,
  ),
);

// The raw frame sequence is large. Keep the camera track and metadata for replays.
for (let i = 0; i < track.length; i++) {
  unlinkSync(file('gl-' + i + '.png'));
  unlinkSync(file('metal-' + i + '.rgba'));
}
