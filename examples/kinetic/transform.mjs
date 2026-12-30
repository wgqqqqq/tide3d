// Run from the repository root. Node checks the game's real instance buffers outside Rust timing.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { cpus } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { capture, T } from './reference.mjs';

export function checkMatrices(bytes, count, times) {
  assert.equal(bytes.length, times.length * count * 16 * 4);
  const draw = capture(count);
  let offset = 0,
    maxAbs = 0,
    differingMatrices = 0;
  for (const time of times) {
    const { bands } = draw(time);
    let n = 0;
    for (const band of bands) {
      const js = band.instanceMatrix.array;
      for (let i = 0; i < band.count; i++, n++) {
        let error = 0;
        for (let col = 0; col < 16; col++, offset += 4) {
          error = Math.max(error, Math.abs(bytes.readFloatLE(offset) - js[i * 16 + col]));
        }
        assert.ok(error <= 1e-5, `time=${time} instance=${n} maxAbs=${error}`);
        if (error > 0) differingMatrices++;
        maxAbs = Math.max(maxAbs, error);
      }
    }
    assert.equal(n, count);
  }
  return { times, matrices: times.length * count, floats: offset / 4, maxAbs, differingMatrices };
}

const source = (name) => fileURLToPath(new URL(name, import.meta.url));
const sha = (name) =>
  createHash('sha256')
    .update(readFileSync(source(name)))
    .digest('hex');

export function compile(dir) {
  mkdirSync(dir, { recursive: true });
  const binary = join(dir, 'transform');
  execFileSync('rustc', ['--edition=2024', '-O', source('transform.rs'), '-o', binary]);
  return binary;
}

export function measure(binary, count = 5000, frames = 120, warmup = 16, times = [0, 1.25, 3.75]) {
  const hz = 60;
  const bytes = execFileSync(binary, [count, warmup, frames, hz, ...times].map(String), {
    maxBuffer: frames * 8 + times.length * count * 64,
  });
  const ns = Array.from({ length: frames }, (_, i) => Number(bytes.readBigUInt64LE(i * 8)));
  ns.sort((a, b) => a - b);
  const ms = (p) => ns[Math.ceil(p * frames) - 1] / 1e6;
  const parity = checkMatrices(bytes.subarray(frames * 8), count, times);
  return {
    scope:
      'CPU matrix generation into a reused f32 buffer only, excluding scene sync and rendering',
    count,
    frames,
    warmup,
    hz,
    rustMs: { p50: ms(0.5), p95: ms(0.95) },
    parity,
    sourceSha256: sha('kinetic.js'),
    rustSha256: sha('transform.rs'),
    three: T.REVISION,
    cpu: cpus()[0].model,
    rustc: execFileSync('rustc', ['--version'], { encoding: 'utf8' }).trim(),
    flags: '--edition=2024 -O',
  };
}

if (import.meta.main) {
  const dir = process.argv[2] || 'target/kinetic-dev';
  const result = measure(compile(dir));
  writeFileSync(join(dir, 'transform.json'), JSON.stringify(result, null, 2) + '\n');
  console.log(result);
}
