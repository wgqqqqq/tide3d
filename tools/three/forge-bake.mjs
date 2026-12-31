#!/usr/bin/env node
// Offline build-time baker CLI: converts a `tide3d-forge-bake-manifest` JSON into a
// deterministic `TFORGE1` (.tfb) binary archive using the compiled Rust/Wasm PBR synthesizer.
// Usage: node tools/three/forge-bake.mjs <manifest.json> <output.tfb>
import { readFileSync, writeFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { resolve } from 'node:path';
import { initSync, Simulation } from '../../target/tide3d-three/backend.js';

const [inputPath, outputPath] = process.argv.slice(2);
if (!inputPath || !outputPath) {
  console.error('Usage: node tools/three/forge-bake.mjs <manifest.json> <output.tfb>');
  process.exit(1);
}

initSync({
  module: readFileSync(new URL('../../target/tide3d-three/backend_bg.wasm', import.meta.url)),
});
globalThis.__tideHost = { createSimulation: () => new Simulation() };

const hook = registerHooks({
  resolve(name, context, next) {
    if (name !== '@tide3d/three') return next(name, context);
    return {
      url: new URL('../../target/tide3d-three/index.js', import.meta.url).href,
      shortCircuit: true,
    };
  },
});
const { bakeManifestToArchive, decodeBakedArchive } = await import('../../packages/engine/forge.js');
hook.deregister();

const started = performance.now();
const manifest = JSON.parse(readFileSync(resolve(inputPath), 'utf8'));
const archiveBytes = bakeManifestToArchive(manifest, { backend: 'rust' });
writeFileSync(resolve(outputPath), archiveBytes);
const summary = decodeBakedArchive(archiveBytes);
console.log(
  JSON.stringify(
    {
      format: summary.format,
      version: summary.version,
      bakedMaterials: summary.entries.length,
      outputBytes: archiveBytes.byteLength,
      elapsedMs: +(performance.now() - started).toFixed(2),
      output: resolve(outputPath),
    },
    null,
    2,
  ),
);
