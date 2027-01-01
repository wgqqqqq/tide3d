// Deterministic generator for Alpha-3 Round 1 CC0 architectural GLB & PNG assets
// used by `examples/last-oil/`. Outputs standalone external files under
// `examples/last-oil/assets/` (never inlined into `game.js`).
import { deflateSync } from 'node:zlib';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), 'assets');
mkdirSync(root, { recursive: true });

// --- Minimal spec-compliant RGBA8 PNG encoder ---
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
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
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

// 1. Shared harbor masonry texture (used by BOTH west warehouse and east oil depot)
function makeMasonryPng(size = 128) {
  const rgba = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y++) {
    const row = Math.floor(y / 16);
    const offset = (row % 2) * 16;
    const mortarY = y % 16 < 2;
    for (let x = 0; x < size; x++) {
      const col = Math.floor(((x + offset) % size) / 32);
      const mortarX = (x + offset) % 32 < 2;
      const grain = (hash2(x, y) - 0.5) * 18;
      const tone = (hash2(col + row * 13, row * 7) - 0.5) * 26;
      const trimBand = y >= size - 14 && y < size - 6;
      let r, g, b;
      if (trimBand) {
        r = 216 + grain * 0.6;
        g = 152 + grain * 0.5;
        b = 64 + grain * 0.4;
      } else if (mortarX || mortarY) {
        r = 46 + grain * 0.4;
        g = 52 + grain * 0.4;
        b = 66 + grain * 0.4;
      } else {
        r = 96 + tone + grain;
        g = 104 + tone + grain;
        b = 122 + tone + grain;
      }
      const idx = (y * size + x) * 4;
      rgba[idx] = Math.max(0, Math.min(255, Math.round(r)));
      rgba[idx + 1] = Math.max(0, Math.min(255, Math.round(g)));
      rgba[idx + 2] = Math.max(0, Math.min(255, Math.round(b)));
      rgba[idx + 3] = 255;
    }
  }
  return encodePng(size, size, rgba);
}

// 2. Private west warehouse facade texture (crimson corrugated timber + lit bay windows)
function makeWestFacadePng(size = 128) {
  const rgba = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const rib = Math.sin((x / size) * Math.PI * 32) * 16;
      const grain = (hash2(x, y) - 0.5) * 12;
      const winRow = y >= 32 && y < 66;
      const winCol = (x >= 18 && x < 46) || (x >= 82 && x < 110);
      const stripe = y >= 94 && y < 106;
      let r, g, b;
      if (winRow && winCol) {
        const frame = x === 18 || x === 45 || x === 82 || x === 109 || y === 32 || y === 65;
        r = frame ? 52 : 255;
        g = frame ? 48 : 226;
        b = frame ? 60 : 148;
      } else if (stripe) {
        r = 248 + grain * 0.4;
        g = 224 + grain * 0.4;
        b = 186 + grain * 0.4;
      } else {
        r = 184 + rib + grain;
        g = 64 + rib * 0.45 + grain * 0.6;
        b = 52 + rib * 0.35 + grain * 0.6;
      }
      const idx = (y * size + x) * 4;
      rgba[idx] = Math.max(0, Math.min(255, Math.round(r)));
      rgba[idx + 1] = Math.max(0, Math.min(255, Math.round(g)));
      rgba[idx + 2] = Math.max(0, Math.min(255, Math.round(b)));
      rgba[idx + 3] = 255;
    }
  }
  return encodePng(size, size, rgba);
}

// 3. Private east oil depot facade texture (teal steel plates + brass safety band + gauges)
function makeEastFacadePng(size = 128) {
  const rgba = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const seam = x % 32 < 2 || y % 32 < 2;
      const grain = (hash2(x, y) - 0.5) * 14;
      const hazard = y >= 82 && y < 98;
      const diag = ((x + y) >> 3) & 1;
      const porthole =
        Math.hypot(x - 36, y - 44) < 12 || Math.hypot(x - 92, y - 44) < 12;
      let r, g, b;
      if (porthole) {
        r = 255;
        g = 216;
        b = 120;
      } else if (hazard) {
        r = diag ? 236 : 42;
        g = diag ? 168 : 48;
        b = diag ? 52 : 62;
      } else if (seam) {
        r = 28;
        g = 56;
        b = 68;
      } else {
        r = 38 + grain;
        g = 114 + grain;
        b = 128 + grain;
      }
      const idx = (y * size + x) * 4;
      rgba[idx] = Math.max(0, Math.min(255, Math.round(r)));
      rgba[idx + 1] = Math.max(0, Math.min(255, Math.round(g)));
      rgba[idx + 2] = Math.max(0, Math.min(255, Math.round(b)));
      rgba[idx + 3] = 255;
    }
  }
  return encodePng(size, size, rgba);
}

