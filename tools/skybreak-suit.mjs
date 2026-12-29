// Offline costume and animation authoring. No part of this file ships in the game.
// Usage: node tools/skybreak-suit.mjs /path/to/CesiumMan.glb
// The licensed source and modifications are documented in examples/skybreak/CREDITS.md.
import { readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';
import * as T from '../target/tide3d-three/three.core.js';
import { png } from './compare/frame-metrics.mjs';
const input = readFileSync(process.argv[2]);
assert.equal(
  createHash('sha256').update(input).digest('hex'),
  'b7001eaeea8254bd44773bcd247e78696d94169388fbb2a1800fc69434e777d9',
);
const split = 20 + input.readUInt32LE(12);
const file = JSON.parse(input.toString('utf8', 20, split));
const source = input.subarray(split + 8);
const components = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT4: 16 };
function read(id) {
  const a = file.accessors[id],
    v = file.bufferViews[a.bufferView];
  const type = a.componentType === 5123 ? Uint16Array : Float32Array;
  return new type(
    source.buffer,
    source.byteOffset + (v.byteOffset ?? 0) + (a.byteOffset ?? 0),
    a.count * components[a.type],
  );
}
// Keep the original weighted mesh and armature. Omit the entire old image
// and rebuild all vertex streams in the imported Z-up bind coordinates.
let data = Buffer.from(source.subarray(0, file.bufferViews[8].byteOffset));
file.bufferViews.length = 8;
function add(bytes) {
  file.bufferViews.push({ buffer: 0, byteLength: bytes.length, byteOffset: data.length });
  data = Buffer.concat([data, bytes, Buffer.alloc((4 - (bytes.length % 4)) % 4)]);
  return file.bufferViews.length - 1;
}
function store(values, type, short = false) {
  const packed = short ? Uint16Array.from(values) : Float32Array.from(values);
  const n = components[type];
  const a = {
    bufferView: add(Buffer.from(packed.buffer)),
    type,
    componentType: short ? 5123 : 5126,
    count: packed.length / n,
  };
  if (type === 'VEC3' || type === 'SCALAR') {
    a.min = Array(n).fill(Infinity);
    a.max = Array(n).fill(-Infinity);
    packed.forEach((v, i) => {
      a.min[i % n] = Math.min(a.min[i % n], v);
      a.max[i % n] = Math.max(a.max[i % n], v);
    });
  }
  return file.accessors.push(a) - 1;
}
const pos = Array.from(read(3)),
  normal = Array.from(read(2)),
  joints = Array.from(read(1)),
  weights = Array.from(read(5)),
  indices = Array.from(read(0)),
  uv = [];
const navy = 0,
  amber = 1,
  cream = 2,
  glass = 3,
  copper = 4,
  teal = 5,
  red = 6,
  steel = 7;
