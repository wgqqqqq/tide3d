// P5 Offline Build-Time Bake Archive (`TFORGE1`) encoder & zero-synthesis runtime loader.
// Binary layout matches Rust `tide3d::forge::BakedArchive` byte-for-byte.
import { MATERIAL_PRESET_IDS, Materials, packMaterialPresetParams } from './materials.js';

const MAGIC = new Uint8Array([0x54, 0x46, 0x4f, 0x52, 0x47, 0x45, 0x31, 0x00]); // "TFORGE1\0"
const VERSION = 1;
const encoder = new TextEncoder();
const decoder = new TextDecoder();

export function encodeBakedArchive(entries) {
  let totalBytes = 16;
  const prepared = entries.map((e) => {
    const keyBytes = encoder.encode(e.key);
    totalBytes += 20 + keyBytes.length + e.packet.byteLength;
    return { ...e, keyBytes };
  });

  const out = new Uint8Array(totalBytes);
  const view = new DataView(out.buffer);
  out.set(MAGIC, 0);
  view.setUint32(8, VERSION, true);
  view.setUint32(12, prepared.length, true);
  let cursor = 16;
  for (const e of prepared) {
    view.setUint32(cursor, e.keyBytes.length, true);
    view.setUint32(cursor + 4, e.preset, true);
    view.setUint32(cursor + 8, e.resolution, true);
    view.setUint32(cursor + 12, e.seed >>> 0, true);
    view.setUint32(cursor + 16, e.packet.byteLength, true);
    cursor += 20;
    out.set(e.keyBytes, cursor);
    cursor += e.keyBytes.length;
    out.set(e.packet, cursor);
    cursor += e.packet.byteLength;
  }
  return out;
}

export function decodeBakedArchive(bytes) {
  const buf = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  if (buf.byteLength < 16) throw RangeError('Truncated TFORGE1 archive');
  for (let i = 0; i < 8; i++) {
    if (buf[i] !== MAGIC[i]) throw Error('Invalid TFORGE1 archive magic');
  }
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  const version = view.getUint32(8, true);
  if (version !== VERSION) throw Error('Unsupported TFORGE1 archive version: ' + version);
  const count = view.getUint32(12, true);
  let cursor = 16;
  const entries = [];
  for (let i = 0; i < count; i++) {
    if (cursor + 20 > buf.byteLength) throw RangeError('Truncated TFORGE1 entry header');
    const keyLen = view.getUint32(cursor, true);
    const preset = view.getUint32(cursor + 4, true);
    const resolution = view.getUint32(cursor + 8, true);
    const seed = view.getUint32(cursor + 12, true);
    const pktLen = view.getUint32(cursor + 16, true);
    cursor += 20;
    if (resolution < 32 || resolution > 1024 || pktLen !== resolution * resolution * 16)
      throw RangeError('Invalid TFORGE1 entry dimensions');
    if (cursor + keyLen + pktLen > buf.byteLength) throw RangeError('Truncated TFORGE1 payload');
    const key = decoder.decode(buf.subarray(cursor, cursor + keyLen));
    cursor += keyLen;
    const packet = buf.slice(cursor, cursor + pktLen);
    cursor += pktLen;
    entries.push({ key, preset, resolution, seed, packet });
  }
  return { format: 'TFORGE1', version, entries };
}

/**
 * Bake every material entry from a `ForgeCache.exportBakeManifest()` into a compact
 * deterministic `TFORGE1` binary archive (`Uint8Array`).
 */
export function bakeManifestToArchive(manifest, { backend = 'auto' } = {}) {
  if (manifest?.format !== 'tide3d-forge-bake-manifest' || manifest.version !== 1)
    throw TypeError('Expected a version 1 tide3d-forge-bake-manifest');
  const bakedEntries = [];
  for (const entry of manifest.entries) {
    if (entry.kind !== 'material') continue;
    const recipe = entry.recipe;
    const preset = recipe?.preset;
    const presetId = MATERIAL_PRESET_IDS[preset];
    if (presetId === undefined) continue;
    const { resolution, seed } = packMaterialPresetParams(preset, recipe);
    const maps = Materials.bakeMaps(preset, { ...recipe, backend });
    const plane = resolution * resolution * 4;
    const packet = new Uint8Array(plane * 4);
    packet.set(maps.baseColor, 0);
    packet.set(maps.normal, plane);
    packet.set(maps.orm, plane * 2);
    packet.set(maps.coat, plane * 3);
    bakedEntries.push({ key: entry.id, preset: presetId, resolution, seed, packet });
  }
  return encodeBakedArchive(bakedEntries);
}

/**
 * Hydrate a `ForgeCache` with pre-baked `TFORGE1` material packets so subsequent
 * `Materials.*` and `Assets.*` calls instantiate textures immediately with zero synthesis.
 */
export function loadBakedArchive(cache, bytes) {
  const archive = decodeBakedArchive(bytes);
  cache.registerBakedPackets(archive.entries);
  return {
    format: archive.format,
    version: archive.version,
    count: archive.entries.length,
    bytes: bytes.byteLength,
  };
}
