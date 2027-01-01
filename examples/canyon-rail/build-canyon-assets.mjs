// Deterministic CC0 asset generator for `examples/canyon-rail/` (Alpha-3 2nd Map / Non-Harbor Theme).
// Emits standalone external GLB & PNG files under `examples/canyon-rail/assets/`.
import { deflateSync } from 'node:zlib';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), 'assets');
mkdirSync(root, { recursive: true });

const crcTable = new Uint32Array(256);
for (let n = 0; n < 256; n++) {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  crcTable[n] = c >>> 0;
}
function crc32(bytes) {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) c = crcTable[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function pngChunk(type, data) {
  const buf = Buffer.alloc(12 + data.length);
  buf.writeUInt32BE(data.length, 0);
  buf.write(type, 4, 4, 'ascii');
  data.copy(buf, 8);
  buf.writeUInt32BE(crc32(buf.subarray(4, 8 + data.length)), 8 + data.length);
  return buf;
}
function encodePng(width, height, rgba) {
  const raw = Buffer.alloc((width * 4 + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (width * 4 + 1)] = 0;
    Buffer.from(rgba.buffer, rgba.byteOffset + y * width * 4, width * 4).copy(
      raw,
      y * (width * 4 + 1) + 1,
    );
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', deflateSync(raw, { level: 9 })),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}
function hash2(x, y) {
  let n = Math.imul(x, 374761393) + Math.imul(y, 668265263);
  n = (n ^ (n >>> 13)) >>> 0;
  return (Math.imul(n, 1274126177) >>> 0) / 4294967295;
}

// Shared canyon basalt stone foundation texture (shared by West Tipple & East Smelter)
function makeBasaltPng(size = 128) {
  const rgba = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y++) {
    const strata = Math.sin((y / size) * Math.PI * 10) * 14;
    for (let x = 0; x < size; x++) {
      const grain = (hash2(x, y) - 0.5) * 20;
      const crack = x % 24 < 2 || y % 16 < 2;
      const r = crack ? 68 : 138 + strata + grain;
      const g = crack ? 48 : 88 + strata * 0.6 + grain * 0.8;
      const b = crack ? 38 : 64 + strata * 0.4 + grain * 0.6;
      const o = (y * size + x) * 4;
      rgba[o] = Math.max(0, Math.min(255, Math.round(r)));
      rgba[o + 1] = Math.max(0, Math.min(255, Math.round(g)));
      rgba[o + 2] = Math.max(0, Math.min(255, Math.round(b)));
      rgba[o + 3] = 255;
    }
  }
  return encodePng(size, size, rgba);
}

// Private west ore tipple corrugated ochre steel facade
function makeTipplePng(size = 128) {
  const rgba = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const rib = Math.sin((x / size) * Math.PI * 24) * 18;
      const grain = (hash2(x, y) - 0.5) * 12;
      const stripe = y >= 92 && y < 108;
      const r = stripe ? 236 : 196 + rib + grain;
      const g = stripe ? 182 : 122 + rib * 0.6 + grain;
      const b = stripe ? 44 : 52 + rib * 0.3 + grain;
      const o = (y * size + x) * 4;
      rgba[o] = Math.max(0, Math.min(255, Math.round(r)));
      rgba[o + 1] = Math.max(0, Math.min(255, Math.round(g)));
      rgba[o + 2] = Math.max(0, Math.min(255, Math.round(b)));
      rgba[o + 3] = 255;
    }
  }
  return encodePng(size, size, rgba);
}

// Private east smelter furnace brick + glowing vents facade
function makeSmelterPng(size = 128) {
  const rgba = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const glow = y >= 48 && y < 74 && ((x >= 20 && x < 48) || (x >= 80 && x < 108));
      const grain = (hash2(x, y) - 0.5) * 14;
      const r = glow ? 255 : 92 + grain;
      const g = glow ? 148 : 82 + grain;
      const b = glow ? 48 : 88 + grain;
      const o = (y * size + x) * 4;
      rgba[o] = Math.max(0, Math.min(255, Math.round(r)));
      rgba[o + 1] = Math.max(0, Math.min(255, Math.round(g)));
      rgba[o + 2] = Math.max(0, Math.min(255, Math.round(b)));
      rgba[o + 3] = 255;
    }
  }
  return encodePng(size, size, rgba);
}

