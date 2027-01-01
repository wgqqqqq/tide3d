// Alpha-3 Extreme Stress Tier — 10,000 Buildings & > 100,000,000 Source Triangles
// Separately measures and verifies on both macOS Metal and Chrome WebGPU:
//   1. Source triangles (>= 100,000,000 real procedural architectural triangles across 10,000 buildings)
//   2. Resident triangles (active 3-tier HLOD GPU buffers: LOD0 + LOD1 + LOD2, while distant cells stay unloaded)
//   3. Submitted triangles (after camera frustum culling)
//   4. Actual drawn draw calls & triangles reported by tide3d-three (Metal / WebGPU)
// Plus a 20-cell metropolis flyover round-trip proving real partition streaming & zero leaks.
import assert from 'node:assert/strict';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { build, engineId, run } from '../../agent/host.mjs';

const out = resolve(process.argv[2] || 'target/alpha-3/megacity-100m');
await rm(out, { recursive: true, force: true });
await mkdir(out, { recursive: true });

const { bundle, buildId } = await build('examples/megacity-100m/main.ts');

function pct(values, p) {
  if (!values.length) return 0;
  const s = [...values].sort((a, b) => a - b);
  return Number(s[Math.min(s.length - 1, Math.floor((s.length - 1) * p))].toFixed(3));
}

// Fly east +400 m (~6-7 cells), then return west to center and let async streamPartition settle
const stepsPerFrame = 4;
const totalTicks = 660;
const events = [
  { tick: 1, action: 'cruise', pressed: true },
  { tick: 2, action: 'cruise', pressed: false }, // disable auto-cruise -> deterministic flyover
  { tick: 64, action: 'right', pressed: true },
  { tick: 314, action: 'right', pressed: false }, // +400 m east (~6-7 cells)
  { tick: 334, action: 'left', pressed: true },
  { tick: 584, action: 'left', pressed: false }, // return to center (0, 0), 76 ticks settle
];

const report = {
  engineId: engineId(),
  buildId,
  resolution: '640x400',
  hosts: {},
};

for (const host of ['macos', 'web']) {
  const res = await run({
    bundle,
    host,
    seed: 42,
    headless: false,
    capture: true,
    events,
    ticks: totalTicks,
    frames: totalTicks / stepsPerFrame,
    stepsPerFrame,
    levelTicks: [60, 324, totalTicks],
  });

  assert.deepEqual(res.diagnostics, [], `${host} diagnostics`);
  const [cpStart, cpEast, cpEnd] = res.profile.checkpoints.map((c) => c.state.components.megacity);

  assert.equal(cpStart.totalBuildings, 10_000, `${host}: expected 10,000 buildings`);
  assert.ok(
    cpStart.sourceTriangles >= 100_000_000,
    `${host}: expected >= 100,000,000 source triangles, got ${cpStart.sourceTriangles}`,
  );
  assert.equal(cpStart.lod0Cells, 1, `${host}: expected 1 LOD0 cell`);
  assert.ok(
    cpStart.lod0Buildings >= 6 && cpStart.lod0Buildings <= 25,
    `${host}: expected 6..25 distance-promoted LOD0 buildings, got ${cpStart.lod0Buildings}`,
  );
  assert.ok(cpStart.lod1Cells >= 16 && cpStart.lod2Cells >= 60, `${host}: expected active LOD1 & LOD2 rings`);
  assert.ok(cpStart.unloadedCells >= 200, `${host}: expected >= 200 unloaded cells`);
  assert.ok(
    cpEnd.innerRetired >= 20 && cpEnd.outerRetired >= 40,
    `${host}: expected real partition streaming retirements (inner=${cpEnd.innerRetired}, outer=${cpEnd.outerRetired})`,
  );
  assert.ok(
    cpEnd.submittedTriangles < cpEnd.residentTriangles,
    `${host}: expected frustum culling (submitted ${cpEnd.submittedTriangles} < resident ${cpEnd.residentTriangles})`,
  );
  // Returning to center restores the exact same resident cell & triangle count (zero leaks)
  assert.equal(
    cpEnd.residentBuildings,
    cpStart.residentBuildings,
    `${host}: resident buildings should match after round-trip`,
  );
  assert.equal(
    cpEnd.residentTriangles,
    cpStart.residentTriangles,
    `${host}: resident triangles should match after round-trip`,
  );

  await writeFile(join(out, `${host}-megacity.png`), res.png);

  const steadyCpu = res.profile.cpuMs.samples.slice(16);
  const steadyQueue = res.profile.queueMs.samples.slice(16);
  const frameStats = res.profile.lastFrame;

  report.hosts[host] = {
    backend: res.profile.backend,
    totalBuildings: cpEnd.totalBuildings,
    totalCells: cpEnd.totalCells,
    bc7ArchiveBytes: cpEnd.bc7ArchiveBytes,
    archetypes: cpEnd.archetypes,
    // Four explicitly separated Alpha-3 geometry accounting tiers:
    sourceTriangles: cpEnd.sourceTriangles,
    residentBuildings: cpEnd.residentBuildings,
    residentSourceTriangles: cpEnd.residentSourceTriangles,
    residentTriangles: cpEnd.residentTriangles,
    submittedMeshes: cpEnd.submittedMeshes,
    submittedTriangles: cpEnd.submittedTriangles,
    frustumCulledMeshes: cpEnd.frustumCulledMeshes,
    frustumCulledTriangles: cpEnd.frustumCulledTriangles,
    drawnCalls: frameStats.draws,
    drawnTriangles: frameStats.triangles,
    hlodCompressionRatio: cpEnd.hlodCompressionRatio,
    cells: {
      lod0: cpEnd.lod0Cells,
      lod1: cpEnd.lod1Cells,
      lod2: cpEnd.lod2Cells,
      unloaded: cpEnd.unloadedCells,
    },
    streaming: {
      eastFocus: cpEast.focus,
      returnFocus: cpEnd.focus,
      innerLoaded: cpEnd.innerLoaded,
      innerRetired: cpEnd.innerRetired,
      outerLoaded: cpEnd.outerLoaded,
      outerRetired: cpEnd.outerRetired,
    },
    cpuMs: {
      p50: pct(steadyCpu, 0.5),
      p95: pct(steadyCpu, 0.95),
      max: Number(Math.max(...steadyCpu).toFixed(3)),
    },
    queueMs: {
      p50: pct(steadyQueue, 0.5),
      p95: pct(steadyQueue, 0.95),
      max: Number(Math.max(...steadyQueue).toFixed(3)),
    },
  };
}

assert.equal(report.hosts.macos.sourceTriangles, report.hosts.web.sourceTriangles, 'sourceTriangles parity');
assert.equal(report.hosts.macos.residentTriangles, report.hosts.web.residentTriangles, 'residentTriangles parity');
assert.equal(report.hosts.macos.drawnCalls, report.hosts.web.drawnCalls, 'drawnCalls parity');
assert.equal(report.hosts.macos.drawnTriangles, report.hosts.web.drawnTriangles, 'drawnTriangles parity');

await writeFile(join(out, 'report.json'), JSON.stringify(report, null, 2));
console.log('Alpha-3 Megacity 100M-Source-Triangle Stress Tier PASSED:');
console.log(JSON.stringify(report.hosts, null, 2));
