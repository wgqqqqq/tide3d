// Authoring only. The Rust executable never loads JS or a browser.
import { homedir } from 'node:os';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { writeFileSync } from 'node:fs';
const root = process.argv[2] || resolve(homedir(), 'workspace/three.js');
const T = await import(pathToFileURL(resolve(root, 'src/Three.js')));
const scene = new T.Scene();
const box = new T.BoxGeometry();
const palette = new Map();
function group(parent, x, y, z, yaw = 0) {
  const g = new T.Group();
  g.position.set(x, y, z);
  g.rotation.y = yaw;
  parent.add(g);
  return g;
}
function block(g, x, y, z, w, h, d, color) {
  if (!palette.has(color)) palette.set(color, new T.MeshStandardMaterial({ color }));
  const mesh = new T.Mesh(box, palette.get(color));
  mesh.position.set(x, y, z);
  mesh.scale.set(w, h, d);
  g.add(mesh);
  return mesh;
}
let seed = 108;
function rnd() {
  seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
  return seed / 4294967296;
}
const pick = (a) => a[Math.floor(rnd() * a.length)];
const cream = 0xfff2d3,
  red = 0xfb4b32,
  ink = 0x203450,
  gold = 0xffbf45,
  wood = 0xbb6237;
const rocks = [0x53597a, 0x696b84, 0x818192, 0x535775, 0x606482];
const grass = [0x9cc745, 0xafd34b, 0x83b640, 0xb2d652];
const base = group(scene, 0, 0, 0);
block(base, 0, -0.4, 0, 120, 0.8, 120, 0x20b7c4);
for (let i = 0; i < 510; i++) {
  const x = rnd() * 32 - 16,
    z = rnd() * 36 - 20;
  block(
    base,
    x,
    0.006 + rnd() * 0.01,
    z,
    0.18 + rnd() * 1.3,
    0.012,
    0.04 + rnd() * 0.13,
    pick([0x3ed7ce, 0x8ae6da, 0x259fb5, 0x2fcac6, 0x37c1c5, 0xd4fff0]),
  );
}
// Nested groups on a terraced island.
const land = group(scene, -0.75, 0, -0.85, -0.13);
for (let i = -6; i <= 6; i++)
  for (let j = -5; j <= 5; j++) {
    const x = i * 0.78,
      z = j * 0.78,
      r = Math.hypot(i / 5.6, j / 4.2) + rnd() * 0.14;
    if (r > 1.25) continue;
    const h =
      r < 0.88
        ? 1.92
        : r < 1.02
          ? 1.42 + rnd() * 0.31
          : r < 1.12
            ? 0.53 + rnd() * 0.62
            : 0.06 + rnd() * 0.28;
    block(land, x, h / 2 - 0.1, z, 0.781, h + 0.2, 0.781, pick(rocks));
    if (h >= 1.42) block(land, x, h + 0.07, z, 0.783, 0.14, 0.783, pick(grass));
    if (r > 1.05)
      block(
        land,
        x,
        0.023 + rnd() * 0.008,
        z,
        1 + rnd() * 0.58,
        0.017,
        1 + rnd() * 0.32,
        pick([0xdbfff1, 0x9bf6df, 0x5ce8d1]),
      );
  }
const light = group(land, -1.1, 2.06, 0.06, 0.18);
light.name = 'Lighthouse';
for (const [y, h, w, c] of [
  [0.14, 0.28, 2.02, ink],
  [0.41, 0.26, 1.84, cream],
  [1, 0.92, 1.69, cream],
  [1.91, 0.9, 1.55, red],
  [2.8, 0.88, 1.43, cream],
  [3.65, 0.82, 1.32, red],
  [4.38, 0.64, 1.22, cream],
  [4.79, 0.18, 1.94, ink],
  [4.94, 0.12, 1.29, red],
  [5.4, 0.8, 0.99, 0xffd261],
  [5.88, 0.16, 1.54, ink],
  [6.04, 0.18, 1.35, red],
  [6.22, 0.19, 0.98, red],
  [6.4, 0.18, 0.62, red],
  [6.69, 0.54, 0.09, ink],
]) {
  block(light, 0, y, 0, w, h, w, c);
}
for (const side of [-1, 1])
  for (const end of [-1, 1]) {
    block(light, 0.51 * side, 5.4, 0.51 * end, 0.085, 0.8, 0.085, ink);
    block(light, 0.89 * side, 5.08, 0.89 * end, 0.045, 0.4, 0.045, ink);
  }
