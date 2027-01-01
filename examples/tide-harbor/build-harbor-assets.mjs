// Generates external CC0-1.0 GLB landmarks & PNG textures for examples/tide-harbor/:
//   - assets/harbor-granite.png       (shared weathered sea-wall granite masonry)
//   - assets/refinery-steel.png       (west oil refinery storage tank & piping steel)
//   - assets/lighthouse-plaster.png   (east pier lighthouse striped masonry)
//   - assets/west-refinery.glb        (multi-part oil refinery pier landmark)
//   - assets/east-lighthouse.glb      (multi-part harbor lighthouse tower landmark)
import { mkdir, writeFile } from 'node:fs/promises';
import { deflateSync } from 'node:zlib';
import { join, resolve } from 'node:path';

const root = resolve(import.meta.dirname);
const outDir = join(root, 'assets');
await mkdir(outDir, { recursive: true });

// Minimal PNG encoder (RGBA8, zero external deps)
const crcTable = new Uint32Array(256);
for (let n = 0; n < 256; n++) {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  crcTable[n] = c >>> 0;
}
function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = crcTable[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function pngChunk(type, data) {
  const out = Buffer.alloc(12 + data.length);
  out.writeUInt32BE(data.length, 0);
  out.write(type, 4, 4, 'ascii');
  data.copy(out, 8);
  out.writeUInt32BE(crc32(out.subarray(4, 8 + data.length)), 8 + data.length);
  return out;
}
function encodePng(w, h, rgba) {
  const raw = Buffer.alloc((w * 4 + 1) * h);
  for (let y = 0; y < h; y++) {
    raw[y * (w * 4 + 1)] = 0;
    Buffer.from(rgba.buffer, rgba.byteOffset + y * w * 4, w * 4).copy(raw, y * (w * 4 + 1) + 1);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', deflateSync(raw, { level: 6 })),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

function makeTexture(size, fn) {
  const rgba = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const [r, g, b] = fn(x, y, size);
      const i = (y * size + x) * 4;
      rgba[i] = Math.max(0, Math.min(255, Math.round(r)));
      rgba[i + 1] = Math.max(0, Math.min(255, Math.round(g)));
      rgba[i + 2] = Math.max(0, Math.min(255, Math.round(b)));
      rgba[i + 3] = 255;
    }
  }
  return encodePng(size, size, rgba);
}

const hash = (x, y) => {
  let n = Math.imul(x, 374761393) ^ Math.imul(y, 668265263);
  n = Math.imul(n ^ (n >>> 13), 1274126177);
  return ((n ^ (n >>> 16)) >>> 0) / 4294967296;
};

// Shared granite seawall masonry
await writeFile(
  join(outDir, 'harbor-granite.png'),
  makeTexture(128, (x, y) => {
    const row = (y / 16) | 0;
    const bx = (x + (row % 2) * 16) % 32;
    const by = y % 16;
    const mortar = bx < 2 || by < 2 ? -24 : 0;
    const grain = (hash(x, y) - 0.5) * 18;
    const v = 104 + mortar + grain;
    return [v * 0.96, v * 0.98, v * 1.04];
  }),
);

// West oil refinery weathered industrial steel
await writeFile(
  join(outDir, 'refinery-steel.png'),
  makeTexture(128, (x, y) => {
    const rib = Math.sin((x / 128) * Math.PI * 24) * 14;
    const rust = hash(x >> 2, y >> 2) > 0.95 ? 1 : 0;
    const n = (hash(x, y) - 0.5) * 12;
    const r = (rust ? 156 : 56) + rib + n;
    const g = (rust ? 78 : 92) + rib + n;
    const b = (rust ? 48 : 118) + rib + n;
    return [r, g, b];
  }),
);

// East lighthouse warm coastal limestone & terracotta band
await writeFile(
  join(outDir, 'lighthouse-plaster.png'),
  makeTexture(128, (x, y) => {
    const band = (y >> 5) % 2 === 0;
    const n = (hash(x, y) - 0.5) * 14;
    if (band) return [228 + n, 214 + n, 188 + n];
    return [184 + n, 72 + n, 52 + n];
  }),
);

// Minimal GLB builder with multiple box primitives + external URI texture bindings
function boxPrimitive(cx, cy, cz, w, h, d) {
  const hx = w / 2,
    hy = h / 2,
    hz = d / 2;
  const faces = [
    [
      [0, 0, 1],
      [
        [-hx, -hy, hz],
        [hx, -hy, hz],
        [hx, hy, hz],
        [-hx, hy, hz],
      ],
    ],
    [
      [0, 0, -1],
      [
        [hx, -hy, -hz],
        [-hx, -hy, -hz],
        [-hx, hy, -hz],
        [hx, hy, -hz],
      ],
    ],
    [
      [1, 0, 0],
      [
        [hx, -hy, hz],
        [hx, -hy, -hz],
        [hx, hy, -hz],
        [hx, hy, hz],
      ],
    ],
    [
      [-1, 0, 0],
      [
        [-hx, -hy, -hz],
        [-hx, -hy, hz],
        [-hx, hy, hz],
        [-hx, hy, -hz],
      ],
    ],
    [
      [0, 1, 0],
      [
        [-hx, hy, hz],
        [hx, hy, hz],
        [hx, hy, -hz],
        [-hx, hy, -hz],
      ],
    ],
    [
      [0, -1, 0],
      [
        [-hx, -hy, -hz],
        [hx, -hy, -hz],
        [hx, -hy, hz],
        [-hx, -hy, hz],
      ],
    ],
  ];
  const pos = [],
    norm = [],
    uv = [],
    idx = [];
  for (const [n, pts] of faces) {
    const base = pos.length / 3;
    const coords = [
      [0, 0],
      [1, 0],
      [1, 1],
      [0, 1],
    ];
    for (let i = 0; i < 4; i++) {
      pos.push(cx + pts[i][0], cy + pts[i][1], cz + pts[i][2]);
      norm.push(n[0], n[1], n[2]);
      uv.push(coords[i][0], coords[i][1]);
    }
    idx.push(base, base + 1, base + 2, base, base + 2, base + 3);
  }
  return { pos, norm, uv, idx };
}

// A tapered shell has a continuous horizontal seam and flat end caps.
// Winding faces outwards, including the tapered lantern roof.
function drum(cx, y, cz, radius, h, top = radius, segments = 24) {
  const pos = [],
    norm = [],
    uv = [],
    idx = [];
  const slope = (radius - top) / h;
  const scale = 1 / Math.hypot(1, slope);
  for (let i = 0; i <= segments; i++) {
    const u = i / segments;
    const x = Math.cos(2 * Math.PI * u),
      z = Math.sin(2 * Math.PI * u);
    for (const j of [0, 1]) {
      const r = j === 0 ? radius : top;
      pos.push(cx + x * r, y + j * h, cz + z * r);
      norm.push(x * scale, slope * scale, z * scale);
      uv.push(u, 1 - j);
    }
    if (i) {
      const a = 2 * (i - 1);
      idx.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
    }
  }
  for (const side of [0, 1]) {
    const base = pos.length / 3;
    const r = side ? top : radius;
    for (let i = 0; i < segments; i++) {
      const a = (2 * Math.PI * i) / segments;
      const x = Math.cos(a),
        z = Math.sin(a);
      pos.push(cx + r * x, y + side * h, cz + r * z);
      norm.push(0, side ? 1 : -1, 0);
      uv.push(0.5 + 0.5 * x, 0.5 + 0.5 * z);
      if (i >= 2) idx.push(base, base + i - 1 + side, base + i - side);
    }
  }
  return { pos, norm, uv, idx };
}

function railing(x, y, z, radius, height, count = 16) {
  return Array.from({ length: count }, (_, i) => {
    const a = (2 * Math.PI * i) / count;
    return boxPrimitive(
      x + radius * Math.cos(a),
      y + height / 2,
      z + radius * Math.sin(a),
      0.12,
      height,
      0.12,
    );
  });
}

function mergePrims(list) {
  const pos = [],
    norm = [],
    uv = [],
    idx = [];
  for (const p of list) {
    const base = pos.length / 3;
    pos.push(...p.pos);
    norm.push(...p.norm);
    uv.push(...p.uv);
    for (const i of p.idx) idx.push(base + i);
  }
  return { pos, norm, uv, idx };
}

function buildGlb(parts) {
  // parts: [{ name, mesh: {pos,norm,uv,idx}, uri, roughness, metalness, emissive? }]
  const buffers = [];
  const bufferViews = [];
  const accessors = [];
  const meshes = [];
  const nodes = [];
  const materials = [];
  const textures = [];
  const images = [];
  let byteOffset = 0;

  const pushBuf = (typed, target) => {
    const raw = Buffer.from(typed.buffer, typed.byteOffset, typed.byteLength);
    const pad = (4 - (raw.length % 4)) % 4;
    const padded = pad ? Buffer.concat([raw, Buffer.alloc(pad)]) : raw;
    const viewIndex = bufferViews.length;
    bufferViews.push({
      buffer: 0,
      byteOffset,
      byteLength: raw.length,
      ...(target ? { target } : {}),
    });
    buffers.push(padded);
    byteOffset += padded.length;
    return viewIndex;
  };

  for (let i = 0; i < parts.length; i++) {
    const part = parts[i];
    const pArr = new Float32Array(part.mesh.pos);
    const nArr = new Float32Array(part.mesh.norm);
    const uArr = new Float32Array(part.mesh.uv);
    const iArr = new Uint16Array(part.mesh.idx);

    const min = [Infinity, Infinity, Infinity];
    const max = [-Infinity, -Infinity, -Infinity];
    for (let k = 0; k < pArr.length; k += 3) {
      for (let a = 0; a < 3; a++) {
        min[a] = Math.min(min[a], pArr[k + a]);
        max[a] = Math.max(max[a], pArr[k + a]);
      }
    }

    const pv = pushBuf(pArr, 34962);
    const nv = pushBuf(nArr, 34962);
    const uv = pushBuf(uArr, 34962);
    const iv = pushBuf(iArr, 34963);

    const pa = accessors.length;
    accessors.push({
      bufferView: pv,
      componentType: 5126,
      count: pArr.length / 3,
      type: 'VEC3',
      min,
      max,
    });
    const na = accessors.length;
    accessors.push({ bufferView: nv, componentType: 5126, count: nArr.length / 3, type: 'VEC3' });
    const ua = accessors.length;
    accessors.push({ bufferView: uv, componentType: 5126, count: uArr.length / 2, type: 'VEC2' });
    const ia = accessors.length;
    accessors.push({ bufferView: iv, componentType: 5123, count: iArr.length, type: 'SCALAR' });

    const matIdx = materials.length;
    materials.push({
      name: part.matName ?? part.name + '-mat',
      pbrMetallicRoughness: {
        baseColorFactor: part.color ?? [1, 1, 1, 1],
        roughnessFactor: part.roughness ?? 0.78,
        metallicFactor: part.metalness ?? 0.25,
      },
      ...(part.emissive ? { emissiveFactor: part.emissive } : {}),
    });

    meshes.push({
      name: part.name,
      primitives: [
        { attributes: { POSITION: pa, NORMAL: na, TEXCOORD_0: ua }, indices: ia, material: matIdx },
      ],
    });
    nodes.push({ name: part.name, mesh: i });
  }

  const bin = Buffer.concat(buffers);
  const gltf = {
    asset: { version: '2.0', generator: 'Tide3D Harbor Asset Builder' },
    scene: 0,
    scenes: [{ nodes: nodes.map((_, i) => i) }],
    nodes,
    meshes,
    materials,
    ...(textures.length ? { textures, images } : {}),
    buffers: [{ byteLength: bin.length }],
    bufferViews,
    accessors,
  };
  const jsonRaw = Buffer.from(JSON.stringify(gltf), 'utf8');
  const jsonPad = (4 - (jsonRaw.length % 4)) % 4;
  const jsonChunk = jsonPad ? Buffer.concat([jsonRaw, Buffer.from(' '.repeat(jsonPad))]) : jsonRaw;

  const totalLen = 12 + 8 + jsonChunk.length + 8 + bin.length;
  const out = Buffer.alloc(totalLen);
  out.writeUInt32LE(0x46546c67, 0); // glTF
  out.writeUInt32LE(2, 4);
  out.writeUInt32LE(totalLen, 8);
  out.writeUInt32LE(jsonChunk.length, 12);
  out.writeUInt32LE(0x4e4f534a, 16); // JSON
  jsonChunk.copy(out, 20);
  const binOff = 20 + jsonChunk.length;
  out.writeUInt32LE(bin.length, binOff);
  out.writeUInt32LE(0x004e4942, binOff + 4); // BIN
  bin.copy(out, binOff + 8);
  return out;
}

// 1. West Oil Refinery Pier Landmark (granite plinth + twin storage tanks + gantry + smokestack)
await writeFile(
  join(outDir, 'west-refinery.glb'),
  buildGlb([
    {
      name: 'refinery-plinth',
      matName: 'granite',
      mesh: mergePrims([
        boxPrimitive(0, 1.0, 0, 18, 2.0, 14),
        boxPrimitive(-6, 2.4, 5.5, 4, 0.8, 2.2),
      ]),
      roughness: 0.88,
      metalness: 0.08,
    },
    {
      name: 'refinery-tanks',
      matName: 'refinery',
      mesh: mergePrims([
        drum(-4.2, 2, -1.5, 3.45, 8.4),
        drum(4.2, 2, -1.5, 3.1, 6.8),
        boxPrimitive(0, 4.4, 3.6, 12.5, 4.8, 4.0),
        drum(7, 2, -4.96, 1, 15.2, 0.63),
      ]),
      roughness: 0.56,
      metalness: 0.62,
    },
    {
      name: 'refinery-pipes',
      mesh: mergePrims([
        ...[4, 7, 10.43].map((y) => drum(-4.2, y, -1.5, 3.55, 0.18)),
        ...[4, 7, 8.81].map((y) => drum(4.2, y, -1.5, 3.18, 0.18)),
        ...railing(-4.2, 10.51, -1.5, 3.32, 1.07),
        drum(-4.2, 11.5, -1.5, 3.38, 0.12),
        drum(-4.2, 11.61, -1.5, 0.68, 0.71),
        ...[11, 13, 15].map((y) => drum(7, y, -4.96, 0.86, 0.73)),
        ...[-1, 1].map((i) => boxPrimitive(0, 7.32, 3.46 + i * 0.87, 14, 0.37, 0.37)),
        ...[-1, 1].map((i) => boxPrimitive(i * 6.92, 4.71, 4.33, 0.37, 5.58, 0.37)),
      ]),
      color: [0.92, 0.49, 0.122, 1],
      roughness: 0.5,
      metalness: 0.45,
    },
    {
      name: 'refinery-beacons',
      mesh: mergePrims([
        drum(7, 17.2, -4.96, 0.68, 0.49),
        boxPrimitive(0, 7.1, 5.7, 4.2, 0.5, 0.3),
      ]),
      color: [1.0, 0.68, 0.22, 1.0],
      emissive: [0.95, 0.5, 0.12],
      roughness: 0.3,
      metalness: 0.1,
    },
  ]),
);

// 2. East Harbor Lighthouse Landmark (granite bastion + stepped beacon tower + lantern room)
await writeFile(
  join(outDir, 'east-lighthouse.glb'),
  buildGlb([
    {
      name: 'lighthouse-bastion',
      matName: 'granite',
      mesh: mergePrims([
        boxPrimitive(0, 1.4, 0, 16, 2.8, 14),
        boxPrimitive(-5.0, 4.6, 2.2, 5.2, 3.8, 6.4),
      ]),
      roughness: 0.88,
      metalness: 0.08,
    },
    {
      name: 'lighthouse-tower',
      matName: 'lighthouse',
      mesh: drum(2.2, 2.75, -1, 3.35, 17.93, 2.12, 36),
      roughness: 0.72,
      metalness: 0.1,
    },
    {
      name: 'lighthouse-gallery',
      mesh: mergePrims([
        drum(2.2, 2.75, -1, 3.45, 0.7),
        drum(2.2, 20.56, -1, 2.19, 0.97, 3.19),
        drum(2.2, 21.51, -1, 3.34, 0.4),
        drum(2.2, 21.89, -1, 2.06, 0.52),
        ...railing(2.2, 21.9, -1, 3.21, 1.08, 20),
        ...railing(2.2, 22.37, -1, 1.96, 2.93, 10),
        drum(2.2, 25.22, -1, 2.48, 0.36),
        drum(2.2, 27.53, -1, 0.104, 2.52),
        ...[6.5, 10.3, 14.1, 17.9].flatMap((y) => [
          boxPrimitive(2.2, y, -1, 0.83, 1.46, 7.1 - 0.14 * (y - 2.75)),
          boxPrimitive(2.2, y, -1, 7.1 - 0.14 * (y - 2.75), 1.46, 0.83),
        ]),
        boxPrimitive(2.2, 4.33, 2.35, 1.44, 2.99, 0.47),
        boxPrimitive(-5, 4.52, 5.49, 1.65, 2.42, 0.18),
      ]),
      color: [0.042, 0.095, 0.143, 1.0],
      roughness: 0.39,
      metalness: 0.52,
    },
    {
      name: 'lighthouse-cap',
      mesh: mergePrims([
        drum(2.2, 25.56, -1, 2.52, 2.19, 0.28, 32),
        drum(2.2, 27.64, -1, 0.45, 0.38),
        boxPrimitive(-5, 6.71, 2.2, 5.8, 0.6, 7.1),
        boxPrimitive(2.84, 29.63, -1, 1.28, 0.66, 0.08),
      ]),
      color: [0.61, 0.091, 0.042, 1],
    },
    {
      name: 'lighthouse-bunkhouse',
      mesh: mergePrims([
        ...[-0.1, 1.83, 3.57].map((z) => boxPrimitive(-5, 4.86, z, 5.28, 1.32, 1.16)),
        boxPrimitive(2.2, 5.88, 2.25, 1.85, 0.16, 0.86),
      ]),
      emissive: [0.94, 0.47, 0.15],
      color: [1, 0.81, 0.27, 1],
    },
  ]),
);

console.log('Generated tide-harbor external CC0 assets under', outDir);
