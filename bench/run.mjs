// Run after building the companion Rust executable in release mode.
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { execFileSync } from 'node:child_process';
import { cpus, platform, arch } from 'node:os';
import assert from 'node:assert/strict';
const [threePath, executable, reportPath] = process.argv.slice(2);
assert(reportPath, 'Usage: node bench/run.mjs <three.js checkout> <bench binary> <report.json>');
const T = await import(pathToFileURL(resolve(threePath, 'src/Three.js')));
const scene = new T.ObjectLoader().parse(
  JSON.parse(readFileSync(new URL('../examples/data/scene.json', import.meta.url))),
);
const boat = scene.getObjectByName('Sailboat');
const targets = [];
scene.updateMatrixWorld(true);
scene.traverseVisible((n) => {
  n.matrixAutoUpdate = false;
  if (n.isMesh) targets.push(n);
});
assert.equal(targets.length, 898);
const frames = 3000,
  warmup = 600;
function three() {
  const sink = new Float32Array(targets.length * 16);
  const ns = [],
    snapshots = [];
  for (let i = 0; i < warmup + frames; i++) {
    const x = (i % 128) / 32;
    const start = process.hrtime.bigint();
    boat.matrix.elements[12] = x;
    boat.matrixWorldNeedsUpdate = true;
    scene.updateMatrixWorld();
    for (let j = 0; j < targets.length; j++) targets[j].matrixWorld.toArray(sink, j * 16);
    const delta = Number(process.hrtime.bigint() - start);
    if (i >= warmup) {
      ns.push(delta);
      if ([0, frames / 2, frames - 1].includes(i - warmup)) snapshots.push(Array.from(sink));
    }
  }
  return { ns, snapshots };
}
function rust(name) {
  return JSON.parse(
    execFileSync(executable, [name, String(frames), String(warmup)], {
      maxBuffer: 8 * 1024 * 1024,
    }),
  );
}
function stats(ns) {
  const ordered = [...ns].sort((a, b) => a - b);
  const us = (q) => ordered[Math.ceil(ordered.length * q) - 1] / 1000;
  return { p50_us: us(0.5), p95_us: us(0.95), p99_us: us(0.99) };
}
const samples = { tide: [], three: [], bevy: [] },
  orders = [
    ['tide', 'three', 'bevy'],
    ['bevy', 'tide', 'three'],
    ['three', 'bevy', 'tide'],
  ];
const maxError = { tide: 0, bevy: 0 };
for (const order of orders) {
  const batch = {};
  for (const name of order) {
    batch[name] = name === 'three' ? three() : rust(name);
    assert.equal(batch[name].ns.length, frames);
    samples[name].push(...batch[name].ns);
  }
  const reference = batch.three.snapshots.flat();
  for (const name of ['tide', 'bevy']) {
    const values = batch[name].snapshots.flat(2);
    assert.equal(values.length, reference.length);
    for (let i = 0; i < values.length; i++)
      maxError[name] = Math.max(maxError[name], Math.abs(values[i] - reference[i]));
    assert(maxError[name] < 1e-4, name + ' matrix mismatch ' + maxError[name]);
  }
}
const report = {
  scope:
    'CPU hierarchy propagation and ordered extraction into 898 preallocated float32 matrices. Excludes asset loading, rendering and presentation.',
  hardware: cpus()[0].model,
  platform: platform(),
  arch: arch(),
  node: process.version,
  three: T.REVISION,
  bevy: '0.18.1',
  warmup,
  frames,
  orders,
  maxError,
  stats: Object.fromEntries(Object.entries(samples).map(([k, v]) => [k, stats(v)])),
};
console.log(JSON.stringify(report, null, 2));
writeFileSync(reportPath, JSON.stringify({ ...report, ns: samples }, null, 2) + '\n');
