// The timing loop and the evidence run are separate processes per arm.
// No camera, entity or route can be supplied by the caller.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { cpus, totalmem } from 'node:os';
import { resolve, join } from 'node:path';
import { parseArgs } from 'node:util';
import { engineId } from '../../agent/host.mjs';
import { setup, entry } from './harbor/trial.mjs';
import { events, shots, trial } from './harbor/mission.mjs';
import { checkTrial, comparePixels, sameState, sha } from './harbor/audit.mjs';
import { summarize } from './harbor/statistics.mjs';

const { values } = parseArgs({
  options: { audit: { type: 'boolean' }, sweep: { type: 'boolean' } },
});
const out = resolve('target/beta-4', values.audit ? 'audit' : 'abcd');
const ladder = values.sweep ? [2000, 5000, 8000, 10000] : [10000];
// Each arm occupies each position once. Each ordered pair occurs once
// within a row across these four independent repetitions.
const schedule = values.audit ? [] : ['ABDC', 'BCAD', 'CDBA', 'DACB'];
const host = {
  product: execFileSync('sw_vers', ['-productVersion'], { encoding: 'utf8' }).trim(),
  processor: cpus()[0].model,
  logicalCpus: cpus().length,
  memoryBytes: totalmem(),
  node: process.version,
  machine: process.arch,
};
const json = (file, obj) => writeFile(file, JSON.stringify(obj, null, 2) + '\n');
const identity = engineId();
await mkdir(out, { recursive: true });
await rm(join(out, 'summary.json'), { force: true });
const summaries = [];
for (const population of ladder) {
  const dir = join(out, String(population));
  const record = (file, obj) => json(join(dir, file + '.json'), obj);
  await rm(join(dir, 'report.json'), { force: true });
  const suite = await setup(dir, population);
  try {
    if (population === ladder[0])
      execFileSync(process.execPath, ['tools/three/reference/harbor/parity.mjs'], {
        stdio: 'inherit',
      });
    const { ids, manifest } = suite;
    assert.equal(ids.C, ids.D);
    assert.equal(new Set(Object.values(ids)).size, 3);
    const workload = {
      population,
      vehicles: 480,
      walkers: population - 480,
      builds: ids,
      assets: manifest,
      engine: identity,
      entry,
      wasm: sha(await readFile(join(dir, 'site/backend_bg.wasm'))),
      input: sha(JSON.stringify(events)),
      config: trial(false),
      evidence: trial(true),
      quality: {
        width: 640,
        height: 400,
        shadow: 1024,
        filter: 'PCF',
        msaa: false,
        ocean: 'scrolling normal',
        fog: 'FogExp2',
        cinematic: false,
      },
      schedule,
    };
    await record('workload', workload);
    const proof = {},
      pixels = {},
      devices = {};
    const timings = { A: [], B: [], C: [], D: [] };
    let saveHash;
    async function run(group, round) {
      const audit = round === 0;
      console.log(
        new Date().toISOString(),
        population,
        group,
        audit ? 'evidence' : 'round ' + round,
      );
      const run = await suite.measure(group, trial(audit));
      const { samples, saveText, ...raw } = run;
      const label = group + '-' + (audit ? 'proof' : round);
      if (audit) {
        for (const [index, tick] of shots.entries())
          await writeFile(join(dir, group + '-' + tick + '.png'), samples[index]);
        await writeFile(join(dir, group + '-save.json'), saveText);
      }
      await record(label, { ...raw, saveHash: sha(saveText) });
      const hash = checkTrial(group, run, population, manifest, audit);
      if (saveHash === undefined) saveHash = hash;
      else assert.equal(hash, saveHash, 'Save bytes differ for ' + label);
      const p = run.profile;
      const device = { backend: p.backend, adapter: p.adapter, browser: p.browser };
      if (audit) {
        devices[group] = device;
        proof[group] = run;
        // Group A's audited state was verified by checkTrial. It now serves
        // as the reference for other groups and all independent timing runs.
        if (group === 'A') return;
        for (const [i, checkpoint] of p.checkpoints.entries()) {
          const reference = proof.A.profile.checkpoints[i];
          sameState(reference.harbor, checkpoint.harbor, label + '.' + checkpoint.tick);
          assert.deepEqual(
            checkpoint.scene,
            reference.scene,
            'Different workload at ' + label + ' ' + checkpoint.tick,
          );
        }
        const base = group === 'D' ? 'C' : 'A',
          pair = base + group;
        pixels[pair] = shots.map((tick, i) => ({
          tick,
          ...comparePixels(proof[base].samples[i], samples[i], pair),
        }));
      } else {
        assert.deepEqual(device, devices[group]);
        timings[group].push(p);
      }
      sameState(proof.A.harbor, run.harbor, label + '.final');
    }
    for (const group of 'ABCD') await run(group, 0);
    assert.deepEqual(devices.A, devices.B);
    assert.equal(devices.A.browser, devices.C.browser);
    const checkpoints = proof.A.profile.checkpoints.map(({ tick, frame, scene, harbor }, i) => {
      const rendered = {};
      for (const group of 'ABCD') {
        const p = proof[group].profile;
        const shadow = p.checkpoints[i].shadowTriangles;
        rendered[group] = {
          calls: p.calls[frame - 1],
          reportedTriangles: p.triangles[frame - 1],
          shadowTriangles: shadow,
          mainTriangles: p.triangles[frame - 1] - (shadow ?? 0),
        };
      }
      return {
        tick,
        view: harbor.camera.view,
        moving: harbor.pedestrians.moving,
        drawn: harbor.pedestrians.drawn,
        meshes: scene.meshes.length,
        triangles: scene.triangles,
        sceneHash: sha(JSON.stringify(scene)),
        rendered,
      };
    });
    await record('evidence', { devices, saveHash, pixels, checkpoints });
    for (const [i, row] of schedule.entries()) for (const group of row) await run(group, i + 1);
    const measurements = {};
    if (!values.audit) {
      for (const [group, runs] of Object.entries(timings)) {
        measurements[group] = {
          combined: summarize(runs),
          rounds: runs.map((p) => summarize([p])),
        };
      }
      console.table(
        Object.entries(measurements).map(([group, { combined: c }]) => ({
          population,
          group,
          frames: c.active.count,
          cpu50: c.active.cpuMs.p50,
          cpu95: c.active.cpuMs.p95,
          queue50: c.active.queueMs.p50,
          queue95: c.active.queueMs.p95,
          save50: c.save.queueMs.p50,
          max: c.active.queueMs.max,
        })),
      );
    }
    assert.equal(engineId(), identity, 'Engine changed during benchmark');
    const report = { host, workload, devices, saveHash, pixels, checkpoints, measurements };
    await record('report', report);
    summaries.push({ population, saveHash, devices, measurements });
  } finally {
    suite.close();
  }
}
await json(join(out, 'summary.json'), { host, schedule, ladder, summaries });
console.log('Verified', ladder.join('/'), out);