function createMesh() {
  const positions = [];
  const normals = [];
  const uvs = [];
  const indices = [];
  function addBox(cx, cy, cz, w, h, d) {
    const hw = w / 2, hh = h / 2, hd = d / 2;
    const faces = [
      { n: [0, 0, 1], v: [[-hw, -hh, hd], [hw, -hh, hd], [hw, hh, hd], [-hw, hh, hd]] },
      { n: [0, 0, -1], v: [[hw, -hh, -hd], [-hw, -hh, -hd], [-hw, hh, -hd], [hw, hh, -hd]] },
      { n: [1, 0, 0], v: [[hw, -hh, hd], [hw, -hh, -hd], [hw, hh, -hd], [hw, hh, hd]] },
      { n: [-1, 0, 0], v: [[-hw, -hh, -hd], [-hw, -hh, hd], [-hw, hh, hd], [-hw, hh, -hd]] },
      { n: [0, 1, 0], v: [[-hw, hh, hd], [hw, hh, hd], [hw, hh, -hd], [-hw, hh, -hd]] },
      { n: [0, -1, 0], v: [[-hw, -hh, -hd], [hw, -hh, -hd], [hw, -hh, hd], [-hw, -hh, hd]] },
    ];
    const fuv = [[0, 1], [1, 1], [1, 0], [0, 0]];
    for (const face of faces) {
      const base = positions.length / 3;
      for (let i = 0; i < 4; i++) {
        positions.push(cx + face.v[i][0], cy + face.v[i][1], cz + face.v[i][2]);
        normals.push(face.n[0], face.n[1], face.n[2]);
        uvs.push(fuv[i][0], fuv[i][1]);
      }
      indices.push(base, base + 1, base + 2, base, base + 2, base + 3);
    }
  }
  return { addBox, positions, normals, uvs, indices };
}

