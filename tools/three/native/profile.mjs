// Summarize a replay without mixing timing intervals or counting an unsupported
// phase as instant. All passes of a given tick contribute to that tick.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';

function stats(samples) {
  if (samples.some((v) => !Number.isFinite(v))) return null;
  const a = [...samples].sort((a, b) => a - b);
  const n = a.length;
  return {
    p50: (a[Math.floor((n - 1) / 2)] + a[Math.floor(n / 2)]) / 2,
    p95: a[Math.ceil(0.95 * n) - 1],
  };
}
export function profile(r) {
  assert(r.debug === false && r.frames > r.warmup && r.warmup >= 0);
  assert.equal(r.trace.length, r.frames);
  const samples = r.trace.slice(r.warmup);
  assert.equal(samples.length, r.cpu.length);
  assert.equal(samples.length, r.completion.length);
  samples.forEach(({ tick, cpuMs, stepMs, passes }, i) => {
    assert.equal(tick, r.warmup + i);
    assert(Array.isArray(passes) && Number.isFinite(stepMs) && stepMs >= 0);
    assert(
      cpuMs === r.cpu[i] &&
        stepMs <= cpuMs &&
        cpuMs <= r.completion[i] &&
        Number.isFinite(r.completion[i]),
    );
  });
  const phase = (name) =>
    stats(
      samples.map(({ passes }) => {
        if (!passes.length || !passes.every((p) => Number.isFinite(p[name]))) return null;
        return passes.reduce((sum, p) => sum + p[name], 0);
      }),
    );
  const total = (name) =>
    r.trace.flatMap((t) => t.passes).reduce((sum, p) => sum + (p[name] ?? 0), 0);
  const fields = [
    'nodesVisited',
    'extractionPasses',
    'extractionReuses',
    'extractionCandidates',
    'extractionEdits',
    'extractionBytes',
    'materialVariants',
    'materialReused',
    'materialEdits',
    'materialBytes',
    'matrixMs',
    'batchMs',
    'syncMs',
    'matrixSkins',
    'matrixEdits',
    'matrixChecks',
    'matrixVisited',
    'worldBatches',
    'worldInstances',
    'worldSkipped',
    'worldBytes',
    'nativePoints',
    'nativePointBytes',
    'nativeQuadBytes',
    'passDraws',
    'passEdits',
    'passBytes',
    'passExpandedBytes',
    'matrixScanned',
    'matrixRetained',
    'matrixIdlePasses',
    'matrixSparsePasses',
    'matrixBitsetPasses',
    'matrixFullPasses',
    'renderWorldTests',
    'renderWorldEdits',
    'renderWorldTransforms',
    'renderWorldFallbacks',
    'imageUploadBytes',
    'submitMs',
    'matrixWrites',
    'nativeCullTests',
    'nativeCulled',
    'nativeCullBytes',
    'canvasUploadBytes',
    'matrixNodes',
    'matrixUpdates',
    'matrixFallbacks',
    'matrixBytes',
    'matrixCalls',
    'gpuShaderBatches',
    'gpuShaderUpdates',
    'bakedShaders',
    'nativeBones',
    'nativePoseBytes',
    'poseUpdates',
    'poseBytes',
    'gpuSkins',
    'transferBytes',
    'transferCalls',
  ];
  return {
    name: r.name,
    sha256: r.bundleSHA256 ?? r.sha256,
    backend: r.backend,
    adapter: r.adapter,
    width: r.width,
    height: r.height,
    warmup: r.warmup,
    samples: samples.length,
    setupMs: r.setupMs,
    startup: r.startup,
    quickJsEnd: r.quickJsEnd,
    nativeImages: r.nativeImages,
    cpuMs: stats(r.cpu),
    completionMs: stats(r.completion),
    stepMs: stats(samples.map((t) => t.stepMs)),
    passes: stats(samples.map((t) => t.passes.length)),
    perTick: Object.fromEntries(fields.map((k) => [k, phase(k)])),
    includingWarmup: {
      imageUploadBytes: total('imageUploadBytes'),
      canvasUploadBytes: total('canvasUploadBytes'),
      packedBatches: total('packedBatches'),
      packedVertices: total('packedVertices'),
      geometry: r.geometry,
    },
    quickJsEndBytes: r.quickJsEndBytes,
  };
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  assert(process.argv.length > 2, 'Pass one or more replay JSON files');
  const results = [];
  for (const path of process.argv.slice(2))
    results.push(profile(JSON.parse(await readFile(path, 'utf8'))));
  console.log(JSON.stringify(results, null, 2));
}
