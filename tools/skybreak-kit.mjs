// Offline GLB authoring for the Skybreak level. Export one root per prop.
// No game runtime or network access is needed to assemble the file.
import { writeFileSync } from 'node:fs';
import * as T from '../target/tide3d-three/three.core.js';
const gltf = {
  asset: { version: '2.0', generator: 'Tide3D • Skybreak' },
  scene: 0,
  scenes: [{ nodes: [] }],
  nodes: [],
  meshes: [],
  materials: [],
  accessors: [],
  bufferViews: [],
  buffers: [],
};
const chunks = [];
let offset = 0;
function stream(array, dimension) {
  const bytes = Buffer.from(array.buffer, array.byteOffset, array.byteLength);
  const bufferView =
    gltf.bufferViews.push({ buffer: 0, byteOffset: offset, byteLength: bytes.length }) - 1;
  const pad = (4 - (bytes.length % 4)) % 4;
  chunks.push(bytes, Buffer.alloc(pad));
  offset += bytes.length + pad;
  const accessor = {
    bufferView,
    componentType: array instanceof Float32Array ? 5126 : 5123,
    count: array.length / dimension,
    type: dimension === 3 ? 'VEC3' : 'SCALAR',
  };
  if (dimension === 3) {
    const box = new T.Box3().setFromArray(array);
    accessor.min = box.min.toArray();
    accessor.max = box.max.toArray();
  }
  return gltf.accessors.push(accessor) - 1;
}
const finish = (name, hex, metallicFactor = 0.3, roughnessFactor = 0.48, glow = 0) => {
  const rgb = new T.Color(hex).toArray();
  return (
    gltf.materials.push({
      name,
      pbrMetallicRoughness: { baseColorFactor: [...rgb, 1], metallicFactor, roughnessFactor },
      emissiveFactor: rgb.map((x) => glow * x),
    }) - 1
  );
};
const hull = finish('Carbon', 0x191c35, 0.75),
  steel = finish('Alloy', 0x546182, 0.85),
  fire = finish('Vermilion', 0xee3934, 0.28),
  sun = finish('Amber', 0xffac25, 0.53),
  white = finish('Enamel', 0xffecd4),
  eye = finish('Plasma', 0xff5323, 0, 0.4, 0.75),
  lens = finish('Reactor', 0xffed84, 0, 0.3, 0.9),
  ice = finish('Flux', 0x37fff5, 0, 0.28, 0.8);
const cube = new T.BoxGeometry(),
  orb = new T.SphereGeometry(1, 18, 12),
  ring = new T.TorusGeometry(1, 0.084, 8, 32),
  fan = new T.CylinderGeometry(0.8, 1, 1, 10),
  gem = new T.OctahedronGeometry();
const buffers = new Map(),
  meshes = new Map();
function prop(name) {
  const id = gltf.nodes.length;
  gltf.scenes[0].nodes.push(id);
  const children = [];
  gltf.nodes.push({ name, children });
  return (geo, material, x, y, z, w, h = w, d = w, rz = 0, rx = 0, part) => {
    if (!buffers.has(geo)) {
      const attributes = {
        POSITION: stream(geo.attributes.position.array, 3),
        NORMAL: stream(geo.attributes.normal.array, 3),
      };
      const indices = geo.index ? stream(geo.index.array, 1) : undefined;
      buffers.set(geo, { attributes, indices });
    }
    const key = geo.id + '-' + material;
    if (!meshes.has(key))
      meshes.set(key, gltf.meshes.push({ primitives: [{ ...buffers.get(geo), material }] }) - 1);
    children.push(gltf.nodes.length);
    gltf.nodes.push({
      name: part,
      mesh: meshes.get(key),
      translation: [x, y, z],
      scale: [w, h, d],
      rotation: new T.Quaternion().setFromEuler(new T.Euler(rx, 0, rz)).toArray(),
    });
  };
}

