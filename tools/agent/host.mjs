// Build one immutable entry for QuickJS and the browser. Rust is rebuilt by
// Cargo on demand, never silently reused from a different source checkout.
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { readdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { png } from '../compare/frame-metrics.mjs';

const revision = '9f75186752b0f456519e854f49f326e368bfa956';
const stdio = ['ignore', 2, 2];
const requireNative = createRequire(new URL('../three/native/package.json', import.meta.url));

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

export async function build(entry) {
  const { build } = process.env.ESBUILD
    ? await import(process.env.ESBUILD)
    : requireNative('esbuild');
  const core = execFileSync(
    'git',
    [
      '-C',
      resolve(process.env.THREE_DIR || '../three.js'),
      'show',
      revision + ':build/three.core.js',
    ],
    { maxBuffer: 4 << 20 },
  );
  const result = await build({
    stdin: {
      contents:
        'import "./tools/agent/seed.js"; import ' +
        JSON.stringify(resolve(entry)) +
        '; import "./tools/agent/driver.js";',
      resolveDir: process.cwd(),
    },
    bundle: true,
    platform: 'neutral',
    format: 'iife',
    target: 'es2022',
    minify: true,
    write: false,
    inject: [resolve('tools/three/text-decoder.js')],
    plugins: [
      {
        name: 'tide-agent',
        setup(api) {
          api.onResolve({ filter: /^(three|@tide3d\/three)$/ }, () => ({
            path: resolve('packages/three/index.js'),
          }));
          api.onResolve({ filter: /^@tide3d\/engine$/ }, () => ({
            path: resolve('packages/engine/index.js'),
          }));
          api.onResolve({ filter: /^\.\/three\.core\.js$/ }, () => ({
            path: 'r188',
            namespace: 'core',
          }));
          api.onLoad({ filter: /.*/, namespace: 'core' }, () => ({ contents: core }));
          api.onResolve({ filter: /^\.\/backend\.js$/ }, () => ({
            path: resolve('tools/three/native/binding.js'),
          }));
        },
      },
    ],
  });
  const bundle = Buffer.from(result.outputFiles[0].contents);
  return { bundle, buildId: createHash('sha256').update(bundle).digest('hex') };
}

async function native(bundle, config) {
  if (process.platform !== 'darwin') throw Error('The macos host requires macOS');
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
      '--target-dir',
      target,
    ],
    { stdio },
  );
  const dir = await mkdtemp(join(tmpdir(), 'tide-agent-'));
  try {
    await writeFile(join(dir, 'bundle.js'), bundle);
    await writeFile(join(dir, 'request.json'), JSON.stringify(config));
    execFileSync(join(target, 'release/tide-agent'), [dir], {
      stdio: ['ignore', 'ignore', 'pipe'],
    });
    const result = JSON.parse(await readFile(join(dir, 'result.json'), 'utf8'));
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
  let result;
  if (host === 'web') {
    const { web } = await import('./web.mjs');
    result = await web(bundle, config);
  } else result = await native(bundle, config);
  const p = result.profile;
  p.cpuMs = summary(p.cpuMs);
  p.queueMs = summary(p.queueMs);
  p.matrixMs = summary(p.matrixMs);
  return result;
}