for (const side of [-1, 1]) {
  block(light, 0, 5.28, 0.89 * side, 1.83, 0.055, 0.055, ink);
  block(light, 0.89 * side, 5.28, 0, 0.055, 0.055, 1.83, ink);
}
block(light, 0, 0.86, 0.853, 0.53, 1.18, 0.05, ink);
for (const [y, r] of [
  [2.8, 0.724],
  [4.38, 0.619],
]) {
  block(light, 0, y, r, 0.24, 0.4, 0.035, ink);
  block(light, r, y, 0, 0.035, 0.4, 0.24, ink);
}
block(light, 0.31, 6.83, 0, 0.58, 0.27, 0.045, red);
function pine(x, z, h) {
  const tree = group(land, x, 2.06, z, rnd() * 1.2);
  tree.scale.setScalar(h);
  block(tree, 0, 0.27, 0, 0.14, 0.54, 0.14, wood);
  for (let i = 0; i < 4; i++)
    block(
      tree,
      0,
      0.52 + i * 0.31,
      0,
      0.93 - i * 0.18,
      0.45,
      0.93 - i * 0.18,
      [0x0d6753, 0x11855c, 0x1d9960, 0x56ba5c][i],
    );
}
for (const a of [
  [-2.8, -0.7, 1.5],
  [-2.7, 0.68, 1],
  [-2.1, 1.21, 0.65],
  [-1.5, -1.51, 1.22],
  [0, -1.76, 1.55],
  [0.8, -1.45, 1.14],
  [2, -1.4, 1.27],
  [2.92, -0.58, 0.9],
  [3.04, 0.49, 0.55],
  [0.65, 1.62, 0.55],
])
  pine(...a);
const hut = group(land, 1.66, 2.06, 0.11, 0.12);
block(hut, 0, 0.51, 0, 1.64, 1.02, 1.34, gold);
for (let i = 0; i < 5; i++) block(hut, 0, 1.07 + i * 0.125, 0, 1.94, 0.15, 1.78 - i * 0.36, red);
block(hut, -0.53, 1.59, -0.2, 0.22, 0.67, 0.25, ink);
block(hut, 0.32, 0.37, 0.68, 0.43, 0.77, 0.04, ink);
block(hut, -0.38, 0.58, 0.68, 0.46, 0.42, 0.04, cream);
block(hut, -0.38, 0.58, 0.71, 0.34, 0.33, 0.04, ink);
for (let i = 0; i < 8; i++)
  block(land, -0.14, 2.055 - 0.24 * i, 2.66 + 0.34 * i, 0.88, 0.25, 0.35, 0xc3a68a);
for (let i = 0; i < 8; i++) block(land, -0.14, 0.35, 5.32 + 0.27 * i, 1.2, 0.16, 0.245, 0xe59550);
for (const x of [-0.7, 0.42])
  for (const z of [5.42, 7.12]) block(land, x, 0.31, z, 0.14, 0.72, 0.14, wood);
const boat = group(scene, 6.05, 0.03, 2.6, 0.15);
boat.name = 'Sailboat';
block(boat, 0, 0.18, 0, 2.14, 0.36, 0.81, ink);
block(boat, 0, 0.39, 0, 2.39, 0.13, 0.91, red);
block(boat, 0, 0.48, 0, 2.14, 0.076, 0.76, cream);
block(boat, -0.11, 1.7, 0, 0.058, 2.58, 0.058, wood);
for (let i = 0; i < 9; i++) {
  const w = 1.09 - i * 0.115;
  block(boat, -0.16 - w / 2, 0.8 + i * 0.24, 0, w, 0.242, 0.067, cream);
  if (i < 7) block(boat, -0.045 + w * 0.49, 0.8 + i * 0.24, 0, w * 0.98, 0.242, 0.067, gold);
}
block(boat, -0.34, 2.93, 0, 0.46, 0.22, 0.08, red);
for (let i = 0; i < 26; i++)
  block(
    boat,
    rnd() * 2 - 1.2,
    0.009 + i * 0.0004,
    (i % 2 ? 1 : -1) * (0.5 + rnd() * 0.23),
    0.06 + rnd() * 0.5,
    0.018,
    0.09,
    0xeafff7,
  );
for (const [x, z] of [
  [5, -4.5],
  [-6, 3.5],
  [6.2, -3.88],
  [-5.46, 4.1],
  [2, 6.6],
  [-6.9, -4.4],
]) {
  block(scene, x, 0.025, z, 1.24, 0.02, 1.03, 0xcbffec);
  block(scene, x, 0.17, z, 0.6 + rnd() * 0.4, 0.35 + rnd() * 0.55, 0.66, pick(rocks));
}
for (const [x, y, z] of [
  [2.7, 5.65, -1.8],
  [4.4, 5.1, -0.97],
  [3.4, 6.25, -2.9],
  [-5.94, 3.62, 1.27],
]) {
  const bird = group(scene, x, y, z, 0.49);
  for (const s of [-1, 1])
    block(bird, s * 0.19, 0.11, 0, 0.44, 0.075, 0.13, cream).rotation.z = s * 0.43;
  block(bird, 0, 0, 0, 0.17, 0.11, 0.28, ink);
}
scene.updateMatrixWorld(true);
const ref = [];
scene.traverseVisible((n) => {
  if (n.isMesh) ref.push(n.matrixWorld.toArray());
});
const output = process.argv[3] || 'examples/data/scene.json';
// Normalize generated UUIDs so repeated exports produce identical fixtures.
const ids = new Map();
const json = JSON.stringify(scene.toJSON(), (_, value) => {
  if (typeof value !== 'string' || !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(value))
    return value;
  if (!ids.has(value))
    ids.set(value, '00000000-0000-4000-8000-' + (ids.size + 1).toString(16).padStart(12, '0'));
  return ids.get(value);
});
writeFileSync(output, json);
writeFileSync(output + '.world', JSON.stringify(ref));
console.log('three.js', T.REVISION, ref.length, 'meshes,', palette.size, 'materials');
