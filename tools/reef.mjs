// Original procedural reef fish. Node 22, no external asset or npm packages.
import { writeFileSync } from 'node:fs';
import { crc32, deflateSync } from 'node:zlib';
// node tools/reef.mjs --crowd keeps the same armature and tracks but
// uses vertex-lit materials and a smaller mesh for distant actors.
const crowd = process.argv[2] === '--crowd';
const { PI, sin, cos, exp, pow, abs, max, min } = Math,
  tau = PI * 2;
const mix = (a, b, t) => a + (b - a) * t;
const clamp = (t) => max(0, min(1, t));
const smooth = (t) => clamp(t) ** 2 * (3 - 2 * clamp(t));
const add = (a, b) => a.map((v, i) => v + b[i]);
const mul = (a, k) => a.map((v) => v * k);
const sub = (a, b) => add(a, mul(b, -1));
const unit = (a) => mul(a, 1 / Math.max(1e-12, Math.hypot(...a)));
const cross = ([x, y, z], [i, j, k]) => [y * k - z * j, z * i - x * k, x * j - y * i];
function word(n, be = false) {
  const b = Buffer.alloc(4);
  if (be) b.writeUInt32BE(n);
  else b.writeUInt32LE(n);
  return b;
}
function png(w, h, pixel) {
  const chunk = (tag, bytes) => {
    const block = Buffer.concat([Buffer.from(tag), bytes]);
    return Buffer.concat([word(bytes.length, true), block, word(crc32(block), true)]);
  };
  const scan = Buffer.alloc((w * 3 + 1) * h);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const rgb = pixel((x + 0.5) / w, (y + 0.5) / h);
      for (let i = 0; i < 3; i++)
        scan[y * (w * 3 + 1) + 1 + x * 3 + i] = min(255, max(0, Math.round(rgb[i])));
    }
  return Buffer.concat([
    Buffer.from('89504e470d0a1a0a', 'hex'),
    chunk('IHDR', Buffer.concat([word(w, true), word(h, true), Buffer.from([8, 2, 0, 0, 0])])),
    chunk('IDAT', deflateSync(scan, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}
// Body sections along the spine, with vertical radius, half thickness and center offset.
const sections = [
  [-2.19, 0.03, 0.03, -0.117],
  [-2.15, 0.195, 0.19, -0.11],
  [-2.01, 0.395, 0.322, -0.068],
  [-1.76, 0.646, 0.43, -0.016],
  [-1.4, 0.868, 0.512, 0.042],
  [-0.95, 0.988, 0.58, 0.07],
  [-0.4, 1.006, 0.568, 0.065],
  [0.1, 0.915, 0.493, 0.044],
  [0.56, 0.723, 0.38, 0.045],
  [1.0, 0.473, 0.231, 0.019],
  [1.39, 0.283, 0.133, -0.003],
  [1.71, 0.22, 0.098, 0],
  [1.86, 0.06, 0.02, 0],
];
function profile(x) {
  let j = 0;
  while (j + 2 < sections.length && sections[j + 1][0] < x) j++;
  const a = sections[j],
    b = sections[j + 1],
    p = sections[max(0, j - 1)],
    q = sections[min(sections.length - 1, j + 2)];
  const h = b[0] - a[0],
    t = clamp((x - a[0]) / h);
  return [1, 2, 3].map(
    (k) =>
      mix(a[k], b[k], smooth(t)) +
      h *
        t *
        (1 - t) *
        (((1 - t) * (b[k] - p[k])) / (b[0] - p[0]) - (t * (q[k] - a[k])) / (q[0] - a[0])),
  );
}
const xAt = (u) => mix(-2.19, 1.86, u);
const skin = !crowd && png(1024, 512, (u, v) => {
  const x = xAt(u),
    y = sin(tau * v);
  // Bordered ivory bands bend around the cheeks, body and peduncle.
  const d = min(
    abs(x + 1.015 + 0.16 * y - 0.11 * y * y) - 0.155,
    abs(x - 0.27 - 0.225 * y + 0.225 * exp(-((y - 0.12) ** 2) / 0.085)) - 0.211,
    abs(x - 1.42 + 0.04 * y) - 0.113,
  );
  if (d < 0) return [255, 249, 220];
  if (d < 0.064) return [30, 32, 47];
  const glint = cos(120 * v * PI) * cos(90 * u * PI + sin(v * PI * 60)) * 3;
  return [252 + glint, 111 - 48 * y + glint, 15 - 6 * y + glint];
});
const fin = !crowd && png(256, 256, (u, v) => {
  const ray = sin(PI * v * 28 + u * 0.55);
  if (u > 0.955) return [255, 218, 136];
  if (u > 0.8 + 0.017 * ray) return [22, 29, 44];
  return [254, 106 + u * 39 + ray * 25, 18 + ray * 9];
});
const joints = [-1.4, -0.31, 0.67, 1.46, 1.97];
const data = {
  asset: { version: '2.0', generator: 'Tide3D • tools/reef.mjs' },
  scene: 0,
  scenes: [{ nodes: [0, 1] }],
  nodes: [],
  meshes: [{ name: 'Saffron', primitives: [] }],
  buffers: [],
  bufferViews: [],
  accessors: [],
  materials: [],
  images: [],
  textures: [],
  skins: [],
  animations: [],
};
let length = 0;
const parts = [];
function view(bytes) {
  const offset = length;
  parts.push(bytes);
  length += bytes.length;
  const pad = (4 - (length % 4)) % 4;
  length += pad;
  parts.push(Buffer.alloc(pad));
  return data.bufferViews.push({ buffer: 0, byteOffset: offset, byteLength: bytes.length }) - 1;
}
function accessor(values, n, type = 5126, bounds = false) {
  const array = type === 5126 ? new Float32Array(values) : new Uint16Array(values);
  const acc = {
    bufferView: view(Buffer.from(array.buffer)),
    count: values.length / n,
    componentType: type,
    type: { 1: 'SCALAR', 2: 'VEC2', 3: 'VEC3', 4: 'VEC4', 16: 'MAT4' }[n],
  };
  if (bounds) {
    acc.min = Array(n).fill(Infinity);
    acc.max = Array(n).fill(-Infinity);
    array.forEach((v, i) => {
      acc.min[i % n] = min(acc.min[i % n], v);
      acc.max[i % n] = max(acc.max[i % n], v);
    });
  }
  return data.accessors.push(acc) - 1;
}
function primitive(name, color, roughness, image) {
  const pbr = { baseColorFactor: [...color, 1], metallicFactor: 0.04, roughnessFactor: roughness };
  if (image) {
    const source = data.images.push({ bufferView: view(image), mimeType: 'image/png' }) - 1;
    pbr.baseColorTexture = { index: data.textures.push({ source }) - 1 };
  }
  const material = data.materials.push({ name, pbrMetallicRoughness: pbr, doubleSided: true }) - 1;
  const positions = [],
    normals = [],
    uv = [],
    indices = [],
    weights = [],
    bones = [];
  function grid(nx, ny, point, reverse = false) {
    const start = positions.length / 3;
    for (let j = 0; j <= ny; j++)
      for (let i = 0; i <= nx; i++) {
        const u = i / nx,
          v = j / ny;
        const pos = point(u, v),
          du = sub(point(min(1, u + 0.001), v), point(max(0, u - 0.001), v)),
          dv = sub(point(u, v + 0.001), point(u, v - 0.001));
        const normal = unit(reverse ? cross(dv, du) : cross(du, dv));
        if (Math.hypot(...normal) < 0.99) throw Error('degenerate normal in ' + name);
        positions.push(...pos);
        normals.push(...normal);
        uv.push(0.004 + 0.992 * u, 0.004 + 0.992 * v);
        let k = 0;
        while (k + 2 < joints.length && pos[0] > joints[k + 1]) k++;
        const t = smooth((pos[0] - joints[k]) / (joints[k + 1] - joints[k]));
        bones.push(t === 1 ? 0 : k, t === 0 ? 0 : k + 1, 0, 0);
        weights.push(1 - t, t, 0, 0);
        if (i < nx && j < ny) {
          const a = start + (nx + 1) * j + i,
            b = a + 1,
            c = a + nx + 1,
            d = c + 1;
          indices.push(...(reverse ? [a, c, b, b, c, d] : [a, b, c, b, d, c]));
        }
      }
  }
  function finish() {
    if (positions.length / 3 > 65535) throw Error('u16 overflow');
    data.meshes[0].primitives.push({
      material,
      indices: accessor(indices, 1, 5123),
      attributes: {
        POSITION: accessor(positions, 3, 5126, true),
        NORMAL: accessor(normals, 3),
        ...(image ? { TEXCOORD_0: accessor(uv, 2) } : {}),
        JOINTS_0: accessor(bones, 4, 5123),
        WEIGHTS_0: accessor(weights, 4),
      },
    });
  }
  return { grid, finish };
}
const body = primitive('Ivory bands', [1, 1, 1], 0.46, skin);
body.grid(crowd ? 8 : 64, crowd ? 6 : 36, (u, v) => {
  const x = xAt(u),
    [h, z, c] = profile(x);
  return [x, c + h * sin(v * tau), z * cos(v * tau)];
});
body.finish();
const fins = primitive('Rayed fins', crowd ? [0.39, 0.51, 0.65] : [1, 1, 1], 0.49, fin);
// A broad fan behind the caudal peduncle.
fins.grid(crowd ? 1 : 14, crowd ? 5 : 32, (u, v) => {
  const angle = (v - 0.5) * 1.74;
  const l = 1.14 + 0.14 * cos(angle * 4) + 0.013 * sin(28 * PI * v);
  return [
    1.44 + u * l * cos(angle),
    (0.19 + u * 0.955) * sin(angle),
    0.035 * sin(PI * u) * cos(angle * 2),
  ];
});
// Two dorsal lobes and an anal fin.
for (const [start, end, height, dir] of [
  [-1.42, 0.12, 0.38, 1],
  [-0.05, 1.43, 0.53, 1],
  [0.2, 1.42, 0.44, -1],
]) {
  fins.grid(
    crowd ? 1 : 12,
    crowd ? 2 : 28,
    (u, v) => {
      const x = mix(start, end, v),
        [h, , c] = profile(x);
      const arc = pow(max(0.001, sin(0.1 + v * 2.93)), 0.72);
      return [
        x + 0.23 * u * arc,
        c + dir * (h - 0.11 + u * (0.19 + height * arc)),
        0.065 * sin(u * PI) * sin(v * PI),
      ];
    },
    dir > 0,
  );
}
for (const s of [-1, 1]) {
  fins.grid(
    crowd ? 1 : 14,
    crowd ? 2 : 24,
    (u, v) => {
      const a = (v - 0.5) * 1.41;
      return [
        -0.825 + u * (0.67 * cos(a) - 0.19 * sin(a)),
        -0.02 + 0.18 * sin(a) + u * (0.51 * sin(a) - 0.34),
        s * (0.489 + u * 0.315 + 0.102 * sin(PI * u)),
      ];
    },
    s < 0,
  );
  fins.grid(
    crowd ? 1 : 10,
    crowd ? 2 : 16,
    (u, v) => [
      -0.93 + 0.39 * v + 0.43 * u,
      -0.77 - u * (0.24 + 0.21 * sin(PI * v)),
      s * (0.15 + 0.21 * u),
    ],
    s < 0,
  );
}
fins.finish();
const black = primitive('Obsidian', [0.006, 0.012, 0.025], 0.25);
const iris = primitive('Amber', [1, 0.51, 0.07], 0.26);
const white = primitive('Pearl', [1, 0.99, 0.9], 0.27);
function ellipsoid(part, center, r) {
  part.grid(crowd ? 2 : 12, crowd ? 4 : 20, (u, v) => {
    const a = (u - 0.5) * (PI - 0.001);
    return add(center, [r[0] * sin(a), r[1] * cos(a) * sin(tau * v), r[2] * cos(a) * cos(tau * v)]);
  });
}
for (const s of [-1, 1]) {
  const x = -1.625,
    y = 0.177;
  if (crowd) {
    ellipsoid(black, [x, y, s * 0.45], [0.18, 0.18, 0.1]);
    continue;
  }
  ellipsoid(black, [x, y, s * 0.44], [0.205, 0.21, 0.106]);
  ellipsoid(iris, [x - 0.012, y, s * 0.477], [0.18, 0.183, 0.093]);
  ellipsoid(black, [x - 0.032, y, s * 0.507], [0.131, 0.138, 0.096]);
  ellipsoid(white, [x - 0.064, y + 0.064, s * 0.596], [0.042, 0.042, 0.024]);
  ellipsoid(white, [x + 0.03, y - 0.042, s * 0.594], [0.015, 0.015, 0.011]);
  // Smile along the curved snout.
  black.grid(
    20,
    6,
    (u, v) => {
      const x = -2.192 + u * 0.257,
        [h, z, c] = profile(x),
        y = -0.136 - 0.051 * sin(PI * u) - 0.006 * u;
      const radius = 0.012 + 0.008 * sin(PI * u);
      return [
        x,
        y + radius * sin(tau * v),
        s * (z * Math.sqrt(max(0, 1 - ((y - c) / h) ** 2)) + radius * cos(tau * v)),
      ];
    },
    s < 0,
  );
}
for (const p of crowd ? [black] : [black, iris, white]) p.finish();
data.nodes.push({ name: 'Reef', children: [2] }, { name: 'Saffron', mesh: 0, skin: 0 });
const inverse = [];
joints.forEach((x, i) => {
  data.nodes.push({
    name: 'spine_' + i,
    translation: [x - (joints[i - 1] ?? 0), 0, 0],
    ...(i + 1 < joints.length ? { children: [i + 3] } : {}),
  });
  inverse.push(1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, -x, 0, 0, 1);
});
data.skins.push({
  joints: joints.map((_, i) => i + 2),
  skeleton: 2,
  inverseBindMatrices: accessor(inverse, 16),
});
const frames = 32,
  period = 2,
  keys = Array.from({ length: frames + 1 }, (_, i) => i / frames);
const input = accessor(
  keys.map((t) => t * period),
  1,
  5126,
  true,
);
const clip = { name: 'Swim', samplers: [], channels: [] };
function channel(node, path, n, values) {
  const sampler =
    clip.samplers.push({ input, output: accessor(values, n), interpolation: 'LINEAR' }) - 1;
  clip.channels.push({ sampler, target: { node, path } });
}
joints.forEach((_, i) => {
  channel(
    2 + i,
    'rotation',
    4,
    keys.flatMap((t) => {
      const a = ([0.036, 0.08, 0.19, 0.29, 0.42][i] * sin(2 * tau * t - i * 1.04)) / 2;
      return [0, sin(a), 0, cos(a)];
    }),
  );
});
channel(
  2,
  'translation',
  3,
  keys.flatMap((t) => [joints[0], 0.081 * sin(t * tau), 0.062 * sin(t * tau * 2)]),
);
data.animations.push(clip);
for (const primitive of data.meshes[0].primitives) {
  data.bufferViews[data.accessors[primitive.indices].bufferView].target = 34963;
  for (const index of Object.values(primitive.attributes))
    data.bufferViews[data.accessors[index].bufferView].target = 34962;
}
data.buffers.push({ byteLength: length });
const json = Buffer.from(JSON.stringify(data)),
  j = Buffer.concat([json, Buffer.alloc((4 - (json.length % 4)) % 4, 32)]);
const glb = Buffer.concat([
  Buffer.from('glTF'),
  word(2),
  word(28 + j.length + length),
  word(j.length),
  Buffer.from('JSON'),
  j,
  word(length),
  Buffer.from('BIN\0'),
  ...parts,
]);
const output = crowd ? 'examples/data/reef-crowd.glb' : process.argv[2] ?? 'examples/data/reef.glb';
writeFileSync(output, glb);
console.log(
  glb.length,
  'bytes',
  data.meshes[0].primitives.reduce((sum, p) => sum + data.accessors[p.indices].count / 3, 0),
  'triangles',
);
