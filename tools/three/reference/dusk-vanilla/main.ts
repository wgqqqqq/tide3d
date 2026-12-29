import * as T from 'three';

const renderer = new T.WebGLRenderer({ antialias: true });
renderer.toneMapping = T.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1;
renderer.setPixelRatio(1);
const scene = new T.Scene();
const camera = new T.PerspectiveCamera(62, 1.6, 0.04, 90);
camera.position.set(0, 1.65, 6);
const root = document.createElement('div');
document.body.style.cssText =
  'margin:0;background:#080a12;display:grid;place-items:center;height:100vh;overflow:hidden';
root.style.cssText = 'position:relative;font-family:Georgia,serif;color:#ffe8b3';
document.body.append(root);
root.append(renderer.domElement);
renderer.domElement.style.display = 'block';
function resize() {
  const h = Math.min(innerWidth / 1.6, innerHeight);
  renderer.setSize(h * 1.6, h);
  root.style.fontSize = h * 0.023 + 'px';
}
resize();
window.addEventListener('resize', resize);
function label(css: string) {
  const el = document.createElement('div');
  el.style.cssText =
    'position:absolute;text-align:center;letter-spacing:.16em;white-space:nowrap;text-shadow:0 1px 5px black,0 0 10px black;' +
    css;
  root.append(el);
  return el;
}
const hint = label('bottom:5%;left:50%;transform:translateX(-50%);font-size:.78em');
const status = label('left:3.5%;top:5%;font-size:.85em');
const banner = label('top:36%;width:100%;font-size:2em');

