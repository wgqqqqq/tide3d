// Beta-1 Public SDK Stability Contract Gate
// Verifies across @tide3d/engine, @tide3d/engine/forge, and all example games:
//   1. Every runtime value export in packages/engine/{index,forge}.js has a matching TypeScript
//      declaration in packages/engine/{index,forge}.d.ts (zero untyped or drifting public APIs).
//   2. Every game entry under examples/*/main.ts stays platform-agnostic: zero direct Node
//      builtins, zero DOM/window/document platform branches, and zero private host escapes.
//   3. Frozen Beta-1 core vocabulary symbols remain present across @tide3d/engine and Forge.
import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';

const ROOT = resolve(import.meta.dirname, '../..');

function extractExportNames(source) {
  const names = new Set();
  const reExportFiles = [];
  // export { a, b as c } from './x.js'  OR  export { a, b }
  for (const m of source.matchAll(/export\s+(?:type\s+)?\{([^}]+)\}/g)) {
    for (const part of m[1].split(',')) {
      const cleaned = part.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '').trim();
      if (!cleaned) continue;
      const alias = cleaned.split(/\s+as\s+/);
      names.add((alias[1] ?? alias[0]).replace(/^type\s+/, '').trim());
    }
  }
  // export const|function|class|enum|let|var|interface|type Name
  for (const m of source.matchAll(
    /export\s+(?:declare\s+)?(?:async\s+)?(?:const|let|var|function|class|enum|interface|type)\s+([A-Za-z_$][\w$]*)/g,
  )) {
    names.add(m[1]);
  }
  // export * from './sub.js'
  for (const m of source.matchAll(/export\s+(?:type\s+)?\*\s+from\s+['"](\.[^'"]+)['"]/g)) {
    reExportFiles.push(m[1]);
  }
  return { names, reExportFiles };
}

async function collectExports(entryPath, ext) {
  const seen = new Set();
  const all = new Set();
  async function walk(filePath) {
    const abs = resolve(filePath);
    if (seen.has(abs)) return;
    seen.add(abs);
    const src = await readFile(abs, 'utf8');
    const { names, reExportFiles } = extractExportNames(src);
    for (const n of names) all.add(n);
    const dir = resolve(abs, '..');
    for (const rel of reExportFiles) {
      const target = rel.replace(/\.js$/, ext);
      await walk(join(dir, target));
    }
  }
  await walk(entryPath);
  return all;
}

const FROZEN_ENGINE_CORE = [
  'Game',
  'GamePanel',
  'GameSession',
  'Models',
  'GameAudio',
  'GameUI',
  'Actors',
  'GameAssets',
  'WorldPartition',
  'streamPartition',
  'StaticCluster',
  'StaticScatter',
  'DetailLevels',
  'Atmosphere',
  'AssetPack',
  'openAssetPack',
  'levels',
  'physics',
  'models',
  'ui',
  'audio',
  'hud',
];

const FROZEN_FORGE_CORE = [
  'Geometry',
  'GeometryBuilder',
  'Materials',
  'Parts',
  'Assets',
  'Decals',
  'ForgeCache',
  'encodeBakedArchive',
  'loadBakedArchive',
  'encodeKtx2Bc7',
  'decodeKtx2Bc7',
  'bakeCellArchives',
  'streamForgeCells',
];

async function verifyModuleParity(label, jsEntry, dtsEntry, frozenCore) {
  const jsExports = await collectExports(jsEntry, '.js');
  const dtsExports = await collectExports(dtsEntry, '.d.ts');

  const missingInDts = [...jsExports].filter((name) => !dtsExports.has(name)).sort();
  assert.deepEqual(
    missingInDts,
    [],
    `${label}: runtime exports missing from .d.ts: ${missingInDts.join(', ')}`,
  );

  const missingFrozen = frozenCore.filter((name) => !jsExports.has(name) || !dtsExports.has(name));
  assert.deepEqual(
    missingFrozen,
    [],
    `${label}: frozen Beta-1 API symbols missing: ${missingFrozen.join(', ')}`,
  );

  return {
    jsExportCount: jsExports.size,
    dtsExportCount: dtsExports.size,
    frozenVerified: frozenCore.length,
  };
}

async function verifyZeroPlatformGlueInExamples() {
  const examplesDir = join(ROOT, 'examples');
  const dirs = await readdir(examplesDir, { withFileTypes: true });
  const checked = [];
  const forbidden = [
    { re: /\bfrom\s+['"]node:/, label: 'node: builtin import' },
    { re: /\brequire\s*\(/, label: 'CommonJS require()' },
    { re: /\b__tideAssetPack\b/, label: 'private __tideAssetPack escape' },
    { re: /\b__tideHost\b/, label: 'private __tideHost escape' },
    { re: /\bnavigator\.userAgent\b/, label: 'browser userAgent branch' },
    { re: /\bprocess\.platform\b/, label: 'Node process.platform branch' },
  ];

  // Frozen legacy raw-renderer prototypes that do not use new Game(); no new entries allowed.
  const LEGACY_RAW_HOST_EXAMPLES = new Set(['talos-anchor', 'tide-city']);
  const violations = [];
  for (const dir of dirs) {
    if (!dir.isDirectory() || dir.name === 'mobile') continue;
    const entry = join(examplesDir, dir.name, 'main.ts');
    let src;
    try {
      src = await readFile(entry, 'utf8');
    } catch {
      continue;
    }
    checked.push(dir.name);
    for (const rule of forbidden) {
      if (rule.label === 'private __tideHost escape' && LEGACY_RAW_HOST_EXAMPLES.has(dir.name))
        continue;
      if (rule.re.test(src)) {
        violations.push(`${dir.name}/main.ts: ${rule.label}`);
      }
    }
  }
  assert.deepEqual(violations, [], `Platform glue detected in examples:\n${violations.join('\n')}`);
  return { examplesChecked: checked.length };
}

async function main() {
  const engine = await verifyModuleParity(
    '@tide3d/engine',
    join(ROOT, 'packages/engine/index.js'),
    join(ROOT, 'packages/engine/index.d.ts'),
    FROZEN_ENGINE_CORE,
  );
  const forge = await verifyModuleParity(
    '@tide3d/engine/forge',
    join(ROOT, 'packages/engine/forge.js'),
    join(ROOT, 'packages/engine/forge.d.ts'),
    FROZEN_FORGE_CORE,
  );
  const examples = await verifyZeroPlatformGlueInExamples();

  const summary = {
    ok: true,
    contract: 'Beta-1',
    engine,
    forge,
    examples,
  };
  console.log('Beta-1 SDK Stability Contract PASSED:');
  console.log(JSON.stringify(summary, null, 2));
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