function tex(tile, s, t) {
  uv.push(((tile % 4) + 0.05 + 0.9 * s) / 4, (Math.floor(tile / 4) + 0.05 + 0.9 * t) / 2);
}
const baseUV = read(4);
for (let i = 0; i < baseUV.length; i += 2) tex(navy, baseUV[i], baseUV[i + 1]);
function part(geo, bone, tile, center, size, rot = [0, 0, 0]) {
  geo.applyMatrix4(
    new T.Matrix4().compose(
      new T.Vector3(...center),
      new T.Quaternion().setFromEuler(new T.Euler(...rot)),
      new T.Vector3(...size),
    ),
  );
  const offset = pos.length / 3;
  for (const i of geo.index.array) indices.push(i + offset);
  const attr = geo.attributes;
  for (let i = 0; i < attr.position.count; i++) {
    pos.push(attr.position.getX(i), attr.position.getY(i), attr.position.getZ(i));
    normal.push(attr.normal.getX(i), attr.normal.getY(i), attr.normal.getZ(i));
    joints.push(bone, 0, 0, 0);
    weights.push(1, 0, 0, 0);
    tex(tile, attr.uv.getX(i), attr.uv.getY(i));
  }
}
const ball = (...args) => part(new T.SphereGeometry(0.5, 16, 10), ...args);
const ring = (...args) => part(new T.TorusGeometry(0.44, 0.065, 8, 24), ...args);
function box(...args) {
  const geo = new T.BoxGeometry(1, 1, 1, 3, 3, 3);
  const v = new T.Vector3(),
    q = new T.Vector3();
  for (let i = 0; i < geo.attributes.position.count; i++) {
    v.fromBufferAttribute(geo.attributes.position, i);
    for (const k of ['x', 'y', 'z']) v[k] = Math.abs(v[k]) < 0.4 ? 0.38 * Math.sign(v[k]) : v[k];
    q.copy(v).clampScalar(-0.38, 0.38);
    v.sub(q).normalize();
    geo.attributes.normal.setXYZ(i, v.x, v.y, v.z);
    v.multiplyScalar(0.12).add(q);
    geo.attributes.position.setXYZ(i, v.x, v.y, v.z);
  }
  part(geo, ...args);
}
// Enamel flight helmet, smoked face shield, seals and central stripe.
ball(4, amber, [0.018, 0.005, 1.359], [0.375, 0.358, 0.38]);
ball(4, glass, [0.095, 0.005, 1.351], [0.288, 0.35, 0.23]);
ball(4, cream, [0.011, 0.005, 1.368], [0.381, 0.049, 0.382]);
box(4, steel, [-0.153, 0.005, 1.358], [0.047, 0.218, 0.084]);
box(4, teal, [-0.18, 0.005, 1.369], [0.009, 0.141, 0.022]);
box(4, navy, [-0.146, 0.005, 1.295], [0.03, 0.132, 0.025]);
ball(3, red, [0, 0.005, 1.16], [0.348, 0.388, 0.134]);
// Shoulder plates, articulated gauntlets and hiking boots.
for (const side of [-1, 1]) {
  const left = side === 1;
  const arm = left ? 5 : 6,
    fore = left ? 7 : 8,
    leg = left ? 13 : 14,
    boot = left ? 15 : 16;
  const at = (y) => 0.005 + side * y;
  ball(4, steel, [0.009, at(0.169), 1.344], [0.135, 0.05, 0.157]);
  ball(4, copper, [0.009, at(0.191), 1.344], [0.082, 0.022, 0.09]);
  ball(arm, cream, [-0.009, at(0.191), 1.064], [0.207, 0.202, 0.174], [-side * 0.45, 0, 0]);
  box(arm, amber, [-0.014, at(0.242), 1.038], [0.144, 0.063, 0.147], [-side * 0.38, 0, 0]);
  box(
    fore,
    amber,
    [0.03, at(0.402), 0.916],
    [0.137, 0.169, 0.134],
    [-side * 0.48, 0, -side * 0.39],
  );
  box(
    fore,
    steel,
    [0.046, at(0.44), 0.899],
    [0.148, 0.042, 0.137],
    [-side * 0.48, 0, -side * 0.39],
  );
  box(leg, steel, [0.017, at(0.076), 0.193], [0.155, 0.142, 0.232], [0, 0.22, 0]);
  box(leg, amber, [0.078, at(0.076), 0.27], [0.114, 0.125, 0.147], [0, 0.18, 0]);
  box(boot, navy, [0.049, at(0.076), 0.057], [0.262, 0.148, 0.094]);
  box(boot, cream, [0.118, at(0.076), 0.061], [0.125, 0.151, 0.08]);
  box(boot, teal, [-0.078, at(0.076), 0.065], [0.016, 0.105, 0.024]);
  box(0, copper, [-0.023, at(0.14), 0.694], [0.13, 0.092, 0.126]);
}
box(1, cream, [0.025, 0.005, 0.967], [0.246, 0.328, 0.245]);
box(0, steel, [0, 0.005, 0.731], [0.224, 0.335, 0.086]);
// Flight pack with concentric illuminated ceramic turbine.
box(1, navy, [-0.136, 0.005, 0.952], [0.15, 0.395, 0.372]);
box(1, amber, [-0.192, 0.005, 0.961], [0.116, 0.367, 0.342]);
for (const side of [-1, 1]) {
  box(1, steel, [-0.153, 0.005 + side * 0.184, 0.932], [0.152, 0.096, 0.423]);
  box(1, cream, [-0.151, 0.005 + side * 0.185, 1.049], [0.16, 0.104, 0.171]);
  box(1, teal, [-0.155, 0.005 + side * 0.184, 0.753], [0.145, 0.102, 0.045]);
}
ball(1, glass, [-0.241, 0.005, 0.96], [0.07, 0.29, 0.29]);
ring(1, copper, [-0.27, 0.005, 0.96], [0.254, 0.254, 0.254], [0, Math.PI / 2, 0]);
ring(1, teal, [-0.283, 0.005, 0.96], [0.194, 0.194, 0.194], [0, Math.PI / 2, 0]);
ball(1, teal, [-0.286, 0.005, 0.96], [0.035, 0.092, 0.092]);
assert(pos.length / 3 < 65536);
const p = file.meshes[0].primitives[0];
p.attributes = {
  POSITION: store(pos, 'VEC3'),
  NORMAL: store(normal, 'VEC3'),
  TEXCOORD_0: store(uv, 'VEC2'),
  JOINTS_0: store(joints, 'VEC4', true),
  WEIGHTS_0: store(weights, 'VEC4'),
};
p.indices = store(indices, 'SCALAR', true);
file.nodes[2].name = 'Aviator';
file.meshes[0].name = 'Flight suit';
// Embedded color, tangent normal and independent G/B coefficients. Different
// microstructure for woven fabric, painted ceramic and machined alloy.
const colors = [0x172945, 0xf9901b, 0xffefd7, 0x061b31, 0xc76121, 0x46faff, 0xf73830, 0x34455b];
const rough = [195, 107, 117, 35, 82, 68, 170, 112],
  metal = [18, 54, 27, 191, 213, 7, 22, 182];