let seed = 173;
function rand() {
  seed = (seed * 16807) % 2147483647;
  return seed / 2147483647;
}
function paint(w: number, h: number, fn: (c: CanvasRenderingContext2D) => void) {
  const can = document.createElement('canvas');
  can.width = w;
  can.height = h;
  fn(can.getContext('2d')!);
  const map = new T.CanvasTexture(can);
  map.colorSpace = T.SRGBColorSpace;
  return map;
}
const skies = [false, true].map((n) =>
  paint(1600, 1000, (c) => {
    const grad = c.createLinearGradient(0, 0, 0, 660);
    const colors = n
      ? ['#030720', '#12265e', '#3763a1', '#976ca1']
      : ['#08184b', '#4161af', '#ac9cd2', '#ffbf8a'];
    colors.forEach((color, i) => grad.addColorStop([0, 0.45, 0.75, 1][i]!, color));
    c.fillStyle = grad;
    c.fillRect(0, 0, 1600, 1000);
    for (let i = 0; i < 500; i++) {
      c.fillStyle = 'rgba(255,245,224,' + rand() * 0.8 + ')';
      c.fillRect(rand() * 1600, rand() * 430, 2, 2);
    }
    c.fillStyle = '#fff6cd';
    c.shadowBlur = 52;
    c.shadowColor = '#fff6dd';
    c.beginPath();
    c.arc(1341, 331, 39, 0, Math.PI * 2);
    c.fill();
    c.shadowBlur = 0;
    for (let layer = 0; layer < 4; layer++) {
      c.fillStyle = ['#706fa3', '#4c537e', '#343b60', '#1c2139'][layer]!;
      c.beginPath();
      c.moveTo(0, 1000);
      for (let x = 0; x < 1660; x += 14)
        c.lineTo(
          x,
          494 +
            layer * 58 +
            40 * Math.sin(x * 0.015 + layer) +
            32 * rand() +
            28 * Math.cos(x * 0.035),
        );
      c.lineTo(1600, 1000);
      c.fill();
      if (layer === 1) {
        // A row of distant watchtowers in silhouette.
        for (const x of [254, 279, 1281, 1265, 1257, 515, 550, 988]) {
          const y = 417 + rand() * 90;
          c.fillRect(x - 6, y, 12, 230);
          c.fillRect(x - 8, y, 16, 8);
          c.beginPath();
          c.moveTo(x - 10, y);
          c.lineTo(x, y - 40);
          c.lineTo(x + 10, y);
          c.fill();
          c.fillStyle = '#ffd490';
          for (let dy = 0; dy < 3; dy++) c.fillRect(x - 1, y + 14 + dy * 11, 2, 4);
          c.fillStyle = '#4c537e';
        }
      }
    }
    c.lineWidth = 1.3;
    c.strokeStyle = '#302346';
    for (let i = 0; i < 8; i++) {
      const x = 245 + rand() * 78,
        y = 330 + rand() * 32;
      c.beginPath();
      c.moveTo(x - 7, y - 2);
      c.quadraticCurveTo(x - 2, y - 3, x, y + 1);
      c.quadraticCurveTo(x + 2, y - 3, x + 6, y - 2);
      c.stroke();
    }
  }),
);
const hemi = new T.HemisphereLight(0x85adff, 0xd58478, 1.43);
const sun = new T.DirectionalLight(0xffdab3, 2.1);
sun.position.set(7, 4, 3);
scene.add(hemi, sun);
scene.fog = new T.FogExp2(0x6c6998, 0.033);
function lightMode(n: boolean) {
  scene.background = skies[+n]!;
  hemi.color.set(n ? 0x718bff : 0x85adff);
  hemi.groundColor.set(n ? 0x5e4884 : 0xb77f95);
  sun.color.set(n ? 0x8caaff : 0xffdab3);
  sun.intensity = n ? 1.1 : 2.1;
}
lightMode(false);
const stoneMap = paint(256, 256, (c) => {
  c.fillStyle = '#dbdbdb';
  c.fillRect(0, 0, 256, 256);
  for (let i = 0; i < 27000; i++) {
    const size = 1 + Math.pow(rand(), 12) * 12;
    c.fillStyle = rand() < 0.5 ? 'rgba(70,60,58,.06)' : 'rgba(255,255,255,.13)';
    c.fillRect(rand() * 256, rand() * 256, size, size * 0.6);
  }
  for (let i = 0; i < 16; i++) {
    c.lineWidth = 1;
    c.strokeStyle = 'rgba(10,8,9,' + 0.46 / (1 + i * 0.9) + ')';
    c.strokeRect(i + 0.5, i + 0.5, 255 - i * 2, 255 - i * 2);
  }
  c.strokeStyle = '#faf8ed';
  c.beginPath();
  c.moveTo(3, 252);
  c.lineTo(3, 3);
  c.lineTo(252, 3);
  c.stroke();
});
const tileMap = paint(512, 512, (c) => {
  const d = c.createImageData(512, 512);
  const random = Array.from({ length: 512 * 512 }, () => rand());
  function noise(x: number, y: number) {
    const u = x % 1,
      v = y % 1;
    const i = Math.floor(x) + Math.floor(y) * 512;
    return (
      (1 - v) * ((1 - u) * random[i]! + u * random[i + 1]!) +
      v * ((1 - u) * random[i + 512]! + u * random[i + 513]!)
    );
  }
  for (let y = 0; y < 512; y++)
    for (let x = 0; x < 512; x++) {
      const i = 4 * (x + y * 512);
      const a = noise(x * 0.01, y * 0.01),
        b = noise(x * 0.035, y * 0.035);
      const v = 2 * a + b * 0.7 + noise(x * 0.12, y * 0.12) * 0.18 + rand() * 0.044;
      const m = 181 + 19 * v + Math.pow(Math.cos(v * 6 + x * 0.012), 36) * 22 + rand() * 16;
      d.data[i] = m;
      d.data[i + 1] = m;
      d.data[i + 2] = m;
      d.data[i + 3] = 255;
    }
  c.putImageData(d, 0, 0);
  c.lineWidth = 4;
  c.strokeStyle = '#39373f';
  c.strokeRect(0, 0, 512, 512);
  c.strokeStyle = '#fdf8f4';
  c.lineWidth = 2;
  c.beginPath();
  c.moveTo(3, 509);
  c.lineTo(3, 3);
  c.lineTo(509, 3);
  c.stroke();
});
const tile = new T.MeshStandardMaterial({
  map: tileMap,
  bumpMap: tileMap,
  bumpScale: 0.075,
  roughness: 0.35,
});
const stone = new T.MeshStandardMaterial({
  map: stoneMap,
  bumpMap: stoneMap,
  bumpScale: 0.12,
  roughness: 0.75,
});
const brass = new T.MeshStandardMaterial({ metalness: 0.52, roughness: 0.32, emissive: 0x391700 });
const iron = new T.MeshStandardMaterial({ metalness: 0.84, roughness: 0.52, emissive: 0x110800 });
const hot = new T.MeshStandardMaterial({ emissive: 0xff8412, emissiveIntensity: 3.6 });
const shine = new T.MeshStandardMaterial({ emissive: 0xffaa18, emissiveIntensity: 2 });
const cube = new T.BoxGeometry();
const pillar = new T.CylinderGeometry(0.5, 0.5, 1, 12);
const PI = Math.PI;
const temp = new T.Object3D();
const batches = new Map<T.BufferGeometry, Map<T.Material, Array<[T.Matrix4, T.Color]>>>();
function block(
  x: number,
  y: number,
  z: number,
  w: number,
  h: number,
  d: number,
  color: number,
  mat = stone,
  rz = 0,
  geo: T.BufferGeometry = cube,
  ry = 0,
) {
  temp.position.set(x, y, z);
  temp.scale.set(w, h, d);
  temp.rotation.set(0, ry, rz);
  temp.updateMatrix();
  if (!batches.has(geo)) batches.set(geo, new Map());
  const group = batches.get(geo)!;
  if (!group.has(mat)) group.set(mat, []);
  group.get(mat)!.push([temp.matrix.clone(), new T.Color(color)]);
}
const gold = 0xffb844,
  slate = 0x3b3e58,
  trim = 0x918c96;
