import * as T from '@tide3d/three';
import { Game, ui, SkyDome } from '@tide3d/engine';

const scene = new T.Scene();
const camera = new T.PerspectiveCamera(62, 1.6, 0.035, 110);
const renderer = new T.WebGLRenderer({ antialias: true });
renderer.toneMapping = T.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1;
renderer.setPixelRatio(1);
function resize() {
  const w = Math.max(8, Math.floor(Math.min(innerWidth, innerHeight * 1.6) / 8) * 8);
  renderer.setSize(w, (w * 5) / 8);
}
resize();
window.addEventListener('resize', resize);
document.body.appendChild(renderer.domElement);
const game = new Game({
  systems: [ui],
  scene,
  camera,
  renderer,
  saveKey: 'dusk.solarium.v2',
  keys: {
    KeyW: 'up',
    KeyA: 'left',
    KeyS: 'down',
    KeyD: 'right',
    KeyF: 'night',
    KeyR: 'restart',
    KeyE: 'interact',
    ArrowUp: 'up',
    ArrowDown: 'down',
    ArrowLeft: 'left',
    ArrowRight: 'right',
  },
});
const sky = new SkyDome(scene, camera, { zenith: 0x142c73, horizon: 0x94afd8 });
const haze = new T.FogExp2(0x8692c1, 0.022);
scene.fog = haze;
const hemi = new T.HemisphereLight(0x9cccff, 0xc68688, 1.2);
const sun = new T.DirectionalLight(0xffd2a0, 1.6);
sun.position.set(-8, 5, 2);
scene.add(sun, hemi);
function light(color: number, x: number, y: number, z: number, power: number) {
  const l = new T.PointLight(color, power, 7);
  l.position.set(x, y, z);
  scene.add(l);
  return l;
}
light(0xff7320, -2.25, 1.9, 2.05, 12);
light(0xff8327, 2.25, 1.9, 2.05, 12);
light(0xff9136, 0, 3.3, -6.6, 24);
const pulse = light(0x35eeff, 0, 1.15, 1, 4);

const { sin, cos, PI } = Math;
let seed = 67;
function random() {
  seed = (seed * 16807) % 2147483647;
  return seed / 2147483647;
}
function surface(
  color: number,
  metalness = 0.03,
  roughness = 0.73,
  emissive = 0,
  emissiveIntensity = 1,
) {
  return new T.MeshStandardMaterial({ color, roughness, metalness, emissive, emissiveIntensity });
}
function texture(pixel: (x: number, y: number) => number[]) {
  const n = 128,
    data = new Uint8Array(n * n * 4);
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) data.set(pixel(x, y), (y * n + x) * 4);
  const tex = new T.DataTexture(data, n, n);
  tex.magFilter = tex.minFilter = T.LinearFilter;
  tex.needsUpdate = true;
  return tex;
}
// Cool reflections between the warm windows of the loggia.
const reflections = texture((x, y) => {
  const stripe = Math.abs(sin((x * PI) / 16));
  if (y > 53 && y < 72 && stripe < 0.25) return [255, 165, 54, 255];
  if (y > 59 && y < 86 && stripe < 0.87) return [78, 128, 210, 255];
  return y > 64 ? [15, 21, 40, 255] : [18, 14, 19, 255];
});
reflections.mapping = T.EquirectangularReflectionMapping;
scene.environment = reflections;
scene.environmentIntensity = 0.24;
const diffuse = texture((x, y) => {
  const f = sin(0.1 * x + sin(0.25 * y)) + sin(y * 0.08 + sin(x * 0.12)) + sin((x + y) * 0.33);
  const d = Math.min(x, y, 127 - x, 127 - y);
  const k = (160 + f * 12 + 40 * random()) * (0.55 + 0.45 * Math.min(1, d / 8));
  return [k, k, k, 255];
});
const relief = texture((x, y) => {
  const slope = (v: number) => (v < 3 ? -53 : v > 124 ? 53 : 0);
  return [118 + 20 * random() + slope(x), 118 + 20 * random() + slope(y), 250, 255];
});
const halo = texture((x, y) => {
  const r = Math.hypot(x - 64, y - 64) / 64;
  return [255, 255, 255, Math.round(255 * Math.pow(Math.max(0, 1 - r), 3))];
});
function stone(color: number, rough = 0.65) {
  const m = surface(color, 0.09, rough);
  m.map = diffuse;
  m.normalMap = relief;
  return m;
}
const slate = [0x526077, 0x4b586e, 0x555d6c, 0x41506a].map((c) => stone(c, 0.39));
const ashlar = [0xb6a59e, 0xad9b98, 0xa09294, 0x9c9299].map((c) => stone(c));
const pick = (list: T.Material[]) => list[Math.floor(random() * list.length)]!;
const basalt = stone(0x33425b),
  mortar = surface(0x15192b);
