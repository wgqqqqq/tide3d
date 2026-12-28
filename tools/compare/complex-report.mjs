// Verify the workload before presenting any timings. Each sample is the wall
// time of four submissions including the queue wait, divided by four.
import { readFile, writeFile, stat } from 'node:fs/promises';
import assert from 'node:assert/strict';
import { png, summary, difference, width, height } from './frame-metrics.mjs';
const root = 'target/complex/';
const ticks = [90, 221, 420];
const hosts = ['macos', 'web', 'ios', 'android'];
const backend = { macos: 'Metal', web: 'WebGPU', ios: 'Metal', android: 'Vulkan' };
const scenes = {},
  devices = {},
  images = {};
const meta = JSON.parse(await readFile('target/architecture/scene.json', 'utf8'));
const triangles = meta.triangles.reduce((a, b) => a + b, 0);
const size = (await stat('target/architecture/scene.glb')).size;
assert.equal(triangles, 3747018);
assert.equal(meta.triangles.length, 405);
const csv = [
  'scene,host,backend,path,draws,visible,visibility_dispatches,p50_ms,p95_ms,cpu_p50_ms,cpu_p95_ms,rss_peak_kib,max_rgb_mae,terrain_upload_bytes,crowd_placement_bytes',
];
for (const name of ['sponza', 'actor_parade', 'world_stream']) {
  const table = (scenes[name] = {});
  const references = {};
  for (const host of hosts) {
    const base = root + host + '/' + name;
    const r = JSON.parse(await readFile(base + '.json', 'utf8'));
    assert.equal(r.name, name);
    assert.equal(r.backend, backend[host]);
    if (host !== 'web') assert.equal(r.debug, false);
    assert(r.adapter && r.environment);
    const device = {
      adapter: r.adapter,
      backend: r.backend,
      environment: r.environment,
      chrome: r.chrome,
    };
    if (devices[host]) assert.deepEqual(devices[host], device);
    devices[host] = device;
    const mobile = host === 'ios' || host === 'android';
    assert.deepEqual(
      r.passes.map((p) => p.mode),
      ['auto', 'auto'],
    );
    const p = r.passes[0];
    for (const pass of r.passes) {
      assert.equal(pass.lastTick, 221, 'Rebuild the comparison app for the current route');
      assert.equal(pass.cpu.length, 32);
      assert.equal(pass.batches.length, 8);
      assert(pass.batches.every((ms) => ms > 0));
      if (mobile) assert(pass.telemetry?.rssKiB > 0 && pass.telemetry?.peakRssKiB > 0);
      const { metrics, crowd, terrain, visibility } = pass.details;
      assert.equal(pass.dispatches, visibility);
      assert.equal(pass.driven, pass.path !== 'Direct');
      for (const key of ['path', 'draws', 'instances', 'visible', 'dispatches'])
        assert.equal(pass[key], p[key], key);
      if (name === 'sponza') {
        assert.deepEqual(metrics, [405, 1, 1, size]);
        assert.equal(pass.draws, 405);
        assert(['Grouped', 'Direct'].includes(pass.path));
        assert.equal(visibility, pass.path === 'Grouped' ? 1 : 0);
        if (pass.driven) assert(pass.visible > 0 && pass.visible <= 405);
      } else if (name === 'actor_parade') {
        assert.deepEqual(metrics, [10000, 5, 166, 680000]);
        assert.equal(crowd.actors, 10000);
        assert.equal(crowd.draws, 1);
        assert.equal(crowd.uploaded, metrics[3]);
        if (pass.visible !== null) assert(pass.visible > 0 && pass.visible <= 10000);
      } else {
        assert.deepEqual(metrics.slice(0, 3), [81, 106, 15264]);
        assert(metrics[3] > 0);
        assert.equal(terrain.cells, 81);
        assert.equal(terrain.resident, 106);
        assert(terrain.bytes > 0 && terrain.evicted > 0, 'Timed route did not page in new terrain');
        assert.equal(terrain.draws, terrain.indirect ? 1 : 81);
      }
    }
    const frames = {};
    for (const tick of ticks) {
      const pixels = await readFile(base + '-auto-' + tick + '.rgba');
      assert.equal(pixels.length, width * height * 4);
      if (host === 'macos') references[tick] = pixels;
      frames[tick] = difference(references[tick], pixels);
      const encoded = png(pixels);
      assert(encoded.length > 10000, 'Frame looks empty');
      const key = host + '/' + name + '-' + tick;
      images[key] = encoded.toString('base64');
      await writeFile(root + key + '.png', encoded);
    }
    assert(
      new Set(ticks.map((t) => images[host + '/' + name + '-' + t])).size === 3,
      'Frozen replay',
    );
    const maxMAE = Math.max(...Object.values(frames).map((f) => f.mae));
    assert(maxMAE < 1, 'RGB error exceeds one level per channel on average');
    const cpu = summary(r.passes.flatMap((q) => q.cpu));
    const time = summary(r.passes.flatMap((q) => q.batches));
    const peak = mobile ? Math.max(...r.passes.map((q) => q.telemetry.peakRssKiB)) : null;
    const { crowd, terrain } = p.details;
    const draws = p.draws + crowd.draws + terrain.draws;
    const path =
      name === 'actor_parade' ? (p.visible === null ? 'Skinning' : 'Skinning + cull') : p.path;
    table[host] = {
      time,
      cpu,
      peak,
      frames,
      maxMAE,
      path,
      draws,
      visible: p.visible,
      details: p.details,
      ordinaryPath: p.path,
      instances: p.instances,
      dispatches: p.dispatches,
    };
    csv.push(
      [
        name,
        host,
        r.backend,
        path,
        draws,
        p.visible,
        p.dispatches,
        time.p50,
        time.p95,
        cpu.p50,
        cpu.p95,
        peak,
        maxMAE,
        terrain.bytes,
        crowd.uploaded,
      ].join(','),
    );
  }
}
const data = { hosts, ticks, scenes, devices, triangles, width, height };
const html = await readFile('examples/compare/complex.html', 'utf8');
await writeFile(root + 'summary.json', JSON.stringify(data, null, 2) + '\n');
await writeFile(root + 'metrics.csv', csv.join('\n') + '\n');
await writeFile(
  root + 'report.html',
  html.replace('COMPLEX_DATA', () =>
    JSON.stringify({ ...data, images }).replaceAll('<', '\\u003c'),
  ),
);
console.log(csv.join('\n'));