const rocks = [0x9593a2, 0x737687, 0x81889c, 0x9093a4, 0x727891];
const rock = () => rocks[Math.floor(rand() * rocks.length)]!;
for (let row = -23; row <= 12; row++) {
  for (let j = -3; j <= 3; j++) {
    block(j, -0.085, row * 0.8, 0.992, 0.17, 0.793, j === 0 ? 0x1d3e54 : rock(), tile);
  }
  for (const s of [-1, 1]) {
    block(s * 0.49, 0.002, row * 0.8, 0.012, 0.009, 0.79, gold, brass);
    block(s * 0.55, 0.002, row * 0.8, 0.032, 0.009, 0.79, gold, brass);
    block(s * 0.64, 0.002, row * 0.8, 0.012, 0.008, 0.79, gold, brass);
    block(s * 3.36, 0.16, row * 0.8, 0.65, 0.32, 0.793, slate);
  }
  if (row % 2 === 0) block(0, 0.004, row * 0.8, 0.13, 0.006, 0.13, gold, brass, 0, cube, PI / 4);
}
function arch(
  x: number,
  y: number,
  z: number,
  r: number,
  thick: number,
  depth: number,
  side = false,
  metal = false,
) {
  const count = metal ? 29 : 19;
  for (let i = 0; i < count; i++) {
    const a = PI * ((i + 0.5) / count - 0.5);
    const u = (r + thick / 2) * Math.sin(a);
    block(
      side ? x : x + u,
      y + (r + thick / 2) * Math.cos(a),
      side ? z - u : z,
      2 * (r + thick) * Math.tan(PI / 2 / count),
      thick,
      depth,
      metal ? gold : rock(),
      metal ? brass : stone,
      -a,
      cube,
      side ? PI / 2 : 0,
    );
  }
}
const glowmap = paint(128, 128, (c) => {
  const g = c.createRadialGradient(64, 64, 0, 64, 64, 64);
  g.addColorStop(0, '#fff');
  g.addColorStop(0.16, '#ffffff80');
  g.addColorStop(0.5, '#ffffff23');
  g.addColorStop(1, '#ffffff00');
  c.fillStyle = g;
  c.fillRect(0, 0, 128, 128);
});
function glow(x: number, y: number, z: number, size: number, color: number) {
  const sprite = new T.Sprite(
    new T.SpriteMaterial({
      map: glowmap,
      color,
      transparent: true,
      depthWrite: false,
      blending: T.AdditiveBlending,
    }),
  );
  sprite.position.set(x, y, z);
  sprite.scale.setScalar(size);
  scene.add(sprite);
  return sprite;
}
const fires: T.PointLight[] = [];
for (let z = 7; z >= -17; z -= 4) {
  arch(0, 3.26, z, 2.84, 0.5, 0.7);
  arch(0, 3.26, z, 2.79, 0.06, 0.72, false, true);
  for (let i = -5; i <= 5; i++) {
    const a = (PI * i) / 12;
    block(
      3.023 * Math.sin(a),
      3.26 + 3.023 * Math.cos(a),
      z + 0.355,
      0.123,
      0.123,
      0.07,
      gold,
      brass,
      PI / 4 - a,
    );
  }
  for (const s of [-1, 1]) {
    const x = s * 3.25;
    block(x, 1.76, z, 0.84, 3.52, 0.9, slate);
    // Inlaid trim along the inner corners of each pier.
    for (const side of [-1, 1]) {
      block(x - s * 0.5, 1.78, z + side * 0.48, 0.037, 2.08, 0.047, gold, brass);
      for (const y of [0.94, 2.63])
        block(x - s * 0.36, y, z + side * 0.38, 0.47, 0.055, 0.47, gold, brass, 0, pillar);
    }
    for (const side of [-1, 1])
      for (let i = 0; i < 4; i++)
        block(
          x - s * 0.35,
          0.89 + i * 0.55,
          z + side * 0.38,
          0.44,
          0.55,
          0.44,
          rock(),
          stone,
          0,
          pillar,
        );
    for (const [y, w, h] of [
      [0.27, 1.34, 0.54],
      [0.6, 1.15, 0.15],
      [0.73, 1, 0.12],
      [2.92, 1, 0.15],
      [3.12, 1.18, 0.26],
      [3.32, 1.38, 0.15],
    ] as const)
      block(x, y, z, w, h, w, trim);
    for (const y of [0.54, 0.79, 2.83, 3.24]) block(x, y, z, 1.13, 0.052, 1.13, gold, brass);
    if (z > -17) {
      arch(x, 3.2, z - 2, 1.48, 0.4, 0.83, true);
      arch(x - s * 0.398, 3.2, z - 2, 1.44, 0.065, 0.1, true, true);
      block(x, 5.23, z - 2, 0.79, 0.7, 4, slate);
      block(x, 0.85, z - 2, 0.58, 0.16, 4, trim);
      for (let i = 1; i < 8; i++)
        block(x, 0.48, z - i * 0.5, 0.21, 0.7, 0.21, trim, stone, 0, pillar);
    }
    const lx = s * 2.39;
    block(s * 2.59, 1.68, z, 0.58, 0.12, 0.18, gold, brass);
    block(lx, 2.1, z, 0.265, 0.62, 0.265, 0xffcb73, hot, 0, pillar);
    for (const y of [1.78, 2.42]) {
      block(lx, y, z, 0.43, 0.094, 0.43, 0x382633, iron, 0, pillar);
      block(lx, y, z, 0.455, 0.025, 0.455, gold, brass, 0, pillar);
    }
    for (const dx of [-0.132, 0.132]) {
      block(lx + dx, 2.1, z + 0.105, 0.031, 0.61, 0.032, 0x291e21, iron);
      block(lx + dx * 0.48, 2.1, z + 0.152, 0.021, 0.348, 0.021, 0x602e18, iron, dx * 2.8);
      block(lx + dx * 0.48, 2.1, z + 0.152, 0.021, 0.348, 0.021, 0x602e18, iron, -dx * 2.8);
    }
    block(lx, 2.1, z + 0.16, 0.087, 0.087, 0.032, 0x291e21, iron, PI / 4);
    block(lx, 2.1, z + 0.185, 0.047, 0.047, 0.032, 0xffc54b, shine, PI / 4);
    for (const dir of [-1, 1]) {
      block(lx, 2.1 + dir * 0.4, z, 0.29, 0.071, 0.29, 0x543121, iron, 0, pillar);
      block(lx, 2.1 + dir * 0.46, z, 0.176, 0.075, 0.176, gold, brass, 0, pillar);
      block(lx, 2.1 + dir * 0.55, z, 0.126, 0.126, 0.126, gold, brass, PI / 4);
    }
    glow(lx, 2.1, z + 0.23, 2.25, 0xff7820);
    if (z === 3 || z === -5) {
      const fire = new T.PointLight(0xff8129, 18, 6);
      fire.position.set(lx * 0.82, 2.14, z + 0.29);
      scene.add(fire);
      fires.push(fire);
    }
  }
}
for (let i = -9; i <= 9; i++) {
  const a = (i * PI) / 19;
  block(3.33 * Math.sin(a), 3.26 + 3.33 * Math.cos(a), -5, 0.62, 0.27, 27, 0x3a344f, stone, -a);
}
for (const s of [-1, 1]) {
  block(s * 2.61, 2.3, -9, 2, 4.6, 0.73, slate);
  block(s * 1.74, 1.94, -9, 0.22, 3.88, 0.9, gold, brass);
  block(s * 1.91, 1.94, -9, 0.15, 3.88, 1, trim);
}
block(0, 5.35, -9, 5, 1.18, 0.7, slate);
arch(0, 3.04, -9, 1.64, 0.43, 1.03);
arch(0, 3.04, -9, 1.57, 0.1, 1.05, false, true);
// A floating sundial marks the far terrace.
for (let i = 0; i < 32; i++) {
  const a = (PI * i) / 16;
  block(
    1.39 * Math.sin(a),
    2.82 + 1.39 * Math.cos(a),
    -20,
    0.042,
    i % 4 === 0 ? 0.86 : 0.29,
    0.08,
    gold,
    shine,
    -a,
  );
}
for (const r of [0.46, 0.89, 1, 1.14]) {
  const wheel = new T.Mesh(new T.TorusGeometry(r, r === 0.89 ? 0.058 : 0.022, 8, 64), shine);
  wheel.position.set(0, 2.82, -20);
  scene.add(wheel);
}
const orb = new T.Mesh(new T.IcosahedronGeometry(0.375, 1), hot);
orb.position.set(0, 2.82, -20);
scene.add(orb);
glow(0, 2.82, -19.7, 6.7, 0xffbf54);
for (const s of [-1, 1]) {
  block(s * 1.97, 1.3, -17, 0.41, 2.6, 0.41, slate);
  for (const y of [0.3, 2.6]) block(s * 1.97, y, -17, 0.66, 0.16, 0.66, gold, brass);
  const jewel = new T.Mesh(new T.OctahedronGeometry(0.32), shine);
  jewel.position.set(s * 1.97, 3.14, -17);
  jewel.scale.y = 1.66;
  scene.add(jewel);
  glow(s * 1.97, 3.14, -16.87, 1.9, 0xff9221);
}
const gate = new T.Group();
scene.add(gate);
function part(
  parent: T.Object3D,
  geo: T.BufferGeometry,
  mat: T.Material,
  x: number,
  y: number,
  z: number,
  rz = 0,
) {
  const o = new T.Mesh(geo, mat);
  o.position.set(x, y, z);
  o.rotation.z = rz;
  parent.add(o);
}
const bronze = new T.MeshStandardMaterial({
  color: 0xbc6a29,
  metalness: 0.53,
  roughness: 0.38,
  map: stoneMap,
  emissive: 0x291100,
});
const dark = new T.MeshStandardMaterial({ color: 0x191529 });
const trimMat = new T.MeshStandardMaterial({ color: gold, metalness: 0.4, emissive: 0x633006 });
// The panels, rails and rays ride on the same moving door.
const panels = new T.InstancedMesh(new T.BoxGeometry(0.36, 4.8, 0.28), bronze, 9);
for (let i = -4; i <= 4; i++)
  panels.setMatrixAt(i + 4, new T.Matrix4().makeTranslation(i * 0.365, 2.4, -9));