const brass = surface(0xffb95c, 0.65, 0.3, 0x351b07);
const gilt = surface(0xffda78, 0.62, 0.28, 0x81390c);
const enamel = surface(0x15405d, 0.45, 0.35);
const fire = surface(0xffbe48, 0.1, 0.4, 0xff8e29, 5);
const mint = surface(0x33f7f8, 0.36, 0.28, 0x04ffed, 2.2);
const cube = new T.BoxGeometry(),
  drum = new T.CylinderGeometry(0.5, 0.5, 1, 16);
const jewel = new T.OctahedronGeometry(0.5);
const hoop = new T.TorusGeometry(0.5, 0.046, 8, 48);
function group(x: number, y: number, z: number, parent: T.Object3D = scene) {
  const g = new T.Group();
  parent.add(g);
  g.position.set(x, y, z);
  return g;
}
function part(
  mat: T.Material,
  x: number,
  y: number,
  z: number,
  w: number,
  h: number,
  d: number,
  geo: T.BufferGeometry = cube,
  parent: T.Object3D = scene,
) {
  const m = new T.Mesh(geo, mat);
  m.position.set(x, y, z);
  m.scale.set(w, h, d);
  parent.add(m);
  return m;
}
const pane = new T.PlaneGeometry();
function glow(
  color: number,
  size: number,
  x: number,
  y: number,
  z: number,
  parent: T.Object3D = scene,
) {
  const m = new T.MeshBasicMaterial({
    color,
    map: halo,
    transparent: true,
    blending: T.AdditiveBlending,
    depthWrite: false,
  });
  return part(m, x, y, z, size, size, 1, pane, parent);
}

// A brass meridian runs through the polished pavement.
part(mortar, 0, -0.17, -5, 7, 0.28, 26);
for (let i = -17; i < 8; i++)
  for (let j = -3; j <= 3; j++) {
    part(pick(slate), j, -0.065, i + 0.5, 0.987, 0.13, 0.986);
  }
for (const s of [-1, 1]) {
  for (const x of [0.92, 1.01, 2.76])
    part(brass, x * s, 0.003, -5, x === 0.92 ? 0.038 : 0.017, 0.006, 25);
  for (let z = -16; z < 8; z++)
    part(gilt, s * 0.96, 0.009, z, 0.11, 0.008, 0.11).rotation.y = PI / 4;
}
for (const r of [0.66, 0.81]) {
  part(gilt, 0, 0.012, 1, r * 2, r * 2, 0.07, hoop).rotation.x = PI / 2;
}
for (let i = 0; i < 12; i++) {
  const a = (i * PI) / 6;
  part(brass, 0.5 * sin(a), 0.012, 1 + 0.5 * cos(a), 0.07, 0.012, 0.23).rotation.y = a;
}