function buildGlb(parts) {
  const chunks = [];
  let byteOffset = 0;
  const bufferViews = [];
  const accessors = [];
  const materials = [];
  const primitives = [];
  function pushTyped(typed, target) {
    const pad = (4 - (byteOffset % 4)) % 4;
    if (pad) { chunks.push(Buffer.alloc(pad)); byteOffset += pad; }
    const buf = Buffer.from(typed.buffer, typed.byteOffset, typed.byteLength);
    const idx = bufferViews.length;
    bufferViews.push({ buffer: 0, byteOffset, byteLength: buf.byteLength, ...(target ? { target } : {}) });
    chunks.push(buf);
    byteOffset += buf.byteLength;
    return idx;
  }
  for (const part of parts) {
    const matIdx = materials.length;
    materials.push({
      name: part.materialName,
      pbrMetallicRoughness: {
        baseColorFactor: [1, 1, 1, 1],
        metallicFactor: part.metallic ?? 0.15,
        roughnessFactor: part.roughness ?? 0.72,
      },
    });
    const pos = new Float32Array(part.mesh.positions);
    const norm = new Float32Array(part.mesh.normals);
    const uv = new Float32Array(part.mesh.uvs);
    const idx = new Uint16Array(part.mesh.indices);
    const min = [Infinity, Infinity, Infinity];
    const max = [-Infinity, -Infinity, -Infinity];
    for (let i = 0; i < pos.length; i += 3) {
      for (let k = 0; k < 3; k++) {
        if (pos[i + k] < min[k]) min[k] = pos[i + k];
        if (pos[i + k] > max[k]) max[k] = pos[i + k];
      }
    }
    const pv = pushTyped(pos, 34962);
    const nv = pushTyped(norm, 34962);
    const uvV = pushTyped(uv, 34962);
    const iv = pushTyped(idx, 34963);
    const pa = accessors.length;
    accessors.push({ bufferView: pv, componentType: 5126, count: pos.length / 3, type: 'VEC3', min, max });
    const na = accessors.length;
    accessors.push({ bufferView: nv, componentType: 5126, count: norm.length / 3, type: 'VEC3' });
    const ua = accessors.length;
    accessors.push({ bufferView: uvV, componentType: 5126, count: uv.length / 2, type: 'VEC2' });
    const ia = accessors.length;
    accessors.push({ bufferView: iv, componentType: 5123, count: idx.length, type: 'SCALAR' });
    primitives.push({ attributes: { POSITION: pa, NORMAL: na, TEXCOORD_0: ua }, indices: ia, material: matIdx });
  }
  const binPad = (4 - (byteOffset % 4)) % 4;
  if (binPad) { chunks.push(Buffer.alloc(binPad)); byteOffset += binPad; }
  const bin = Buffer.concat(chunks);
  let json = Buffer.from(
    JSON.stringify({
      asset: { version: '2.0', generator: 'Tide3D Canyon Rail Assets (CC0)' },
      scene: 0,
      scenes: [{ nodes: [0] }],
      nodes: [{ mesh: 0, name: 'facility' }],
      meshes: [{ name: 'facility', primitives }],
      materials,
      buffers: [{ byteLength: bin.byteLength }],
      bufferViews,
      accessors,
    }),
    'utf8',
  );
  const jpad = (4 - (json.byteLength % 4)) % 4;
  if (jpad) json = Buffer.concat([json, Buffer.alloc(jpad, 0x20)]);
  const total = 12 + 8 + json.byteLength + 8 + bin.byteLength;
  const h = Buffer.alloc(12); h.writeUInt32LE(0x46546c67, 0); h.writeUInt32LE(2, 4); h.writeUInt32LE(total, 8);
  const jh = Buffer.alloc(8); jh.writeUInt32LE(json.byteLength, 0); jh.writeUInt32LE(0x4e4f534a, 4);
  const bh = Buffer.alloc(8); bh.writeUInt32LE(bin.byteLength, 0); bh.writeUInt32LE(0x004e4942, 4);
  return Buffer.concat([h, jh, json, bh, bin]);
}

function makeTippleGlb() {
  const base = createMesh();
  base.addBox(0, 0.7, 0, 8.5, 1.4, 5.2);
  const body = createMesh();
  body.addBox(0, 3.1, 0, 7.2, 3.4, 4.2);
  body.addBox(0, 5.6, -0.4, 4.6, 2.2, 3.0);
  body.addBox(3.8, 2.4, 0, 3.2, 0.9, 1.8); // ore chute conveyor
  return buildGlb([
    { materialName: 'basalt', mesh: base, roughness: 0.88, metallic: 0.04 },
    { materialName: 'hull', mesh: body, roughness: 0.62, metallic: 0.25 },
  ]);
}

function makeSmelterGlb() {
  const base = createMesh();
  base.addBox(0, 0.75, 0, 9.6, 1.5, 5.8);
  const body = createMesh();
  body.addBox(-1.2, 3.4, 0, 6.4, 3.8, 4.6);
  body.addBox(2.9, 5.2, -1.1, 1.4, 7.4, 1.4); // smelter smokestack A
  body.addBox(2.9, 4.6, 1.1, 1.2, 6.2, 1.2); // smelter smokestack B
  return buildGlb([
    { materialName: 'basalt', mesh: base, roughness: 0.86, metallic: 0.05 },
    { materialName: 'hull', mesh: body, roughness: 0.56, metallic: 0.32 },
  ]);
}

writeFileSync(join(root, 'canyon-basalt.png'), makeBasaltPng(128));
writeFileSync(join(root, 'tipple-steel.png'), makeTipplePng(128));
writeFileSync(join(root, 'smelter-brick.png'), makeSmelterPng(128));
writeFileSync(join(root, 'west-tipple.glb'), makeTippleGlb());
writeFileSync(join(root, 'east-smelter.glb'), makeSmelterGlb());
console.log('Generated canyon-rail external CC0 assets under', root);