const rays = new T.InstancedMesh(cube, trimMat, 28);
for (let i = 0; i < 24; i++) {
  const a = (i * PI) / 12;
  temp.position.set(1.065 * Math.sin(a), 1.82 + 1.065 * Math.cos(a), -8.82);
  temp.rotation.set(0, 0, -a);
  temp.scale.set(0.044, i % 2 ? 0.26 : 0.54, 0.056);
  temp.updateMatrix();
  rays.setMatrixAt(i, temp.matrix);
}
temp.rotation.set(0, 0, 0);
temp.scale.set(3.28, 0.084, 0.06);
const rails = [0.26, 0.45, 3.19, 3.38];
rails.forEach((y, i) => {
  temp.position.set(0, y, -8.84);
  temp.updateMatrix();
  rays.setMatrixAt(24 + i, temp.matrix);
});
gate.add(panels, rays);
for (const r of [0.63, 0.76])
  part(gate, new T.TorusGeometry(r, 0.045, 8, 48), shine, 0, 1.82, -8.74);
part(gate, new T.CircleGeometry(0.62, 48), trimMat, 0, 1.82, -8.78);
part(gate, new T.CircleGeometry(0.173, 32), dark, 0, 1.95, -8.76);
part(gate, new T.CylinderGeometry(0.073, 0.16, 0.41, 12), dark, 0, 1.69, -8.76);
const key = new T.Group();
scene.add(key);
part(key, new T.TorusGeometry(0.179, 0.047, 10, 32), shine, -0.316, 0, 0);
part(key, new T.BoxGeometry(0.626, 0.075, 0.075), shine, 0.164, 0, 0);
for (const x of [0.236, 0.411])
  part(key, new T.BoxGeometry(0.081, 0.186, 0.075), shine, x, -0.061, 0);