// A silver crescent set into lapis. Stretch the inlay along the corridor
// to keep its silhouette readable from the fixed eye height.
const moonZ = -4;
const inlay = group(0, 0.016, moonZ);
inlay.scale.z = 1.4;
const silver = surface(0xbcdeff, 0.27, 0.34, 0x729bff, 0.52);
const lapis = surface(0x112147, 0.22, 0.52);
part(lapis, 0, 0, 0, 1.75, 0.024, 1.75, new T.CylinderGeometry(0.5, 0.5, 1, 64), inlay);
for (const [width, mat] of [
  [1.72, gilt],
  [1.54, silver],
] as const) {
  part(mat, 0, 0.013, 0, width, width, 0.12, hoop, inlay).rotation.x = PI / 2;
}
const crescent = new T.Shape();
crescent.absarc(0, 0, 0.61, PI / 3, (5 * PI) / 3, false);
crescent.absarc(0.61, 0, 0.61, (4 * PI) / 3, (2 * PI) / 3, true);
part(silver, 0.04, 0.018, 0, 1, 1, 1, new T.ShapeGeometry(crescent, 32), inlay).rotation.x =
  -PI / 2;
for (const [cx, cz, r] of [
  [0.33, -0.11, 0.32],
  [0.51, 0.15, 0.14],
] as const) {
  part(silver, cx, 0.017, cz, r, 0.032, r, jewel, inlay);
}

// Cut the vault into individual wedge-shaped blocks.
function vault(r: number, thick: number, steps: number) {
  const slope = Math.tan(PI / (2 * steps));
  const block = cube.clone(),
    p = block.attributes.position!;
  for (let i = 0; i < p.count; i++) {
    p.setX(i, p.getX(i) * 2 * (r + thick * p.getY(i)) * slope * 0.985);
    p.setY(i, p.getY(i) * thick);
  }
  block.computeVertexNormals();
  return block;
}
const rib = vault(3.24, 0.56, 21),
  casing = vault(3.25, 0.17, 21);
const side = vault(1.8, 0.44, 13);
const roof = vault(3.67, 0.32, 21);
function arc(
  parent: T.Object3D,
  geo: T.BufferGeometry,
  r: number,
  steps: number,
  depth: number,
  mat?: T.Material,
) {
  for (let i = 0; i < steps; i++) {
    const a = PI * ((i + 0.5) / steps - 0.5);
    part(mat ?? pick(ashlar), r * sin(a), r * cos(a), 0, 1, 1, depth, geo, parent).rotation.z = -a;
  }
}
function lamp(x: number, z: number) {
  const g = group(x, 2.04, z);
  part(brass, 0, 0, -0.22, 0.1, 0.11, 0.5, cube, g);
  part(fire, 0, 0, 0, 0.245, 0.49, 0.245, drum, g);
  for (const s of [-1, 1]) {
    part(gilt, 0, s * 0.255, 0, 0.36, 0.065, 0.36, drum, g);
    part(brass, 0, s * 0.307, 0, 0.36, 0.15, 0.36, jewel, g);
    for (const t of [-1, 1]) part(brass, 0.092 * t, 0, 0.092 * s, 0.023, 0.52, 0.023, cube, g);
  }
  glow(0xff761f, 1.65, 0, 0, 0.18, g);
}
for (let i = -1; i <= 6; i++) {
  const z = 1.8 - 3.6 * i;
  arc(group(0, 3, z), rib, 3.24, 21, 0.65);
  arc(group(0, 3, z + 0.335), casing, 3.25, 21, 0.075, basalt);
  if (i < 6) arc(group(0, 3, z - 1.8), roof, 3.67, 21, 3.59, basalt);
  for (const s of [-1, 1]) {
    const x = 3.25 * s;
    for (let j = 0; j < 5; j++) part(pick(ashlar), x, 0.55 + j * 0.49, z, 0.77, 0.483, 0.77, drum);
    for (const [y, w, h, mat] of [
      [0.115, 1, 0.23, basalt],
      [0.265, 0.89, 0.075, brass],
      [0.36, 0.94, 0.13, ashlar[0]!],
      [0.48, 0.82, 0.07, basalt],
      [2.61, 0.8, 0.09, brass],
      [2.72, 0.92, 0.15, basalt],
      [2.86, 1.08, 0.13, ashlar[1]!],
      [2.98, 1.16, 0.08, brass],
    ] as const)
      part(mat, x, y, z, w, h, w);
    lamp(s * 3.09, z + 0.61);
    if (i < 6) {
      const g = group(x, 3, z - 1.8);
      g.rotation.y = PI / 2;
      arc(g, side, 1.8, 13, 0.7);
      part(basalt, x, 4.98, z - 1.8, 0.67, 0.58, 3.6);
      part(basalt, x, 0.29, z - 1.8, 0.55, 0.58, 3.6);
      part(ashlar[2]!, x, 0.62, z - 1.8, 0.68, 0.14, 3.6);
      part(brass, x, 0.71, z - 1.8, 0.54, 0.04, 3.6);
    }
  }
}
const mountain = surface(0x273a67);
const peak = new T.ConeGeometry(0.5, 1, 7);
for (let j = 0; j < 68; j++) {
  const a = random() * PI - PI / 2;
  const x = sin(a) * 32,
    z = -10 - cos(a) * 32;
  part(mountain, x, -7.5, z, 10 + random() * 15, 13 + random() * 11, 12, peak);
}
const moon = new T.MeshBasicMaterial({ color: 0xffefd1, fog: false });
part(moon, 0, 6, -41, 4.6, 4.6, 0.12, new T.SphereGeometry(0.5, 40, 24));
glow(0xffb26a, 15, 0, 6, -40.8);
const walls = surface(0x28375a),
  copper = surface(0x194957, 0.38, 0.44);
