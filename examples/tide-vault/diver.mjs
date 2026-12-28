// Regenerate the original articulated diving suit after node tools/three/build.mjs.
// The game only imports the finished, self-contained binary.
import { writeFileSync } from 'node:fs';
import {
  Color,
  Quaternion,
  Euler,
  SphereGeometry,
  CylinderGeometry,
  BoxGeometry,
} from '../../target/tide3d-three/three.core.js';

const gltf = {
  asset: { version: '2.0', generator: 'Tide3D · diving suit' },
  scene: 0,
  scenes: [{ name: 'Diver', nodes: [0] }],
  nodes: [],
  meshes: [],
  materials: [],
  animations: [],
  accessors: [],
  bufferViews: [],
  buffers: [{ byteLength: 0 }],
};
const binary = [];
function data(array, width, bounds = false) {
  const bin = gltf.buffers[0];
  const bufferView =
    gltf.bufferViews.push({ buffer: 0, byteOffset: bin.byteLength, byteLength: array.byteLength }) -
    1;
  binary.push(Buffer.from(array.buffer, array.byteOffset, array.byteLength));
  const pad = (4 - (array.byteLength % 4)) % 4;
  binary.push(Buffer.alloc(pad));
  bin.byteLength += array.byteLength + pad;
  const def = {
    bufferView,
    componentType: array instanceof Uint16Array ? 5123 : 5126,
    count: array.length / width,
    type: ['', 'SCALAR', '', 'VEC3', 'VEC4'][width],
  };
  if (bounds) {
    def.min = Array(width).fill(Infinity);
    def.max = Array(width).fill(-Infinity);
    array.forEach((value, i) => {
      def.min[i % width] = Math.min(def.min[i % width], value);
      def.max[i % width] = Math.max(def.max[i % width], value);
    });
  }
  return gltf.accessors.push(def) - 1;
}
function primitive(geometry) {
  return {
    attributes: {
      POSITION: data(geometry.attributes.position.array, 3, true),
      NORMAL: data(geometry.attributes.normal.array, 3),
    },
    indices: data(geometry.index.array, 1),
  };
}
const shapes = {
  ball: primitive(new SphereGeometry(1, 16, 10)),
  tube: primitive(new CylinderGeometry(1, 1, 2, 12)),
  box: primitive(new BoxGeometry(2, 2, 2)),
};
function paint(name, hex, glow = 0) {
  const color = new Color(hex).toArray();
  return (
    gltf.materials.push({
      name,
      pbrMetallicRoughness: {
        baseColorFactor: [...color, 1],
        metallicFactor: 0,
        roughnessFactor: 0.65,
      },
      emissiveFactor: color.map((v) => v * glow),
    }) - 1
  );
}
const gold = paint('Citron', 0xffbc16),
  orange = paint('Tangerine', 0xfe6c14),
  ink = paint('Rubber', 0x192b47),
  glass = paint('Blue glass', 0x0e4461),
  silver = paint('Porcelain', 0xffefd4),
  aqua = paint('Glow', 0x81fffb, 0.8),
  red = paint('Signal', 0xff4354),
  teal = paint('Oxygen', 0x0a9eae);