const motes = new T.Group();
const stars = new T.InstancedMesh(new T.OctahedronGeometry(0.018), shine, 36);
for (let i = 0; i < 36; i++) {
  const a = (i * PI) / 7;
  const r = 0.32 + rand() * 0.42;
  temp.position.set(Math.cos(a) * r, 0.27 + rand() * 1.52, Math.sin(a) * r);
  temp.rotation.set(0, 0, 0);
  temp.scale.set(0.6, 1.85, 0.6).multiplyScalar(rand() + 0.3);
  temp.updateMatrix();
  stars.setMatrixAt(i, temp.matrix);
}
motes.add(stars);
motes.position.z = 1;
scene.add(motes);
const halo = glow(0, 1.24, 0.98, 2.25, 0xffa922);
for (const r of [0.39, 0.47]) {
  const ring = new T.Mesh(new T.TorusGeometry(r, 0.013, 6, 48), shine);
  ring.rotation.x = PI / 2;
  ring.position.set(0, 0.025, 1);
  scene.add(ring);
}
for (const [geo, mats] of batches)
  for (const [mat, entries] of mats) {
    const batch = new T.InstancedMesh(geo, mat, entries.length);
    entries.forEach(([m, c], i) => {
      batch.setMatrixAt(i, m);
      batch.setColorAt(i, c);
    });
    scene.add(batch);
  }