const pinlight = surface(0xffab4a, 0.03, 0.71, 0xff9426, 1.4);
for (const s of [-1, 1]) {
  for (let j = 0; j < 10; j++) {
    const x = s * (10 + random() * 5),
      z = 3 - j * 3.8,
      y = random() * 4.5 - 0.6;
    part(walls, x, y - 5, z, 1.64, 10, 1.64, drum);
    part(walls, x, y - 0.13, z, 1.93, 0.29, 1.93, drum);
    part(copper, x, y + 1, z, 1.97, 2, 1.97, peak);
    part(brass, x, y + 2, z, 0.051, 1.2, 0.051, drum);
    for (let k = 0; k < 5; k++)
      for (const u of [-1, 1]) {
        if (random() > 0.25)
          part(pinlight, x + u * 0.28, y - 0.84 - k * 0.91, z + 0.791, 0.115, 0.33, 0.04);
        if (random() > 0.25)
          part(pinlight, x - s * 0.791, y - 0.84 - k * 0.91, z + u * 0.28, 0.04, 0.33, 0.115);
      }
  }
}
for (let j = 0; j < 84; j++) {
  part(moon, random() * 65 - 32, random() * 14 + 4, -39, 0.059, 0.09, 0.06, jewel);
}

// The two leaves carry the star chart and its clockwork escutcheon.
const leaves = [group(-1.5, 0, -9), group(1.5, 0, -9)];
for (const s of [-1, 1]) {
  const leaf = leaves[s === -1 ? 0 : 1]!;
  leaf.scale.z = 0.49;
  part(enamel, 0, 2.28, 0, 2.99, 4.56, 0.29, cube, leaf);
  for (const x of [-1.43, -1.23, 1.23, 1.43])
    part(brass, x, 2.3, 0.18, 0.08, 4.55, 0.11, cube, leaf);
  for (const y of [0.12, 3.95, 4.31]) part(brass, 0, y, 0.2, 3, 0.11, 0.13, cube, leaf);
  for (let j = 0; j < 3; j++) {
    part(basalt, 0, 1.08 + j * 1.08, 0.15, 1.98, 0.92, 0.06, cube, leaf);
    part(brass, s * 0.23, 1.08 + j * 1.08, 0.21, 0.38, 0.38, 0.06, cube, leaf).rotation.z = PI / 4;
    part(enamel, s * 0.23, 1.08 + j * 1.08, 0.25, 0.25, 0.25, 0.06, cube, leaf).rotation.z = PI / 4;
  }
  for (let j = 0; j < 14; j++) {
    const a = ((j + 0.5) * PI) / 14;
    const len = j % 2 ? 0.19 : 0.41;
    part(
      gilt,
      s * (sin(a) * (1 + len / 2) - 1.5),
      2.24 + cos(a) * (1 + len / 2),
      0.31,
      0.052,
      len,
      0.06,
      cube,
      leaf,
    ).rotation.z = -a;
  }
}
part(basalt, 0, 5.53, -9, 5.97, 2, 0.55);
part(gilt, 0, 4.51, -8.71, 5.21, 0.07, 0.09);
part(basalt, 0, 4.44, -8.83, 5.21, 0.1, 0.11);
for (const s of [-1, 1])
  for (let j = 0; j < 6; j++) {
    part(brass, s * (0.18 + 0.33 * j), 4.92, -8.69, 0.146, 0.6 - 0.084 * j, 0.11);
  }