function sentry(boss) {
  const p = prop(boss ? 'Archon' : 'Wasp');
  p(orb, hull, 0, 0, 0, 0.58, 0.55, 0.53);
  p(fan, steel, 0, 0, 0.19, 0.51, 0.3, 0.51, 0, Math.PI / 2);
  p(orb, hull, 0, 0, 0.41, 0.425, 0.415, 0.17);
  p(ring, boss ? sun : eye, 0, 0, 0.48, 0.408);
  p(orb, eye, 0, 0, 0.564, 0.272, 0.268, 0.086);
  p(orb, lens, 0, 0, 0.64, 0.176, 0.176, 0.04, 0, 0, 'Iris' + (boss ? 'A' : 'B'));
  for (const s of [-1, 1]) {
    p(cube, fire, 0.34 * s, 0.35, 0.32, 0.69, 0.2, 0.34, 0.41 * s);
    p(cube, sun, 0.35 * s, 0.25, 0.49, 0.52, 0.042, 0.05, 0.41 * s);
    p(cube, steel, 0.67 * s, 0, 0, 0.66, 0.2, 0.3);
    p(fan, hull, 0.855 * s, -0.06, 0.02, 0.252, 0.68, 0.25, -s * 0.23);
    p(fan, fire, 0.92 * s, 0.19, 0, 0.32, 0.36, 0.32, -s * 0.23);
    p(fan, sun, 0.96 * s, 0.32, 0, 0.33, 0.08, 0.33, -s * 0.23);
    p(fan, eye, 0.75 * s, -0.45, 0.02, 0.16, 0.205, 0.16, -s * 0.23);
    p(gem, lens, 0.71 * s, -0.536, 0, 0.095, 0.26, 0.095, -s * 0.23);
    p(cube, white, 0.91 * s, 0.42, 0, 0.24, 0.32, 0.24, -s * 0.23);
    p(cube, boss ? sun : fire, 1.22 * s, 0.24, 0, 0.88, 0.2, 0.3, 0.29 * s);
    p(cube, hull, 1.324 * s, 0.124, 0, 0.55, 0.075, 0.276, 0.29 * s);
    if (boss) {
      // Armoured crown, wing stacked weapons and twin vents.
      p(cube, sun, 0.34 * s, 0.73, -0.08, 0.2, 0.68, 0.28, -s * 0.61);
      p(cube, fire, 1.33 * s, -0.29, 0.04, 0.75, 0.23, 0.52, s * -0.36);
      for (let i = 0; i < 2; i++) {
        p(fan, hull, s * (1.07 + i * 0.24), -0.285, 0.36, 0.112, 0.51, 0.112, 0, Math.PI / 2);
        p(orb, lens, s * (1.07 + i * 0.24), -0.285, 0.63, 0.069);
      }
      p(cube, white, 1.54 * s, 0.51, 0.03, 0.27, 0.69, 0.31, -0.39 * s);
      p(gem, eye, 1.69 * s, 0.84, 0.02, 0.09, 0.33, 0.09, -0.39 * s);
    }
  }
  if (boss) {
    p(ring, sun, 0, 0.15, -0.33, 1.27, 1.27, 0.58);
    p(gem, lens, 0, 0.83, 0, 0.19, 0.52, 0.19);
  }
}
sentry(false);
sentry(true);
const b = prop('Beacon');
b(fan, hull, 0, 0.36, 0, 0.35, 0.72, 0.35);
b(fan, sun, 0, 0.75, 0, 0.29, 0.16, 0.29);
b(cube, steel, 0, 1.54, 0, 0.15, 1.6, 0.16);
b(cube, fire, 0, 1.66, 0, 0.44, 1.28, 0.15);
b(cube, white, 0, 2.13, 0, 0.47, 0.075, 0.17);
b(fan, sun, 0, 2.36, 0, 0.33, 0.15, 0.33);
b(gem, ice, 0, 2.8, 0, 0.18, 0.44, 0.18);
const altar = prop('Seal');
altar(gem, sun, 0, 0, 0, 0.31, 0.54, 0.31);
altar(ring, ice, 0, 0, 0, 0.64, 0.64, 0.42);
for (const sign of [-1, 1]) altar(gem, lens, 0.62 * sign, 0, 0, 0.1, 0.23, 0.1);
const bastion = prop('Buttress');
bastion(cube, hull, 0, 0, 0, 1, 1, 1);
bastion(cube, steel, 0, 0.34, 0, 1.02, 0.28, 1.02);
bastion(cube, sun, 0, 0.22, 0, 1.04, 0.06, 1.04);
for (const x of [-0.37, 0.37]) bastion(cube, ice, x, -0.13, 0.51, 0.05, 0.42, 0.02);
gltf.buffers = [{ byteLength: offset }];
const metadata = Buffer.from(JSON.stringify(gltf));
const json = Buffer.concat([metadata, Buffer.alloc((4 - (metadata.length % 4)) % 4, 32)]);
const head = Buffer.alloc(20),
  body = Buffer.alloc(8);
head.write('glTF');
head.writeUInt32LE(2, 4);
head.writeUInt32LE(28 + json.length + offset, 8);
head.writeUInt32LE(json.length, 12);
head.write('JSON', 16);
body.writeUInt32LE(offset);
body.write('BIN', 4);
writeFileSync('examples/skybreak/kit.glb', Buffer.concat([head, json, body, ...chunks]));
console.log(gltf.scenes[0].nodes.length, 'templates', gltf.meshes.length, 'mesh/material pairs');
