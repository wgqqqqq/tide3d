// Package raw RGBA8 readbacks without browser color conversion.
import { readFile, writeFile } from 'node:fs/promises';
import { crc32, deflateSync } from 'node:zlib';
import assert from 'node:assert/strict';
import { advanced } from './advanced.mjs';
const out = 'target/platforms/';
const hosts = ['ios', 'android', 'macos', 'web'];
const width = 768,
  height = 512;
const ticks = [90, 221, 420];
const modes = ['auto', 'direct', 'gpu'];
const rotations = [];
// Optional earlier sweeps must use the same devices, scene counts and RGBA bytes.
const sweeps = [...process.argv.slice(2).map((p) => p + '/'), out];
const data = { width, height, ticks, hosts, sweeps: sweeps.length, scenes: {}, devices: {} };
const images = {};
const u32 = (n) => {
  const word = Buffer.alloc(4);
  word.writeUInt32BE(n);
  return word;
};
function png(pixels) {
  function chunk(tag, bytes = Buffer.alloc(0)) {
    const body = Buffer.concat([Buffer.from(tag), bytes]);
    return Buffer.concat([u32(bytes.length), body, u32(crc32(body))]);
  }
  const pitch = width * 4;
  const rows = Buffer.alloc((pitch + 1) * height);
  for (let i = 0; i < height; i++) {
    const offset = i * (pitch + 1);
    rows[offset] = 1;
    for (let j = 0; j < pitch; j++) {
      const k = i * pitch + j;
      rows[offset + 1 + j] = pixels[k] - (j >= 4 ? pixels[k - 4] : 0);
    }
  }
  return Buffer.concat([
    Buffer.from('89504e470d0a1a0a', 'hex'),
    chunk('IHDR', Buffer.concat([u32(width), u32(height), Buffer.from([8, 6, 0, 0, 0])])),
    chunk('IDAT', deflateSync(rows)),
    chunk('IEND'),
  ]);
}
function difference(reference, actual) {
  let sum = 0,
    changed = 0,
    peak = 0,
    over16 = 0;
  for (let i = 0; i < actual.length; i += 4) {
    let max = 0;
    for (let c = 0; c < 3; c++) {
      const d = Math.abs(reference[i + c] - actual[i + c]);
      sum += d;
      max = Math.max(max, d);
    }
    changed += max > 0;
    over16 += max > 16;
    peak = Math.max(peak, max);
  }
  return { mae: +(sum / (width * height * 3)).toFixed(8), changed, peak, over16 };
}
function summary(values) {
  assert(values.every((v) => Number.isFinite(v) && v >= 0));
  const sorted = values.toSorted((a, b) => a - b);
  const rank = (p) => +sorted[Math.ceil(p * sorted.length) - 1].toFixed(3);
  return { p50: rank(0.5), p95: rank(0.95) };
}
for (const name of Object.keys(advanced)) {
  const scene = (data.scenes[name] = { auto: {}, direct: {}, gpu: {} });
  const expected = {
    instancing_scatter: [4001, 3],
    performance_renderbundle: [4010, 15],
    lights_dynamic: [104, 8],
  }[name];
  for (const host of hosts) {
    const samples = [];
    for (const [index, root] of sweeps.entries()) {
      const raw = JSON.parse(await readFile(root + host + '/' + name + '.json', 'utf8'));
      assert.equal(raw.name, name);
      if (host !== 'web') assert.equal(raw.debug, false);
      assert.equal(
        raw.backend,
        { ios: 'Metal', android: 'Vulkan', macos: 'Metal', web: 'WebGPU' }[host],
      );
      assert(raw.environment);
      const device = {
        backend: raw.backend,
        adapter: raw.adapter,
        chrome: raw.chrome,
        environment: raw.environment,
      };
      if (data.devices[host]) assert.deepEqual(data.devices[host], device);
      data.devices[host] = device;
      assert([0, 1, 2].includes(raw.rotation));
      rotations[index] ??= raw.rotation;
      assert.equal(rotations[index], raw.rotation, 'Mixed sweep numbers');
      const order = [...modes.slice(raw.rotation), ...modes.slice(0, raw.rotation)];
      assert.deepEqual(
        raw.passes.map((p) => p.mode),
        [...order, ...order.toReversed()],
      );
      for (const p of raw.passes) {
        assert.deepEqual([p.instances, p.draws], expected);
        assert.equal(p.cpu.length, 96);
        assert.equal(p.batches.length, 8);
        assert(['Direct', 'Instanced', 'Masked'].includes(p.path));
        assert.equal(p.driven, p.path !== 'Direct');
        if (p.path === 'Masked') assert(host === 'ios' && p.mode === 'gpu');
        if (p.mode === 'direct') assert(!p.driven);
        if (p.mode === 'gpu' && host !== 'ios') assert.equal(p.path, 'Instanced');
        if (p.driven) {
          assert(p.visible > 0 && p.visible <= p.instances && Number.isInteger(p.visible));
          assert(
            Number.isInteger(p.dispatches) && p.dispatches >= p.classified && p.classified >= 0,
          );
        } else {
          assert.deepEqual([p.visible, p.dispatches, p.classified], [null, 0, 0]);
        }
      }
      samples.push(...raw.passes);
    }
    for (const mode of modes) {
      const passes = samples.filter((p) => p.mode === mode);
      const { path, classified, dispatches, visible } = passes[0];
      for (const p of passes)
        assert.deepEqual(
          [p.path, p.classified, p.dispatches, p.visible],
          [path, classified, dispatches, visible],
        );
      scene[mode][host] = {
        driven: passes[0].driven,
        path,
        classified,
        dispatches,
        visible,
        cpu: summary(passes.flatMap((p) => p.cpu)),
        batch: summary(passes.flatMap((p) => p.batches)),
        repeats: passes.map((p) => summary(p.batches).p50),
        frames: {},
      };
    }
  }
  for (const tick of ticks) {
    const raw = {};
    for (const mode of modes) {
      const frames = (raw[mode] = {});
      for (const host of hosts) {
        const key = host + '/' + name + '-' + mode + '-' + tick;
        const bytes = await readFile(out + key + '.rgba');
        assert.equal(bytes.length, width * height * 4);
        assert(
          bytes.some((v, i) => v !== bytes[i % 4]),
          'Empty frame for ' + key,
        );
        for (const root of sweeps.slice(0, -1)) {
          assert(
            bytes.equals(await readFile(root + key + '.rgba')),
            'Different pixels between sweeps for ' + key,
          );
        }
        frames[host] = bytes;
        const encoded = png(bytes);
        await writeFile(out + key + '.png', encoded);
        if (mode === 'auto') {
          images[name + '-' + tick + '-' + host] =
            'data:image/png;base64,' + encoded.toString('base64');
        }
      }
      for (const host of hosts) {
        const row = (scene[mode][host].frames[tick] = {});
        for (const other of hosts)
          if (other !== host) {
            const error = difference(frames[other], frames[host]);
            assert(
              error.mae < 4,
              'Inspect ' + [name, mode, tick, host, other, error.mae].join(' '),
            );
            row[other] = error;
          }
      }
    }
    for (const host of hosts) {
      for (const mode of ['direct', 'gpu']) {
        const error = difference(raw.auto[host], raw[mode][host]);
        assert.equal(
          error.changed,
          0,
          'Unexpected RGB mismatch ' + [host, name, mode, tick].join(' '),
        );
        scene.auto[host].frames[tick][mode] = error;
      }
    }
  }
}
data.rotations = rotations;
const summaryData = {
  ...data,
  units: 'ms',
  batchesPerMode: 16 * sweeps.length,
  framesPerMode: 192 * sweeps.length,
  scenes: {},
};
for (const [name, scene] of Object.entries(data.scenes)) {
  const entry = (summaryData.scenes[name] = {});
  for (const [mode, readings] of Object.entries(scene)) {
    const errors = Object.values(readings).flatMap((r) =>
      Object.values(r.frames).flatMap((row) => hosts.filter((h) => h in row).map((h) => row[h])),
    );
    entry[mode] = {
      maxPairwiseFrameError: Object.fromEntries(
        ['mae', 'changed', 'peak', 'over16'].map((key) => [
          key,
          Math.max(...errors.map((e) => e[key])),
        ]),
      ),
      timings: Object.fromEntries(
        hosts.map((h) => {
          const { frames, ...timings } = readings[h];
          return [h, timings];
        }),
      ),
    };
  }
  for (const mode of ['direct', 'gpu'])
    entry[mode].maxChangedPixelsVsAuto = Math.max(
      ...hosts.flatMap((h) => ticks.map((t) => scene.auto[h].frames[t][mode].changed)),
    );
}
await writeFile(out + 'summary.json', JSON.stringify(summaryData, null, 2) + '\n');
await writeFile(out + 'results.json', JSON.stringify(data, null, 2) + '\n');
// Historical comparison is only meaningful for the recorded host combination.
const baseline = JSON.parse(await readFile('docs/compare-platforms-legacy.json', 'utf8'));
if (
  hosts.every((h) =>
    ['backend', 'adapter', 'chrome', 'environment'].every(
      (k) => baseline.devices[h][k] === data.devices[h][k],
    ),
  )
)
  data.baseline = baseline;
const template = await readFile('examples/compare/platforms.html', 'utf8');
assert(template.includes('PLATFORM_DATA'));
const json = JSON.stringify({ ...data, images }).replaceAll('<', '\\u003c');
await writeFile(
  out + 'report.html',
  template.replace('PLATFORM_DATA', () => json),
);
console.log('Offline comparison in ' + out + 'report.html');
