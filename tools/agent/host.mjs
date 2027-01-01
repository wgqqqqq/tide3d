// Build one immutable entry for QuickJS and the browser. Rust is rebuilt by
// Cargo on demand, never silently reused from a different source checkout.
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { readdirSync, readFileSync } from 'node:fs';
import { bundleGame } from '../three/native/game-bundle.mjs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { png } from '../compare/frame-metrics.mjs';

const stdio = ['ignore', 2, 2];

export function engineId() {
  // Bundle identity separately covers the entry, its modules and the SDK.
  const hash = createHash('sha256');
  function add(file) {
    const bytes = readFileSync(file);
    hash.update(JSON.stringify([file, bytes.length])).update(bytes);
  }
  for (const path of [
    'Cargo.lock',
    'Cargo.toml',
    'build.rs',
    'tools/three/build.mjs',
    'tools/agent/host.mjs',
    'tools/agent/web.mjs',
  ])
    add(path);
  for (const root of ['src', 'crates', 'packages/native-js', 'packages/three']) {
    for (const name of readdirSync(root, { recursive: true }).sort()) {
      if (/(^|\/)(target|node_modules)\//.test(name)) continue;
      if (/\.(rs|wgsl|toml)$/.test(name) || name === 'src/host.js') add(join(root, name));
    }
  }
  return hash.digest('hex');
}

export function build(entry) {
  return bundleGame(entry, {
    before: ['tools/agent/seed.js'],
    after: ['tools/agent/driver.js'],
  });
}

async function native(bundle, config, host) {
  const windows = host === 'windows';
  if (windows ? process.platform !== 'win32' : host !== 'macos' || process.platform !== 'darwin')
    throw Error('Cannot run ' + host + ' on ' + process.platform);
  const target = resolve(process.env.CARGO_TARGET_DIR || 'target');
  execFileSync(
    process.env.CARGO || 'cargo',
    [
      'build',
      '--locked',
      '--quiet',
      '--release',
      '-p',
      'tide3d-js',
      '--bin',
      'tide-agent',
      ...(config.frameTapeBuild ? ['--features', 'frame-tape'] : []),
      ...(config.colorTimestamps ? ['--features', 'diagnostic-timestamps'] : []),
      '--target-dir',
      target,
    ],
    { stdio },
  );
  const dir = await mkdtemp(join(tmpdir(), 'tide-agent-'));
  try {
    await writeFile(join(dir, 'bundle.js'), bundle);
    await writeFile(join(dir, 'request.json'), JSON.stringify(config));
    const agent = windows ? 'tide-agent.exe' : 'tide-agent';
    execFileSync(join(target, 'release', agent), [dir], {
      stdio: ['ignore', 'ignore', process.env.TIDE_GPU_PROGRESS ? 'inherit' : 'pipe'],
    });
    const result = JSON.parse(await readFile(join(dir, 'result.json'), 'utf8'));
    if (config.sampleFrames) {
      result.samples = [];
      for (const i of config.sampleFrames)
        result.samples.push(png(await readFile(join(dir, 'frame-' + i + '.rgba')), 640, 400));
    }
    if (config.capture) result.png = png(await readFile(join(dir, 'frame.rgba')), 640, 400);
    return result;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

function summary(samples) {
  if (!samples?.length) return null;
  const sorted = [...samples].sort((a, b) => a - b),
    n = sorted.length;
  return {
    median: (sorted[(n - 1) >> 1] + sorted[n >> 1]) / 2,
    p95: sorted[Math.ceil(0.95 * n) - 1],
    samples,
  };
}

export async function run({ bundle, host, ...config }) {
  if (config.frameTape && (!config.frameTapeBuild || !config.maxInFlight))
    throw Error('Frame replay requires the diagnostic build and an in-flight limit');
  if (
    config.sampleFrames &&
    !config.sampleFrames.every((i) => Number.isSafeInteger(i) && i > 0 && i <= config.frames)
  )
    throw Error('Invalid sample frame');
  if (config.maxInFlight !== undefined) {
    if (
      ![1, 2, 3].includes(config.maxInFlight) ||
      config.headless ||
      config.paced ||
      config.trace ||
      config.colorTimestamps ||
      config.bridgeProfile
    )
      throw Error('Throughput requires 1..3 in-flight frames, rendering and no pacing or tracing');
  }
  if (config.bridgeProfile && (host !== 'macos' || config.headless))
    throw Error('Bridge profiling requires a native render');
  let result;
  if (host === 'web') {
    const { web } = await import('./web.mjs');
    result = await web(bundle, config);
  } else result = await native(bundle, config, host);
  const p = result.profile;
  if (config.frameTape) {
    // These belong to the untimed JS capture. Never attribute them to the player.
    p.recording = {};
    for (const key of ['gameplay', 'stepMs', 'renderMs', 'passes', 'triangles', 'camera']) {
      if (key in p) p.recording[key] = p[key];
      delete p[key];
    }
    if (p.replayTotals.length !== config.frames * 2) throw Error('Incomplete Rust replay');
    p.passes = p.replayTotals.filter((_, i) => i % 2 === 0);
    p.triangles = p.replayTotals.filter((_, i) => i % 2 === 1);
    delete p.replayTotals;
  }
  p.cpuMs = summary(p.cpuMs);
  p.queueMs = summary(p.queueMs);
  p.matrixMs = summary(p.matrixMs);
  return result;
}