// --- Minimal spec-compliant glTF 2.0 binary (.glb) builder ---
function createMeshBuilder() {
  const positions = [];
  const normals = [];
  const uvs = [];
  const indices = [];
  function addBox(cx, cy, cz, w, h, d) {
    const hw = w / 2,
      hh = h / 2,
      hd = d / 2;
    const faces = [
      // +Z
      { n: [0, 0, 1], v: [[-hw, -hh, hd], [hw, -hh, hd], [hw, hh, hd], [-hw, hh, hd]] },
      // -Z
      { n: [0, 0, -1], v: [[hw, -hh, -hd], [-hw, -hh, -hd], [-hw, hh, -hd], [hw, hh, -hd]] },
      // +X
      { n: [1, 0, 0], v: [[hw, -hh, hd], [hw, -hh, -hd], [hw, hh, -hd], [hw, hh, hd]] },
      // -X
      { n: [-1, 0, 0], v: [[-hw, -hh, -hd], [-hw, -hh, hd], [-hw, hh, hd], [-hw, hh, -hd]] },
      // +Y
      { n: [0, 1, 0], v: [[-hw, hh, hd], [hw, hh, hd], [hw, hh, -hd], [-hw, hh, -hd]] },
      // -Y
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
  function addCylinder(cx, cy, cz, r, h, segs = 12) {
    const hh = h / 2;
    const baseSide = positions.length / 3;
    for (let i = 0; i <= segs; i++) {
      const a = (i / segs) * Math.PI * 2;
      const nx = Math.cos(a),
        nz = Math.sin(a);
      const u = i / segs;
      positions.push(cx + nx * r, cy - hh, cz + nz * r);
      normals.push(nx, 0, nz);
      uvs.push(u, 1);
      positions.push(cx + nx * r, cy + hh, cz + nz * r);
      normals.push(nx, 0, nz);
      uvs.push(u, 0);
    }
    for (let i = 0; i < segs; i++) {
      const k = baseSide + i * 2;
      indices.push(k, k + 2, k + 3, k, k + 3, k + 1);
    }
    // Top cap
    const topCenter = positions.length / 3;
    positions.push(cx, cy + hh, cz);
    normals.push(0, 1, 0);
    uvs.push(0.5, 0.5);
    for (let i = 0; i <= segs; i++) {
      const a = (i / segs) * Math.PI * 2;
      positions.push(cx + Math.cos(a) * r, cy + hh, cz + Math.sin(a) * r);
      normals.push(0, 1, 0);
      uvs.push(0.5 + 0.5 * Math.cos(a), 0.5 + 0.5 * Math.sin(a));
    }
    for (let i = 0; i < segs; i++) {
      indices.push(topCenter, topCenter + 1 + i + 1, topCenter + 1 + i);
    }
  }
  return { addBox, addCylinder, positions, normals, uvs, indices };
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
    if (pad) {
      chunks.push(Buffer.alloc(pad));
      byteOffset += pad;
    }
    const buf = Buffer.from(typed.buffer, typed.byteOffset, typed.byteLength);
    const viewIndex = bufferViews.length;
    bufferViews.push({
      buffer: 0,
      byteOffset,
      byteLength: buf.byteLength,
      ...(target ? { target } : {}),
    });
    chunks.push(buf);
    byteOffset += buf.byteLength;
    return viewIndex;
  }

  for (const part of parts) {
    const matIndex = materials.length;
    materials.push({
      name: part.materialName,
      pbrMetallicRoughness: {
        baseColorFactor: part.baseColorFactor ?? [1, 1, 1, 1],
        metallicFactor: part.metallic ?? 0.08,
        roughnessFactor: part.roughness ?? 0.72,
      },
    });
    const posArr = new Float32Array(part.mesh.positions);
    const normArr = new Float32Array(part.mesh.normals);
    const uvArr = new Float32Array(part.mesh.uvs);
    const idxArr = new Uint16Array(part.mesh.indices);
    const min = [Infinity, Infinity, Infinity];
    const max = [-Infinity, -Infinity, -Infinity];
    for (let i = 0; i < posArr.length; i += 3) {
      for (let k = 0; k < 3; k++) {
        if (posArr[i + k] < min[k]) min[k] = posArr[i + k];
        if (posArr[i + k] > max[k]) max[k] = posArr[i + k];
      }
    }
    const posView = pushTyped(posArr, 34962);
    const normView = pushTyped(normArr, 34962);
    const uvView = pushTyped(uvArr, 34962);
    const idxView = pushTyped(idxArr, 34963);
    const posAcc = accessors.length;
    accessors.push({
      bufferView: posView,
      componentType: 5126,
      count: posArr.length / 3,
      type: 'VEC3',
      min,
      max,
    });
    const normAcc = accessors.length;
    accessors.push({
      bufferView: normView,
      componentType: 5126,
      count: normArr.length / 3,
      type: 'VEC3',
    });
    const uvAcc = accessors.length;
    accessors.push({
      bufferView: uvView,
      componentType: 5126,
      count: uvArr.length / 2,
      type: 'VEC2',
    });
    const idxAcc = accessors.length;
    accessors.push({
      bufferView: idxView,
      componentType: 5123,
      count: idxArr.length,
      type: 'SCALAR',
    });
    primitives.push({
      attributes: { POSITION: posAcc, NORMAL: normAcc, TEXCOORD_0: uvAcc },
      indices: idxAcc,
      material: matIndex,
    });
  }

  const binPad = (4 - (byteOffset % 4)) % 4;
  if (binPad) {
    chunks.push(Buffer.alloc(binPad));
    byteOffset += binPad;
  }
  const binBuf = Buffer.concat(chunks);
  const gltf = {
    asset: { version: '2.0', generator: 'Tide3D Alpha-3 Bank Assets (CC0)' },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [{ mesh: 0, name: 'building' }],
    meshes: [{ name: 'building', primitives }],
    materials,
    buffers: [{ byteLength: binBuf.byteLength }],
    bufferViews,
    accessors,
  };
  let jsonBuf = Buffer.from(JSON.stringify(gltf), 'utf8');
  const jsonPad = (4 - (jsonBuf.byteLength % 4)) % 4;
  if (jsonPad) jsonBuf = Buffer.concat([jsonBuf, Buffer.alloc(jsonPad, 0x20)]);

  const totalLength = 12 + 8 + jsonBuf.byteLength + 8 + binBuf.byteLength;
  const header = Buffer.alloc(12);
  header.writeUInt32LE(0x46546c67, 0); // 'glTF'
  header.writeUInt32LE(2, 4);
  header.writeUInt32LE(totalLength, 8);
  const jsonHdr = Buffer.alloc(8);
  jsonHdr.writeUInt32LE(jsonBuf.byteLength, 0);
  jsonHdr.writeUInt32LE(0x4e4f534a, 4); // 'JSON'
  const binHdr = Buffer.alloc(8);
  binHdr.writeUInt32LE(binBuf.byteLength, 0);
  binHdr.writeUInt32LE(0x004e4942, 4); // 'BIN\0'
  return Buffer.concat([header, jsonHdr, jsonBuf, binHdr, binBuf]);
}

// West Bank Harbor Warehouse (stone masonry plinth + crimson warehouse hall + canopy + chimney)
function makeWestWarehouseGlb() {
  const masonry = createMeshBuilder();
  masonry.addBox(0, 0.45, 0, 5.4, 0.9, 3.6); // Quay masonry foundation
  masonry.addBox(-2.2, 2.5, -1.2, 0.48, 3.2, 0.48); // Stone chimney
  const facade = createMeshBuilder();
  facade.addBox(0, 1.95, 0, 4.9, 2.1, 3.0); // Main warehouse hall
  facade.addBox(0, 3.18, 0, 5.2, 0.42, 3.35); // Eaves & pitched crown
  facade.addBox(0, 3.62, 0, 3.6, 0.5, 2.1); // Clerestory monitor
  facade.addBox(0, 1.55, 1.72, 3.4, 0.14, 0.68); // Loading bay awning
  return buildGlb([
    { materialName: 'masonry', mesh: masonry, roughness: 0.82, metallic: 0.05 },
    { materialName: 'facade', mesh: facade, roughness: 0.68, metallic: 0.15 },
  ]);
}

// East Bank Oil Depot (stone masonry plinth + pump house + twin cylindrical oil silos + gantry)
function makeEastDepotGlb() {
  const masonry = createMeshBuilder();
  masonry.addBox(0, 0.45, 0, 5.6, 0.9, 3.8); // Shared masonry plinth
  masonry.addBox(0, 2.65, -0.2, 4.6, 0.18, 0.72); // Upper pipe gantry walkway
  const facade = createMeshBuilder();
  facade.addBox(-1.4, 1.85, 0.25, 2.2, 1.9, 2.4); // Pump house
  facade.addBox(-1.4, 2.95, 0.25, 2.4, 0.34, 2.6); // Pump house roof
  facade.addCylinder(1.0, 2.15, -0.4, 0.82, 2.6, 14); // Oil silo A
  facade.addCylinder(2.1, 1.95, 0.65, 0.68, 2.2, 14); // Oil silo B
  return buildGlb([
    { materialName: 'masonry', mesh: masonry, roughness: 0.8, metallic: 0.08 },
    { materialName: 'facade', mesh: facade, roughness: 0.52, metallic: 0.35 },
  ]);
}

writeFileSync(join(root, 'harbor-masonry.png'), makeMasonryPng(128));
writeFileSync(join(root, 'west-facade.png'), makeWestFacadePng(128));
writeFileSync(join(root, 'east-facade.png'), makeEastFacadePng(128));
writeFileSync(join(root, 'west-warehouse.glb'), makeWestWarehouseGlb());
writeFileSync(join(root, 'east-depot.glb'), makeEastDepotGlb());
console.log('Generated Alpha-3 external bank assets under', root);
