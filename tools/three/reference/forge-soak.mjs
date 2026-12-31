// Desktop Native Metal Soak Test for Tide3D Forge.
// Runs both:
//   1. Offscreen QuickJS + Metal replay (`tide-js`) checking steady-state CPU P50/P95/P99,
//      QuickJS heap usage, and zero steady-state texture uploads.
//   2. Optional interactive Metal window soak (`tide-view`, set TIDE_INTERACTIVE_SOAK=1)
//      running N live presented frames (default 300) at 1280x720 with `TIDE_GAME_SAMPLE=1`.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { bundleGame } from '../native/game-bundle.mjs';

const outRoot = resolve('target/forge-soak-check');
mkdirSync(outRoot, { recursive: true });

const built = await bundleGame('examples/forge-district/main.ts');
const bundlePath = join(outRoot, 'soak-district.js');
writeFileSync(bundlePath, built.bundle);
writeFileSync(
  join(outRoot, 'manifest.json'),
  JSON.stringify({
    width: 640,
    height: 400,
    cases: [{ name: 'soak-district' }],
  }),
);

const tideJsBin = process.env.TIDE_JS_BIN || resolve('target/release/tide-js');
assert.ok(existsSync(tideJsBin), 'Expected release tide-js binary at ' + tideJsBin);
execFileSync(tideJsBin, [outRoot], { stdio: 'inherit' });

const platform = { darwin: 'macos', win32: 'windows' }[process.platform] ?? process.platform;
const reportPath = join(outRoot, 'results', platform, 'soak-district.json');
const raw = JSON.parse(readFileSync(reportPath, 'utf8'));
const cpu = [...raw.cpu].sort((a, b) => a - b);
const pct = (arr, p) => arr[Math.min(arr.length - 1, Math.floor(arr.length * p))];

const summary = {
  offscreen: {
    adapter: raw.adapter,
    backend: raw.backend,
    resolution: `${raw.width}x${raw.height}`,
    measuredFrames: cpu.length,
    warmupFrames: raw.warmup,
    draws: raw.draws,
    instances: raw.instances,
    startupEvalMs: Math.round(raw.startup.evalMs),
    cpuP50Ms: +pct(cpu, 0.5).toFixed(3),
    cpuP95Ms: +pct(cpu, 0.95).toFixed(3),
    cpuP99Ms: +pct(cpu, 0.99).toFixed(3),
    cpuMaxMs: +cpu[cpu.length - 1].toFixed(3),
    quickJsEndMB: +(raw.quickJsEndBytes / (1024 * 1024)).toFixed(2),
    textureUploadsSteadyState: raw.trace?.at(-1)?.passes?.[0]?.textureUploads ?? 0,
    geometryUploadsSteadyState: raw.uploads,
  },
  interactive: null,
};

assert.ok(
  summary.offscreen.cpuP95Ms < 16.6,
  `Expected offscreen soak P95 < 16.6ms, got ${summary.offscreen.cpuP95Ms}ms`,
);
assert.equal(
  summary.offscreen.textureUploadsSteadyState,
  0,
  'Expected zero steady-state texture uploads during soak',
);

if (process.env.TIDE_INTERACTIVE_SOAK === '1') {
  const tideViewBin = process.env.TIDE_VIEW_BIN || resolve('target/release/tide-view');
  assert.ok(existsSync(tideViewBin), 'Expected release tide-view binary at ' + tideViewBin);
  const frameLimit = process.env.TIDE_FRAME_LIMIT || '300';
  const viewSize = process.env.TIDE_VIEW_SIZE || '1280x720';
  const run = spawnSync(tideViewBin, [bundlePath], {
    env: {
      ...process.env,
      TIDE_GAME_SAMPLE: '1',
      TIDE_FRAME_LIMIT: frameLimit,
      TIDE_VIEW_SIZE: viewSize,
    },
    encoding: 'utf8',
  });
  assert.equal(run.status, 0, `tide-view exited with ${run.status}: ${run.stderr || run.stdout}`);
  const output = `${run.stdout || ''}\n${run.stderr || ''}`;
  const samples = [...output.matchAll(/Tide3D sample (\{[^\n]+\})/g)].map((m) => JSON.parse(m[1]));
  assert.ok(samples.length > 0, 'Expected at least one Tide3D sample from interactive tide-view');
  summary.interactive = {
    resolution: viewSize,
    frameLimit: Number(frameLimit),
    samples,
  };
}

writeFileSync(join(outRoot, 'summary.json'), JSON.stringify(summary, null, 2) + '\n');
console.log('Forge Desktop Native Metal Soak Summary:');
console.log(JSON.stringify(summary, null, 2));
