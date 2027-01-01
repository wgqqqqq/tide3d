// P5 Offline Build-Time Bake Archives (`TFORGE1` RGBA8 + `TFORGE2` BC7 4:1 compressed)
// and Khronos KTX2 v2.0 BC7 container encoder/decoder.
// Binary layouts match Rust `tide3d::forge::BakedArchive` and `tide3d::forge_ktx2` byte-for-byte.
import { MATERIAL_PRESET_IDS, Materials, packMaterialPresetParams } from './materials.js';

const MAGIC_V1 = new Uint8Array([0x54, 0x46, 0x4f, 0x52, 0x47, 0x45, 0x31, 0x00]); // "TFORGE1\0"
const MAGIC_V2 = new Uint8Array([0x54, 0x46, 0x4f, 0x52, 0x47, 0x45, 0x32, 0x00]); // "TFORGE2\0"
const CODEC_RGBA8 = 0;
const CODEC_BC7 = 1;
const encoder =
  typeof TextEncoder === 'function'
    ? new TextEncoder()
    : {
        encode(str) {
          const out = [];
          for (let i = 0; i < str.length; i++) {
            let c = str.charCodeAt(i);
            if (c < 0x80) out.push(c);
            else if (c < 0x800) out.push(0xc0 | (c >> 6), 0x80 | (c & 0x3f));
            else if (c >= 0xd800 && c <= 0xdbff && i + 1 < str.length) {
              const lo = str.charCodeAt(++i);
              c = 0x10000 + (((c - 0xd800) << 10) | (lo - 0xdc00));
              out.push(
                0xf0 | (c >> 18),
                0x80 | ((c >> 12) & 0x3f),
                0x80 | ((c >> 6) & 0x3f),
                0x80 | (c & 0x3f),
              );
            } else {
              out.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 0x3f), 0x80 | (c & 0x3f));
            }
          }
          return new Uint8Array(out);
        },
      };
const decoder = new TextDecoder();

function withHost(fn) {
  const host = globalThis.__tideHost?.createSimulation?.();
  if (!host) throw Error('TIDE_MISSING_FORGE_HOST: rebuild Tide3D Wasm/native host');
  try {
    return fn(host);
  } finally {
    host.free?.();
  }
}

export function compressMaterialPacketBc7(rgbaPacket, resolution) {
  return withHost((host) => {
    if (typeof host.forgeCompressBc7 !== 'function')
      throw Error('TIDE_MISSING_FORGE_BC7: rebuild host with forgeCompressBc7');
    return host.forgeCompressBc7(rgbaPacket, resolution);
  });
}

export function decompressMaterialPacketBc7(bc7Packet, resolution) {
  return withHost((host) => {
    if (typeof host.forgeDecompressBc7 !== 'function')
      throw Error('TIDE_MISSING_FORGE_BC7: rebuild host with forgeDecompressBc7');
    return host.forgeDecompressBc7(bc7Packet, resolution);
  });
}

export function encodeKtx2Bc7(rgba, width, height, { srgb = false } = {}) {
  return withHost((host) => {
    if (typeof host.forgeEncodeKtx2Bc7 !== 'function')
      throw Error('TIDE_MISSING_FORGE_KTX2: rebuild host with forgeEncodeKtx2Bc7');
    return host.forgeEncodeKtx2Bc7(rgba, width, height, Boolean(srgb));
  });
}

export function decodeKtx2Bc7(ktx2Bytes) {
  const buf = ktx2Bytes instanceof Uint8Array ? ktx2Bytes : new Uint8Array(ktx2Bytes);
  return withHost((host) => {
    if (typeof host.forgeDecodeKtx2Bc7 !== 'function')
      throw Error('TIDE_MISSING_FORGE_KTX2: rebuild host with forgeDecodeKtx2Bc7');
    return host.forgeDecodeKtx2Bc7(buf);
  });
}

export function encodeBakedArchive(entries, { codec = 'rgba8' } = {}) {
  const useBc7 = codec === 'bc7';
  const useV2 = useBc7;
  const headerSize = useV2 ? 20 : 16;
  let totalBytes = headerSize;
  const prepared = entries.map((e) => {
    const keyBytes = encoder.encode(e.key);
    const payload = useBc7 ? compressMaterialPacketBc7(e.packet, e.resolution) : e.packet;
    totalBytes += 20 + keyBytes.length + payload.byteLength;
    return { ...e, keyBytes, payload };
  });

  const out = new Uint8Array(totalBytes);
  const view = new DataView(out.buffer);
  out.set(useV2 ? MAGIC_V2 : MAGIC_V1, 0);
  view.setUint32(8, useV2 ? 2 : 1, true);
  view.setUint32(12, prepared.length, true);
  if (useV2) view.setUint32(16, useBc7 ? CODEC_BC7 : CODEC_RGBA8, true);

  let cursor = headerSize;
  for (const e of prepared) {
    view.setUint32(cursor, e.keyBytes.length, true);
    view.setUint32(cursor + 4, e.preset, true);
    view.setUint32(cursor + 8, e.resolution, true);
    view.setUint32(cursor + 12, e.seed >>> 0, true);
    view.setUint32(cursor + 16, e.payload.byteLength, true);
    cursor += 20;
    out.set(e.keyBytes, cursor);
    cursor += e.keyBytes.length;
    out.set(e.payload, cursor);
    cursor += e.payload.byteLength;
  }
  return out;
}

