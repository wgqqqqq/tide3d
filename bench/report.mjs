// Bundle a pair of measurements into an offline report. Never embed raw markup
// from system/adapter strings in the HTML or its script.
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import assert from 'node:assert/strict';
const folder = resolve(process.argv[2] || 'target/results');
const runs = [folder, ...process.argv.slice(3)].map((dir) => {
  const read = (file) => JSON.parse(readFileSync(resolve(dir, file), 'utf8'));
  const cpu = read('transforms.json');
  const gpu = read('frames.json');
  assert(!gpu.debug_assertions, 'Use a release build.');
  assert(cpu.orders.every((order) => order.length === 3));
  for (const name of ['bevy', 'tide', 'three']) {
    assert(cpu.ns[name].length === cpu.frames * cpu.orders.length);
    assert(cpu.ns[name].every((t) => Number.isFinite(t) && t > 0));
  }
  return { cpu, gpu };
});
const template = readFileSync(new URL('report.html', import.meta.url), 'utf8');
const payload = JSON.stringify(runs).replaceAll('<', '\\u003c');
writeFileSync(
  resolve(folder, 'report.html'),
  template.replace('/* RESULTS */ null', () => payload),
);
