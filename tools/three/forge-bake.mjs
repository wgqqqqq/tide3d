#!/usr/bin/env node
// Offline build-time baker CLI: converts a `tide3d-forge-bake-manifest` JSON into a
// deterministic `TFORGE2` (BC7 4:1 compressed, default) or `TFORGE1` (RGBA8) `.tfb` binary archive,
// and optionally writes standalone Khronos KTX2 v2.0 BC7 files via `--ktx2-dir <dir>`.
// Usage: node tools/three/forge-bake.mjs <manifest.json> <output.tfb> [--codec bc7|rgba8] [--ktx2-dir <dir>]
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { join, resolve } from 'node:path';
import { initSync, Simulation } from '../../target/tide3d-three/backend.js';

const args = process.argv.slice(2);
const positionals = [];
let codec = 'bc7';
let ktx2Dir = null;
for (let i = 0; i < args.length; i++) {
  if (args[i] === '--codec' && args[i + 1]) codec = args[++i];
  else if (args[i] === '--ktx2-dir' && args[i + 1]) ktx2Dir = args[++i];
  else positionals.push(args[i]);
}
const [inputPath, outputPath] = positionals;
if (!inputPath || !outputPath) {
  console.error('Usage: node tools/three/forge-bake.mjs <manifest.json> <output.tfb> [--codec bc7|rgba8] [--ktx2-dir <dir>]');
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
const { bakeManifestToArchive, decodeBakedArchive, encodeKtx2Bc7 } = await import(
  '../../packages/engine/forge.js'
);
hook.deregister();

const started = performance.now();
const manifest = JSON.parse(readFileSync(resolve(inputPath), 'utf8'));
const archiveBytes = bakeManifestToArchive(manifest, { backend: 'rust', codec });
writeFileSync(resolve(outputPath), archiveBytes);
const summary = decodeBakedArchive(archiveBytes);

let ktx2Files = 0;
if (ktx2Dir) {
  const dir = resolve(ktx2Dir);
  mkdirSync(dir, { recursive: true });
  for (const entry of summary.entries) {
    const safe = entry.key.replace(/[^a-z0-9_-]/gi, '_');
    const plane = entry.resolution * entry.resolution * 4;
    const baseKtx2 = encodeKtx2Bc7(entry.packet.subarray(0, plane), entry.resolution, entry.resolution, { srgb: true });
    const ormKtx2 = encodeKtx2Bc7(entry.packet.subarray(plane * 2, plane * 3), entry.resolution, entry.resolution, { srgb: false });
    writeFileSync(join(dir, `${safe}_baseColor.ktx2`), baseKtx2);
    writeFileSync(join(dir, `${safe}_orm.ktx2`), ormKtx2);
    ktx2Files += 2;
  }
}

console.log(
  JSON.stringify(
    {
      format: summary.format,
      version: summary.version,
      codec: summary.codec,
      bakedMaterials: summary.entries.length,
      outputBytes: archiveBytes.byteLength,
      ktx2Files,
      elapsedMs: +(performance.now() - started).toFixed(2),
      output: resolve(outputPath),
    },
    null,
    2,
  ),
);
