// Count reverse callbacks separately from JS -> Rust bridge timings. This
// instrumented run deliberately reports no performance measurements.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { build, engineId, run } from '../../agent/host.mjs';
import { hash } from '../../agent/archive.mjs';

function probe(warmup) {
  const host = globalThis.__tideHost;
  const preflight = host.materialPreflight;
  const counts = { calls: 0, accepted: 0, has: 0, identify: 0, report: 0 };
  const observe = (key, fn) => function (...args) {
    counts[key]++;
    return Reflect.apply(fn, this, args);
  };
  host.materialPreflight = function (nodes, traversal, known, ids, has, identify, report, ...rest) {
    if (globalThis.__tideGame.tick <= warmup) return preflight.apply(this, arguments);
    counts.calls++;
    const accepted = preflight.call(this, nodes, traversal, known, ids,
      observe('has', has), observe('identify', identify), observe('report', report), ...rest);
    if (accepted) counts.accepted++;
    return accepted;
  };
  const finish = globalThis.__tideFinish;
  globalThis.__tideFinish = () => {
    finish();
    globalThis.__tideReplayProbe.materialCallbacks = counts;
  };
}

const [entry = 'examples/orbit-foundry/main.ts', input = 'examples/orbit-foundry/repair.json',
  count = '482'] = process.argv.slice(2);
const ticks = Number(count), warmup = 30;
assert(Number.isSafeInteger(ticks) && ticks > warmup);
const { bundle, buildId } = await build(entry);
const events = JSON.parse(await readFile(input)).events.filter((e) => e.tick <= ticks);
const wrapped = Buffer.concat([bundle, Buffer.from(
  '\n;globalThis.__tideReady = Promise.resolve(globalThis.__tideReady).then(() => (' +
  probe.toString() + ')(' + warmup + '));',
)]);
const result = await run({
  bundle: wrapped, host: 'macos', frames: ticks, ticks, seed: 42, events, headless: false,
  capture: true, levelTicks: [ticks],
});
assert.deepEqual(result.diagnostics, []);
const { calls, accepted, has, identify, report } = result.materialCallbacks;
assert.equal(result.profile.checkpoints[0].tick, ticks);
assert.ok(calls > 0 && accepted <= calls);
console.log(JSON.stringify({
  engineId: engineId(), buildId, instrumented: hash(wrapped), input: hash(JSON.stringify(events)),
  ticks, warmup, png: hash(result.png), checkpoint: hash(JSON.stringify(result.profile.checkpoints)),
  calls, accepted, has, identify, report, callbacksPerFrame: (has + identify + report) / (ticks - warmup),
}, null, 2));