batches.clear();

// The dial is visible from the key. A matching badge stays in view while
// standing on it, since the camera always looks straight down the hall.
const moonZ = -4;
const moonMap = paint(512, 512, (c) => {
  c.translate(256, 256);
  c.fillStyle = '#102045';
  c.fillRect(-256, -256, 512, 512);
  for (const r of [246, 231, 188]) {
    c.strokeStyle = r === 231 ? '#dda656' : '#b3edff';
    c.lineWidth = r === 246 ? 12 : 5;
    c.beginPath();
    c.arc(0, 0, r, 0, 2 * PI);
    c.stroke();
  }
  c.fillStyle = '#ffc871';
  for (let i = 0; i < 48; i++) {
    c.rotate(PI / 24);
    c.fillRect(-3, 198, 6, i % 3 === 0 ? 23 : 9);
  }
  c.fillStyle = '#b3edff';
  c.beginPath();
  c.arc(0, 0, 155, 0, 2 * PI);
  c.fill();
  c.fillStyle = '#102045';
  c.beginPath();
  c.arc(55, -38, 125, 0, 2 * PI);
  c.fill();
  c.fillStyle = '#ffeac8';
  c.beginPath();
  for (let i = 0; i < 8; i++) {
    const a = (i * PI) / 4,
      r = i % 2 === 0 ? 74 : 21;
    c.lineTo(53 + r * Math.cos(a), -37 + r * Math.sin(a));
  }
  c.fill();
});
moonMap.anisotropy = 4;
const moonMat = new T.MeshStandardMaterial({
  map: moonMap,
  emissiveMap: moonMap,
  emissive: 0x84ddff,
});
const moon = new T.Mesh(new T.CircleGeometry(1.23, 72), moonMat);
moon.rotation.x = -PI / 2;
moon.position.set(0, 0.018, moonZ);
scene.add(moon);
const moonGlow = glow(0, 0.15, moonZ, 3.4, 0x49dcff);
const badge = moonMap.image as HTMLCanvasElement;
badge.style.cssText = 'position:absolute;bottom:10%;left:46.5%;width:7%;border-radius:50%';
root.append(badge);