const seal = group(0, 2.24, -8.79);
part(brass, 0, 0, 0, 1.97, 0.14, 1.97, drum, seal).rotation.x = PI / 2;
part(enamel, 0, 0, 0.08, 1.69, 0.1, 1.69, drum, seal).rotation.x = PI / 2;
for (const r of [1.82, 1.13, 0.91]) part(gilt, 0, 0, 0.14, r, r, 0.68, hoop, seal);
part(fire, 0, 0.12, 0.16, 0.36, 0.04, 0.36, drum, seal).rotation.x = PI / 2;
part(fire, 0, -0.12, 0.16, 0.18, 0.32, 0.035, cube, seal);

// The hovering key echoes the sun disc.
const key = group(0, 1.22, 1);
key.rotation.z = -0.43;
key.scale.setScalar(0.9);
part(mint, -0.31, 0, 0, 0.42, 0.42, 0.86, hoop, key);
part(gilt, -0.31, 0, 0, 0.54, 0.54, 0.9, hoop, key);
part(mint, -0.31, 0, 0, 0.12, 0.16, 0.09, jewel, key);
part(gilt, 0.26, 0, 0, 0.73, 0.089, 0.1, cube, key);
part(mint, 0.29, 0, 0.054, 0.63, 0.03, 0.01, cube, key);
for (const x of [0.06, 0.39, 0.57])
  part(gilt, x, x < 0.1 ? 0 : -0.072, 0, 0.088, 0.2, 0.11, cube, key);
glow(0x00deff, 1.98, 0, 0, -0.09, key);
const motes = Array.from({ length: 16 }, () => part(mint, 0, 0, 0, 0.024, 0.054, 0.024, jewel));

// Persist only the puzzle. Each new session starts under the first arch.
const saved = game.load() as
  | { picked?: boolean; charged?: boolean; open?: boolean; won?: boolean }
  | undefined;
let won = !!saved?.won,
  open = !!saved?.open || won;
// Existing opened gates predate the moon puzzle.
let charged = !!saved?.charged || open,
  picked = !!saved?.picked || charged;
const openTicks = 48;
let x = 0,
  z = 6,
  night = false,
  door = open ? openTicks : 0,
  time = 0,
  caption = '';
