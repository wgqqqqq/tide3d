// Stage an optional game-adjacent `asset-pack.json` into a versioned
// `asset-manifest.json` + standalone files alongside `game.js`.
// External assets are never inlined into the JS bundle.
import { createHash } from 'node:crypto';
import { copyFile, mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import { dirname, join, posix, resolve } from 'node:path';

function validateId(id) {
  if (
    typeof id !== 'string' ||
    !id.length ||
    id.length > 128 ||
    !/^[A-Za-z0-9._/-]+$/.test(id) ||
    id.startsWith('/') ||
    id.endsWith('/') ||
    id.includes('..')
  ) {
    throw TypeError('Invalid asset pack id: ' + id);
  }
}

function validateRelPath(rel) {
  if (
    typeof rel !== 'string' ||
    !rel.length ||
    rel.includes('\0') ||
    rel.includes('\\') ||
    rel.startsWith('/')
  ) {
    throw TypeError('Unsafe asset pack path: ' + rel);
  }
  const norm = posix.normalize(rel);
  if (norm === '.' || norm === '..' || norm.startsWith('../') || norm.startsWith('/')) {
    throw TypeError('Unsafe asset pack path: ' + rel);
  }
  return norm;
}

export async function stageAssetPack(entryFile, outDir) {
  const sourceDir = dirname(resolve(entryFile));
  const specPath = join(sourceDir, 'asset-pack.json');
  let raw;
  try {
    raw = await readFile(specPath, 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
  const spec = JSON.parse(raw);
  if (spec?.version !== 1 || !Array.isArray(spec.entries)) {
    throw TypeError('Expected asset-pack.json v1 with entries array');
  }
  const seen = new Set();
  const entries = [];
  for (const row of spec.entries) {
    validateId(row?.id);
    if (seen.has(row.id)) throw TypeError('Duplicate asset id: ' + row.id);
    seen.add(row.id);
    const rel = validateRelPath(row?.path);
    const src = join(sourceDir, rel);
    const bytes = await readFile(src);
    const version = createHash('sha256').update(bytes).digest('hex');
    const deps = Array.isArray(row.deps) ? [...row.deps] : [];
    for (const dep of deps) validateId(dep);
    const dst = join(outDir, rel);
    await mkdir(dirname(dst), { recursive: true });
    await copyFile(src, dst);
    entries.push({
      id: row.id,
      path: rel,
      version,
      bytes: bytes.byteLength,
      kind: typeof row.kind === 'string' && row.kind ? row.kind : 'binary',
      deps,
    });
  }
  for (const entry of entries) {
    for (const dep of entry.deps) {
      if (!seen.has(dep)) {
        throw TypeError(`Asset '${entry.id}' depends on unknown id '${dep}'`);
      }
    }
  }
  const manifest = { version: 1, entries };
  const manifestPath = join(outDir, 'asset-manifest.json');
  await writeFile(manifestPath, JSON.stringify(manifest, null, 2) + '\n');
  return { manifest, manifestPath, outDir };
}

export async function copyStagedAssetPack(fromDir, toDir) {
  const manifestPath = join(fromDir, 'asset-manifest.json');
  try {
    await stat(manifestPath);
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
  const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
  await mkdir(toDir, { recursive: true });
  await writeFile(join(toDir, 'asset-manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
  for (const entry of manifest.entries ?? []) {
    const rel = validateRelPath(entry.path);
    const src = join(fromDir, rel);
    const dst = join(toDir, rel);
    await mkdir(dirname(dst), { recursive: true });
    try {
      await copyFile(src, dst);
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
  }
  return manifest;
}