function magicEquals(buf, magic) {
  for (let i = 0; i < 8; i++) if (buf[i] !== magic[i]) return false;
  return true;
}

export function decodeBakedArchive(bytes) {
  const buf = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  if (buf.byteLength < 16) throw RangeError('Truncated TFORGE archive');
  const isV1 = magicEquals(buf, MAGIC_V1);
  const isV2 = magicEquals(buf, MAGIC_V2);
  if (!isV1 && !isV2) throw Error('Invalid TFORGE1/TFORGE2 archive magic');

  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  const version = view.getUint32(8, true);
  if ((isV1 && version !== 1) || (isV2 && version !== 2))
    throw Error('Unsupported TFORGE archive version: ' + version);
  const count = view.getUint32(12, true);
  let codec = CODEC_RGBA8;
  let cursor = 16;
  if (isV2) {
    if (buf.byteLength < 20) throw RangeError('Truncated TFORGE2 header');
    codec = view.getUint32(16, true);
    cursor = 20;
  }
  if (codec !== CODEC_RGBA8 && codec !== CODEC_BC7)
    throw Error('Unsupported TFORGE2 codec: ' + codec);

  const entries = [];
  for (let i = 0; i < count; i++) {
    if (cursor + 20 > buf.byteLength) throw RangeError('Truncated TFORGE entry header');
    const keyLen = view.getUint32(cursor, true);
    const preset = view.getUint32(cursor + 4, true);
    const resolution = view.getUint32(cursor + 8, true);
    const seed = view.getUint32(cursor + 12, true);
    const pktLen = view.getUint32(cursor + 16, true);
    cursor += 20;
    const expectedPkt = codec === CODEC_BC7 ? resolution * resolution * 4 : resolution * resolution * 16;
    if (resolution < 32 || resolution > 1024 || pktLen !== expectedPkt)
      throw RangeError('Invalid TFORGE entry dimensions');
    if (cursor + keyLen + pktLen > buf.byteLength) throw RangeError('Truncated TFORGE payload');
    const key = decoder.decode(buf.subarray(cursor, cursor + keyLen));
    cursor += keyLen;
    const rawPayload = buf.subarray(cursor, cursor + pktLen);
    cursor += pktLen;
    let bc7Planes = null;
    if (codec === CODEC_BC7) {
      const planeLen = resolution * resolution;
      bc7Planes = [
        rawPayload.slice(0, planeLen),
        rawPayload.slice(planeLen, planeLen * 2),
        rawPayload.slice(planeLen * 2, planeLen * 3),
        rawPayload.slice(planeLen * 3, planeLen * 4),
      ];
    }
    const packet =
      codec === CODEC_BC7
        ? decompressMaterialPacketBc7(rawPayload, resolution)
        : rawPayload.slice();
    entries.push({ key, preset, resolution, seed, packet, ...(bc7Planes ? { bc7Planes } : {}) });
  }
  return {
    format: isV2 ? 'TFORGE2' : 'TFORGE1',
    version,
    codec: codec === CODEC_BC7 ? 'bc7' : 'rgba8',
    entries,
  };
}

/**
 * Bake every material entry from a `ForgeCache.exportBakeManifest()` into a deterministic
 * `TFORGE1` (rgba8) or `TFORGE2` (bc7, 4:1 compressed) binary archive.
 */
export function bakeManifestToArchive(manifest, { backend = 'auto', codec = 'rgba8' } = {}) {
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
  return encodeBakedArchive(bakedEntries, { codec });
}

/**
 * Hydrate a `ForgeCache` with pre-baked `TFORGE1`/`TFORGE2` material packets so subsequent
 * `Materials.*` and `Assets.*` calls instantiate textures immediately with zero synthesis.
 */
export function loadBakedArchive(cache, bytes) {
  const archive = decodeBakedArchive(bytes);
  cache.registerBakedPackets(archive.entries);
  return {
    format: archive.format,
    version: archive.version,
    codec: archive.codec,
    count: archive.entries.length,
    bytes: bytes.byteLength,
  };
}