function rotation(x = 0, y = 0, z = 0) {
  return new Quaternion().setFromEuler(new Euler(x, y, z)).toArray();
}
function node(parent, name, x = 0, y = 0, z = 0) {
  const index = gltf.nodes.push({ name, translation: [x, y, z] }) - 1;
  if (parent !== null) (gltf.nodes[parent].children ??= []).push(index);
  return index;
}
const meshes = new Map();
function part(parent, shape, material, x, y, z, w, h, d, angle = 0) {
  const key = shape + material;
  if (!meshes.has(key))
    meshes.set(key, gltf.meshes.push({ primitives: [{ ...shapes[shape], material }] }) - 1);
  const part = node(parent, 'Part' + gltf.nodes.length, x, y, z);
  Object.assign(gltf.nodes[part], {
    mesh: meshes.get(key),
    scale: [w, h, d],
    rotation: rotation(angle),
  });
}
const body = node(null, 'Suit', 0, 0.37, 0);
part(body, 'ball', orange, 0, 0.2, 0, 0.265, 0.29, 0.21);
part(body, 'tube', ink, 0, 0.1, 0, 0.265, 0.05, 0.218);
part(body, 'box', silver, 0, 0.1, 0.216, 0.07, 0.045, 0.018);
part(body, 'tube', ink, 0, 0.36, 0, 0.28, 0.065, 0.255);
part(body, 'tube', silver, 0, 0.398, 0, 0.285, 0.025, 0.26);
const helmet = node(body, 'Helmet', 0, 0.696, 0);
part(helmet, 'ball', gold, 0, 0, 0, 0.42, 0.377, 0.38);
// Visor leans back so both eyes read clearly from the high gameplay camera.
const mask = node(helmet, 'Mask');
gltf.nodes[mask].rotation = rotation(-0.43);
part(mask, 'ball', ink, 0, 0, 0.221, 0.39, 0.279, 0.21);
part(mask, 'ball', glass, 0, 0, 0.28, 0.349, 0.232, 0.181);
part(mask, 'ball', silver, -0.153, 0.145, 0.395, 0.078, 0.022, 0.025);
part(helmet, 'box', ink, 0, 0.337, 0.11, 0.099, 0.051, 0.068);
part(helmet, 'box', aqua, 0, 0.347, 0.179, 0.064, 0.029, 0.008);
const limbs = [];
for (const side of [-1, 1]) {
  const suffix = side < 0 ? 'Left' : 'Right';
  part(mask, 'ball', aqua, side * 0.128, -0.008, 0.45, 0.034, 0.086, 0.022);
  part(helmet, 'ball', orange, side * 0.385, 0, 0, 0.082, 0.141, 0.142);
  part(helmet, 'ball', silver, side * 0.431, 0, 0, 0.045, 0.089, 0.089);
  part(body, 'ball', teal, side * 0.123, 0.225, -0.238, 0.105, 0.283, 0.113);
  part(body, 'tube', silver, side * 0.123, 0.22, -0.237, 0.11, 0.035, 0.118);
  part(body, 'tube', gold, side * 0.123, 0.471, -0.237, 0.068, 0.043, 0.063);
  const arm = node(body, 'Arm' + suffix, side * 0.278, 0.298, 0);
  part(arm, 'ball', orange, side * 0.032, -0.06, 0, 0.102, 0.154, 0.106);
  part(arm, 'tube', silver, side * 0.045, -0.152, 0, 0.099, 0.032, 0.102);
  part(arm, 'ball', ink, side * 0.049, -0.23, 0.028, 0.112, 0.113, 0.121);
  const leg = node(body, 'Hip' + suffix, side * 0.135, 0.023, 0);
  part(leg, 'ball', ink, 0, -0.098, 0, 0.101, 0.155, 0.104);
  const knee = node(leg, 'Knee' + suffix, 0, -0.176, 0);
  part(knee, 'tube', gold, 0, -0.032, 0, 0.114, 0.062, 0.114);
  part(knee, 'ball', ink, 0, -0.119, 0.043, 0.129, 0.098, 0.171);
  part(knee, 'ball', orange, 0, -0.126, 0.119, 0.116, 0.063, 0.11);
  limbs.push({ side, arm, leg, knee });
}
part(body, 'box', ink, 0, 0.203, -0.349, 0.082, 0.148, 0.037);
part(body, 'box', aqua, 0, 0.241, -0.392, 0.043, 0.068, 0.015);
part(body, 'box', red, 0, 0.132, -0.392, 0.042, 0.018, 0.015);

function animation(name, seconds, pose) {
  const clip = { name, channels: [], samplers: [] };
  const sequence = Array.from({ length: 13 }, (_, i) => i / 12);
  const time = data(new Float32Array(sequence.map((t) => seconds * t)), 1, true);
  const track = (target, path, values) => {
    const sampler =
      clip.samplers.push({
        input: time,
        output: data(new Float32Array(values.flat()), values[0].length),
      }) - 1;
    clip.channels.push({ sampler, target: { node: target, path } });
  };
  const frames = sequence.map((t) => pose(Math.sin(t * Math.PI * 2), Math.cos(t * Math.PI * 2)));
  track(
    body,
    'translation',
    frames.map((f) => [0, 0.37 + f.lift, 0]),
  );
  track(
    helmet,
    'rotation',
    frames.map((f) => rotation(f.nod, f.turn)),
  );
  for (const { side, arm, leg, knee } of limbs) {
    track(
      leg,
      'rotation',
      frames.map((f) => rotation(side * f.stride)),
    );
    track(
      knee,
      'rotation',
      frames.map((f) => rotation(Math.max(0, side * f.bend))),
    );
    track(
      arm,
      'rotation',
      frames.map((f) => rotation(-side * f.swing, 0, side * f.reach)),
    );
  }
  gltf.animations.push(clip);
}
animation('Idle', 2.4, (s, c) => ({
  lift: 0.01 + 0.01 * c,
  nod: 0.036 * c,
  turn: 0.16 * s,
  stride: 0,
  bend: 0,
  swing: 0.045 * s,
  reach: 0.11 + 0.03 * c,
}));
animation('Walk', 0.6, (s, c) => ({
  lift: 0.04 * c * c,
  nod: 0.08 * s * s,
  turn: 0.08 * s,
  stride: 0.69 * s,
  bend: 0.66 * c,
  swing: 0.72 * s,
  reach: 0.21,
}));
animation('Celebrate', 0.78, (s, c) => ({
  lift: 0.122 * (1 - c),
  nod: -0.12,
  turn: 0.17 * s,
  stride: 0.27 * s,
  bend: 0,
  swing: 0.21 * s,
  reach: 1.88 - 0.6 * c,
}));

const json = Buffer.from(JSON.stringify(gltf));
const jsonChunk = Buffer.concat([json, Buffer.alloc((4 - (json.length % 4)) % 4, 32)]);
const bin = Buffer.concat(binary);
const words = (...values) => {
  const buffer = Buffer.alloc(values.length * 4);
  values.forEach((n, i) => buffer.writeUInt32LE(n, 4 * i));
  return buffer;
};
const bytes = Buffer.concat([
  words(0x46546c67, 2, 28 + jsonChunk.length + bin.length, jsonChunk.length, 0x4e4f534a),
  jsonChunk,
  words(bin.length, 0x004e4942),
  bin,
]);
writeFileSync(new URL('./diver.glb', import.meta.url), bytes);
console.log('diver.glb', bytes.length, 'bytes');