const w = 512,
  h = 256,
  imgs = Array.from({ length: 3 }, () => new Uint8Array(w * h * 4));
for (let y = 0; y < h; y++)
  for (let x = 0; x < w; x++) {
    const tile = (x >> 7) + 4 * (y >> 7),
      c = colors[tile],
      i = (y * w + x) * 4;
    const u = x % 128,
      v = y % 128;
    const line =
      tile !== navy && tile !== glass && tile !== teal && (u === 19 || u === 109 || v === 17);
    const wave = tile === navy ? Math.sin(((u + v) * Math.PI) / 3) : Math.sin((u * Math.PI) / 32);
    const scale = line ? 0.56 : 1 + wave * 0.032;
    imgs[0].set(
      [16, 8, 0].map((k) => Math.min(255, Math.round(((c >> k) & 255) * scale))).concat(255),
      i,
    );
    imgs[1].set([128 + (tile === navy ? 14 : 4) * wave, 128 + (line ? 34 : 4 * wave), 254, 255], i);
    imgs[2].set([255, rough[tile] + (line ? 33 : wave * 8), metal[tile], 255], i);
  }
file.images = imgs.map((img) => ({ mimeType: 'image/png', bufferView: add(png(img, w, h)) }));
file.textures = imgs.map((_, source) => ({ sampler: 0, source }));
file.materials = [
  {
    name: 'Enamel and canvas',
    pbrMetallicRoughness: {
      baseColorTexture: { index: 0 },
      metallicRoughnessTexture: { index: 2 },
      metallicFactor: 1,
      roughnessFactor: 1,
    },
    normalTexture: { index: 1 },
  },
];
const run = file.animations[0];
run.name = 'Run';
const times = [...read(6)];
// Produce in-place poses on the imported rig and animate the spine, shoulder
// and pelvis. Cross-fades share the original animation track targets.
function pose(name, duration, frame) {
  const samplers = [],
    channels = [];
  const keys = [0, 0.25, 0.5, 0.75, 1];
  const input = store(
    keys.map((k) => k * duration),
    'SCALAR',
  );
  for (const channel of run.channels) {
    const { node, path } = channel.target;
    const type = path === 'rotation' ? 'VEC4' : 'VEC3',
      width = components[type];
    const src = read(run.samplers[channel.sampler].output);
    const values = [];
    for (const t of keys) {
      // The source run has no double-support frame. Plant both legs and the
      // pelvis in the authored rest pose for standing and firing.
      const a =
        !['Jump', 'Dash'].includes(name) && node >= 3 && node <= 11
          ? [...file.nodes[node][path]]
          : Array.from(src.slice(frame * width, frame * width + width));
      const bend = Math.sin(t * Math.PI) ** 2;
      if (path === 'translation' && node === 12 && name === 'Idle') a[2] += 0.009 * bend;
      if (path === 'rotation') {
        const q = new T.Quaternion().fromArray(a).normalize();
        if (node === 12)
          q.multiply(
            new T.Quaternion().setFromEuler(
              new T.Euler(
                0,
                name === 'Jump' ? 0.21 : 0,
                name === 'Strike' ? 0.58 * bend : 0.02 * bend,
              ),
            ),
          );
        if (name === 'Strike' && node === 14)
          q.multiply(new T.Quaternion().setFromEuler(new T.Euler(-0.5 * bend, 0.68 * bend, 0)));
        if (name === 'Dash' && node === 12)
          q.multiply(
            new T.Quaternion().setFromEuler(new T.Euler(0.34 * bend, 0.73 * bend, -0.22 * bend)),
          );
        if (name === 'Hurt' && node === 12)
          q.multiply(
            new T.Quaternion().setFromEuler(new T.Euler(-0.23 * bend, -0.48 * bend, 0.34 * bend)),
          );
        if (name === 'Hurt' && node === 20)
          q.multiply(new T.Quaternion().setFromAxisAngle(new T.Vector3(0, 1, 0), -0.24 * bend));
        values.push(...q.toArray());
      } else values.push(...a);
    }
    channels.push({ sampler: samplers.length, target: channel.target });
    samplers.push({ input, output: store(values, type), interpolation: 'LINEAR' });
  }
  file.animations.push({ name, channels, samplers });
}
pose('Idle', 1.7, 5);
pose('Jump', 0.66, 13);
pose('Strike', 0.32, 6);
pose('Dash', 0.3, 10);
pose('Hurt', 0.38, 15);
const quick = store(
  times.map((t) => (t - times[0]) * 0.46),
  'SCALAR',
);
for (const s of run.samplers) s.input = quick;
file.asset.generator = 'Tide3D / skybreak-suit';
file.asset.copyright =
  'Based on Cesium Man © 2017 Cesium, CC BY 4.0. Original logo and texture removed. New PBR suit, rig attachments and animation edits by Tide3D. https://github.com/KhronosGroup/glTF-Sample-Assets/tree/main/Models/CesiumMan https://creativecommons.org/licenses/by/4.0/';
file.buffers[0].byteLength = data.length;
const json = Buffer.from(JSON.stringify(file));
const padded = Buffer.concat([json, Buffer.alloc((4 - (json.length % 4)) % 4, 32)]);
const header = Buffer.from(input.subarray(0, 20)),
  bin = Buffer.from(input.subarray(split, split + 8));
header.writeUInt32LE(28 + padded.length + data.length, 8);
header.writeUInt32LE(padded.length, 12);
bin.writeUInt32LE(data.length, 0);
writeFileSync('examples/skybreak/aviator.glb', Buffer.concat([header, padded, bin, data]));
console.log(
  pos.length / 3,
  'vertices,',
  indices.length / 3,
  'triangles,',
  file.skins[0].joints.length,
  'joints',
);
