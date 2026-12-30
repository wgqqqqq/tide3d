// Compare independent release builds with the exact same scene, pose and
// command stream. Never change material parameters to attribute stage costs.
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { bundleGame } from '../../three/native/game-bundle.mjs';
import { child } from './hosts.mjs';
import { percentile } from './stats.mjs';

const out = resolve(process.argv[2] || 'target/lumen-stages');
const builds = process.argv.slice(3).map((arg) => {
  const i = arg.indexOf('=');
  assert(i > 0 && /^[a-z0-9_-]+$/i.test(arg.slice(0, i)), 'expected name=executable');
  return [arg.slice(0, i), resolve(arg.slice(i + 1))];
});
assert(builds.length >= 2 && new Set(builds.map(([name]) => name)).size === builds.length);
mkdirSync(out, { recursive: true });
const entry = join(out, 'pose.js'),
  file = join(out, 'fixed.js');
const width = 1920,
  height = 1080,
  pose = 3.12,
  warm = 12,
  frames = 40;
writeFileSync(
  entry,
  `import {createReel} from ${JSON.stringify(resolve('examples/lumen/reel.js'))};
import {TideRenderer} from '@tide3d/three';
const r=new TideRenderer();
r.setSize(innerWidth,innerHeight,false);
const draw=createReel(r);
r.setAnimationLoop(()=>draw(2,${pose}));`,
);
writeFileSync(file, (await bundleGame(entry)).bundle);
const jobs = [],
  runs = [];
try {
  for (const [name, exe] of builds) {
    const rgba = join(out, name + '.rgba');
    const job = child(exe, [file, String(width), String(height), rgba]);
    jobs.push({ name, job });
    const info = JSON.parse(await job.receive());
    assert.equal(info.backend, 'Metal');
    assert(!info.debug);
    assert.equal(info.adapter, jobs[0].adapter ?? info.adapter);
    jobs.at(-1).adapter = info.adapter;
    await job.send(JSON.stringify([warm, 1, 0]));
    const pixels = readFileSync(rgba);
    assert.equal(pixels.length, width * height * 4);
    const reference = readFileSync(join(out, builds[0][0] + '.rgba'));
    let sum = 0,
      max = 0,
      changed = 0;
    for (let i = 0; i < pixels.length; i += 4) {
      let peak = 0;
      for (let c = 0; c < 3; c++) {
        const d = Math.abs(pixels[i + c] - reference[i + c]);
        sum += d;
        peak = Math.max(d, peak);
      }
      if (peak) changed++;
      max = Math.max(peak, max);
    }
    jobs.at(-1).vsFirst = { changed, max, mae: sum / (width * height * 3) };
  }
  // Each pair reverses order, rendering on just one device queue at a time.
  for (let round = 0; round < 4; round++) {
    for (const { name, job } of round % 2 ? [...jobs].reverse() : jobs) {
      await job.send('[4,1,0]');
      const row = await job.send(JSON.stringify([frames, 1, 0]));
      assert.equal(row.groups.length, frames);
      const costs = row.groups.map((t, i) => t - (row.groups[i - 1] || 0));
      const median = percentile(costs, 0.5);
      runs.push({ name, round, median, costs });
      console.log(name, round, median.toFixed(3));
    }
  }
  const summary = jobs.map(({ name, vsFirst }) => {
    const measures = runs.filter((r) => r.name === name);
    const costs = measures.flatMap((r) => r.costs);
    return {
      name,
      vsFirst,
      median: percentile(costs, 0.5),
      trials: measures.map((r) => +r.median.toFixed(3)),
    };
  });
  console.table(summary);
  writeFileSync(
    join(out, 'stages.json'),
    JSON.stringify(
      { width, height, pose, warm, frames, adapter: jobs[0].adapter, summary, runs },
      null,
      2,
    ),
  );
} finally {
  for (const { job } of jobs) job.close();
}