function save() {
  game.save({ picked, charged, open, won });
}
function lighting() {
  scene.environmentIntensity = night ? 0.08 : 0.24;
  hemi.color.setHex(night ? 0x487bff : 0x9cccff);
  hemi.groundColor.setHex(night ? 0x55417a : 0xc68688);
  sun.color.setHex(night ? 0x729bff : 0xffd2a0);
  sun.intensity = night ? 0.74 : 1.6;
  haze.color.setHex(night ? 0x313666 : 0x8692c1);
  sky.setColors(night ? 0x080c2b : 0x142c73, night ? 0x3572b5 : 0x94afd8);
}
function nearKey() {
  return Math.hypot(x, z - 1) <= 1.6 + 1e-10;
}
function nearMoon() {
  return Math.hypot(x, z - moonZ) <= 1.5 + 1e-10;
}
function nearGate() {
  return Math.abs(z + 9) <= 2.2 + 1e-10;
}
game.input.on('night', () => {
  night = !night;
  lighting();
});
let restarting = false;
game.input.on('restart', () => {
  restarting = true;
  time = 0;
  x = 0;
  z = 6;
  won = open = charged = picked = night = false;
  door = 0;
  lighting();
  save();
});
game.input.on('interact', () => {
  if (!picked && nearKey()) {
    picked = true;
    save();
  } else if (picked && !charged && night && nearMoon()) {
    charged = true;
    save();
  } else if (picked && charged && !open && nearGate()) {
    open = true;
    save();
  }
});
function promptText() {
  if (won) return 'VICTORY  /  R RESTART';
  if (open) return 'UNLOCKED';
  if (charged) return nearGate() ? 'E  UNLOCK' : 'MOON LIT  /  GO TO GATE';
  if (nearMoon()) {
    if (!picked) return night ? 'RETURN FOR KEY' : 'NEED KEY  /  F  NIGHT';
    return night ? 'E  LIGHT THE MOON' : 'MOON NEEDS NIGHT  /  F';
  }
  if (picked) return z < moonZ ? 'LOCKED  /  RETURN TO MOON' : 'KEY ACQUIRED  /  FIND MOON';
  if (nearKey()) return 'E  TAKE KEY';
  return z < -0.6 ? 'LOCKED  /  RETURN FOR KEY' : '';
}
function sync() {
  camera.position.set(x, 1.65, z);
  sky.update(camera);
  key.visible = !picked;
  key.position.y = 1.14 + 0.047 * sin(time * 2);
  key.rotation.y = 0.39 * sin(time);
  // The light travels with the objective. Keep the same four point lights.
  silver.emissive.setHex(charged ? 0x25ffeb : 0x729bff);
  silver.emissiveIntensity = charged ? 3 : night ? 1.2 : 0.52;
  if (charged) pulse.position.set(0, 2.24, -7.8);
  else if (picked) pulse.position.set(0, 0.92, moonZ);
  else pulse.position.set(0, 1.15, 1);
  pulse.intensity = open ? 0 : 4 + sin(time * 2);
  motes.forEach((m, i) => {
    m.visible = !picked;
    m.position.set(
      0.69 * sin(time + i * 1.5),
      0.44 + ((i * 0.53 + time * 0.28) % 1.48),
      1 + 0.33 * cos(i + time),
    );
  });
  const a = door / openTicks;
  const scale = Math.max(0.002, 1 - a * 4);
  seal.scale.set(scale, scale, 0.5 * scale);
  seal.rotation.z = a * PI;
  seal.visible = a < 0.25;
  const slide = 1.5 + 3.21 * a * a * (3 - 2 * a);
  leaves[0]!.position.x = -slide;
  leaves[1]!.position.x = slide;
  const next = promptText();
  if (next !== caption) {
    caption = next;
    if (next) game.ui.label('state', next, { anchor: 'bottom', color: won ? 0xffdf89 : 0x82fff0 });
    else game.ui.remove('state');
  }
  scene.userData.trial = { x, z, picked, charged, open, won, night };
}
game.onTick(({ delta }) => {
  if (restarting) {
    restarting = false;
    sync();
    return;
  }
  const down = (action: string) => Number(game.input.held(action));
  const dx = down('right') - down('left'),
    dz = down('down') - down('up');
  const step = (4.8 * delta) / Math.max(1, Math.hypot(dx, dz));
  if (open) door = Math.min(openTicks, door + 1);
  x = T.MathUtils.clamp(x + dx * step, -2.59, 2.59);
  z = T.MathUtils.clamp(z + dz * step, door === openTicks ? -15.4 : -8.2, 7);
  if (!won && z <= -13) {
    won = true;
    save();
  }
  time += delta;
  sync();
});
sync();
game.start();