// Persist only the milestones. Every visit begins at the entrance.
const storageKey = 'dusk-arcade.p17';
let picked = false,
  charged = false,
  open = false,
  won = false,
  night = false;
try {
  const progress = JSON.parse(localStorage.getItem(storageKey) || '{}');
  picked = !!progress.picked;
  open = !!progress.open;
  won = !!progress.won;
  charged = open || !!progress.charged;
} catch {}
function save() {
  try {
    localStorage.setItem(storageKey, JSON.stringify({ picked, charged, open, won }));
  } catch {}
}
let tick = 0,
  lift = open ? 48 : 0;
const down = new Set<string>(),
  pressed = new Set<string>();
window.addEventListener('keydown', (e) => {
  if (!e.repeat) pressed.add(e.code);
  down.add(e.code);
  if (e.code.startsWith('Arrow')) e.preventDefault();
});
window.addEventListener('keyup', (e) => down.delete(e.code));
window.addEventListener('blur', () => {
  down.clear();
  pressed.clear();
});
const pos = camera.position;
function nearKey() {
  return Math.hypot(pos.x, pos.z - 1) <= 1.6 + 1e-9;
}
function nearMoon() {
  return Math.hypot(pos.x, pos.z - moonZ) <= 1.5 + 1e-9;
}
function nearDoor() {
  return pos.z <= -6.8 + 1e-9;
}
function message() {
  if (won) return 'R  •  PLAY AGAIN';
  if (open) return lift < 48 ? 'UNLOCKED' : 'W   ·   CROSS THE GATE';
  if (!picked && nearKey()) return '[ E ]   TAKE KEY';
  if (picked && !charged) {
    if (nearMoon())
      return night ? '[ E ]   LIGHT THE MOON SEAL' : '[ F ]   THE MOON SEAL NEEDS NIGHT';
    if (Math.abs(pos.z - moonZ) <= 1.5) return 'A / D   ·   MOVE TO THE MOON SEAL';
    return pos.z < moonZ ? 'S   ·   RETURN TO THE MOON SEAL' : 'W   ·   FIND THE MOON SEAL';
  }
  if (charged && nearMoon()) return 'MOON SEAL LIT   ·   W  TO THE GATE';
  if (nearDoor()) return picked ? '[ E ]   UNLOCK' : 'KEY REQUIRED   ·   S  TO RETURN';
  if (!picked && pos.z < 0.3) return 'S   ·   RETURN TO THE KEY';
  return 'W A S D   ·   MOVE     /     E   ·   USE     /     F   ·   SKY     /     R   ·   RESET';
}
function caption(el: HTMLElement, value: string) {
  if (el.textContent !== value) el.textContent = value;
}
function update() {
  const { x, z } = pos;
  scene.userData.trial = { x, z, picked, charged, open, won, night };
  moonMat.emissiveIntensity = charged ? 3 : night ? 0.65 : 0.2;
  moonGlow.visible = charged;
  badge.hidden = !picked || open || !nearMoon();
  badge.style.boxShadow = charged ? '0 0 1.2em #50eeff' : 'none';
  key.visible = halo.visible = motes.visible = !picked;
  motes.rotation.y = tick * 0.011;
  motes.position.y = 0.076 * Math.sin(tick * 0.062);
  key.rotation.set(0, 0.46 * Math.sin(tick * 0.023), 0.65);
  key.position.set(0, 1.21 + 0.09 * Math.sin(tick * 0.04), 1);
  halo.position.y = key.position.y;
  gate.position.y = 4.8 * (0.5 - 0.5 * Math.cos((PI * lift) / 48));
  fires.forEach((fire, i) => (fire.intensity = 18 + Math.sin(tick * 0.11 + i) * 0.9));
  caption(
    status,
    won
      ? '✦  DAWN'
      : open
        ? '◇  UNLOCKED'
        : charged
          ? '◆  KEY   ·   MOON LIT'
          : picked
            ? '◆  KEY  × 1'
            : '',
  );
  caption(hint, message());
  caption(banner, won ? '✦   PASSAGE COMPLETE   ✦' : '');
}
function step() {
  tick++;
  if (pressed.has('KeyR')) {
    picked = charged = open = won = night = false;
    lift = 0;
    pos.set(0, 1.65, 6);
    lightMode(false);
    try {
      localStorage.removeItem(storageKey);
    } catch {}
  } else {
    if (pressed.has('KeyF')) {
      night = !night;
      lightMode(night);
    }
    const held = (a: string, b: string) => Number(down.has(a) || down.has(b));
    const dx = held('KeyD', 'ArrowRight') - held('KeyA', 'ArrowLeft');
    const dz = held('KeyS', 'ArrowDown') - held('KeyW', 'ArrowUp');
    const speed = 0.08 / Math.max(1, Math.hypot(dx, dz));
    pos.x = T.MathUtils.clamp(pos.x + dx * speed, -2.14, 2.14);
    const target = pos.z + dz * speed;
    if (pos.z < -8.2 && pos.z > -9.8) pos.x = T.MathUtils.clamp(pos.x, -1.38, 1.38);
    if (lift < 48 || Math.abs(pos.x) > 1.38) {
      pos.z =
        pos.z >= -9 ? T.MathUtils.clamp(target, -8.2, 7) : T.MathUtils.clamp(target, -15, -9.8);
    } else pos.z = T.MathUtils.clamp(target, -15, 7);
    if (pressed.has('KeyE')) {
      if (!picked && nearKey()) {
        picked = true;
        save();
      }
      if (picked && night && !charged && nearMoon()) {
        charged = true;
        save();
      }
      if (picked && charged && !open && nearDoor()) {
        open = true;
        save();
      }
    }
    if (open && lift < 48) lift++;
    if (!won && pos.z <= -13) {
      won = true;
      save();
    }
  }
  pressed.clear();
  update();
}
function draw() {
  renderer.render(scene, camera);
}
let last = 0,
  acc = 0;
update();
renderer.setAnimationLoop((time) => {
  if (last) acc += Math.min(250, time - last);
  last = time;
  while (acc >= 1000 / 60) {
    step();
    acc -= 1000 / 60;
  }
  draw();
});
