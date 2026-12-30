import * as T from '@tide3d/three';
import type { Game } from '@tide3d/engine';
import { courier } from '../alpha-1/island';

const cube = new T.BoxGeometry(),
  ball = new T.SphereGeometry(1, 12, 8),
  cone = new T.ConeGeometry(1, 1, 8),
  rock = new T.DodecahedronGeometry(1);
const cream = 0xffefd4,
  pine = 0x119383,
  iron = 0x263756,
  cherry = 0xed4b3b;
const glow = (color: number) => new T.MeshBasicMaterial({ color });
const amber = glow(0xffb232),
  bulb = glow(0xfff3ad),
  mint = glow(0x74fff0);
const paints = new Map<number, T.Material>();
function put(
  parent: T.Object3D,
  geometry: T.BufferGeometry,
  color: number | T.Material,
  x: number,
  y: number,
  z: number,
  w = 1,
  h = 1,
  d = 1,
) {
  if (typeof color === 'number') {
    if (!paints.has(color))
      paints.set(color, new T.MeshStandardMaterial({ color, roughness: 0.88 }));
    color = paints.get(color)!;
  }
  const part = new T.Mesh(geometry, color);
  part.position.set(x, y, z);
  part.scale.set(w, h, d);
  part.castShadow = part.receiveShadow = !('isMeshBasicMaterial' in color);
  parent.add(part);
  return part;
}

function lantern() {
  const group = new T.Group();
  put(group, cube, iron, 0, 0.39, 0, 0.11, 0.78, 0.11);
  put(group, cube, bulb, 0, 0.83, 0, 0.23, 0.29, 0.23);
  put(group, cube, iron, 0, 1, 0, 0.34, 0.07, 0.34);
  put(group, cone, cherry, 0, 1.1, 0, 0.18, 0.19, 0.18);
  return group;
}
function fir() {
  const group = new T.Group();
  put(group, cube, 0x5c4150, 0, 0.36, 0, 0.22, 0.8, 0.22);
  for (let i = 0; i < 3; i++) {
    const r = 0.76 - 0.14 * i;
    put(group, cone, [0x166165, pine, 0x45cb98][i], 0, 0.98 + i * 0.46, 0, r, 1.26, r);
  }
  return group;
}
export function spark() {
  const group = new T.Group();
  put(group, new T.OctahedronGeometry(), amber, 0, 0, 0, 0.31, 0.5, 0.31);
  put(group, new T.TorusGeometry(0.46, 0.033, 5, 22), bulb, 0, 0, 0);
  put(group, cube, bulb, 0, 0.1, 0.24, 0.075, 0.2, 0.08).rotation.z = -0.4;
  return group;
}

function keeper() {
  const npc = new T.Group();
  npc.name = 'keeper';
  put(npc, ball, 0x20b8bf, 0, 0.57, 0, 0.45, 0.49, 0.38);
  put(npc, ball, 0xea9467, 0, 1, 0, 0.37, 0.38, 0.36);
  put(npc, ball, cream, 0, 0.8, 0.23, 0.32, 0.27, 0.18);
  put(npc, ball, iron, 0, 1.31, 0, 0.43, 0.25, 0.41);
  put(npc, cube, iron, 0, 1.19, 0.32, 0.72, 0.09, 0.32);
  put(npc, cube, amber, 0, 1.35, 0.39, 0.15, 0.15, 0.06);
  for (const sign of [-1, 1]) {
    put(npc, ball, iron, 0.16 * sign, 1.06, 0.32, 0.038, 0.056, 0.038);
    put(npc, ball, iron, 0.18 * sign, 0.137, 0.08, 0.17, 0.13, 0.22);
    put(npc, ball, 0x24a4bf, 0.43 * sign, 0.63, 0, 0.12, 0.24, 0.15);
  }
  const marker = new T.Group();
  npc.add(marker);
  put(marker, cube, mint, 0, 0.19, 0, 0.12, 0.34, 0.12);
  put(marker, cube, mint, 0, -0.085, 0, 0.12, 0.12, 0.12);
  return { npc, marker };
}

export function harbor(game: Game<'levels' | 'physics'>) {
  const { scene } = game;
  scene.background = new T.Color(0x17365a);
  const moon = new T.DirectionalLight(0xb9d9ff, 2.25);
  moon.position.set(-7, 9, 4);
  moon.castShadow = true;
  moon.shadow.mapSize.set(1024, 1024);
  Object.assign(moon.shadow.camera, { left: -10, right: 10, top: 9, bottom: -9 });
  moon.shadow.normalBias = 0.03;
  scene.add(moon, new T.HemisphereLight(0xc1c8ff, 0x8273d0, 1.1));
  const box = (
    c: number | T.Material,
    x: number,
    y: number,
    z: number,
    w: number,
    h: number,
    d: number,
  ) => put(scene, cube, c, x, y, z, w, h, d);
  const sea = box(0x115186, 0, -1.55, 0, 80, 0.1, 80);
  sea.castShadow = false;
  let seed = 32;
  const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  for (let i = 0; i < 145; i++) {
    const x = random() * 23 - 11,
      z = random() * 22 - 13;
    if (Math.abs(x) < 6.6 && Math.abs(z) < 3.5) continue;
    box(
      i % 5 === 0 ? 0x5dcef1 : 0x1a80ac,
      x,
      -1.491,
      z,
      0.13 + random() * 0.96,
      0.018,
      0.03 + random() * 0.055,
    ).castShadow = false;
  }
  for (let i = -6; i <= 6; i++) {
    put(scene, rock, i % 2 ? 0x49547c : 0x596984, i, -1.03, 0.2, 1.4, 1.12, 4.18 + random() * 0.63);
    box(0x26867c, i, -0.27, 0, 1.1, 0.39, 7.1);
    box(0x4bc594, i, -0.105, 0, 1.1, 0.092, 6.99);
  }
  // One physical deck, many planks sharing a single geometry.
  function solid(name: string, x: number, y: number, z: number, w: number, h: number, d: number) {
    const mesh = box(0x734354, x, y, z, w, h, d);
    mesh.name = name;
    game.physics.attach(mesh, { type: 'static' });
  }
  solid('deck', 0, -0.15, 0.38, 12.4, 0.3, 5.25);
  for (const x of [-6.15, 6.15]) solid('side', x, 0.29, 0.38, 0.14, 0.58, 5.4);
  for (const z of [-2.14, 2.91]) solid('rail', 0, 0.21, z, 12.4, 0.42, 0.14);
  for (let i = -12; i <= 12; i++) {
    box(i % 3 === 0 ? 0xb66f49 : 0xcf8e57, i * 0.486, 0.007, 0.37, 0.46, 0.033, 4.98);
    if (i % 4 === 0) {
      for (const z of [2.98, -2.23]) {
        box(0x693741, i * 0.486, 0.04, z, 0.18, 1.28, 0.18);
        box(0xfbd593, i * 0.486, 0.7, z, 0.21, 0.08, 0.21);
      }
    }
  }
  for (const [x, z] of [
    [-5.9, 2.9],
    [5.9, 2.9],
    [-1.9, -2.15],
    [1.9, -2.15],
  ]) {
    const post = game.assets.spawn('lamp', lantern);
    post.position.set(x, 0.14, z);
    scene.add(post);
    const light = new T.PointLight(0xff932f, 5.8, 3.2);
    light.position.set(x, 0.95, z + 0.18);
    scene.add(light);
  }
  for (const [x, z, s] of [
    [-6.02, -2.92, 0.9],
    [-2.7, -3.05, 0.73],
    [2.85, -2.78, 0.98],
    [5.86, -2.6, 1.12],
    [6.44, -1.6, 0.66],
  ]) {
    const tree = game.assets.spawn('tree', fir);
    tree.position.set(x, 0, z);
    tree.scale.setScalar(s);
    scene.add(tree);
  }
  for (let i = 0; i < 28; i++) {
    put(
      scene,
      rock,
      i % 2 === 0 ? 0x58d6ac : 0x31a691,
      random() * 12 - 6,
      -0.025,
      3.08 + random() * 0.39,
      0.27,
      0.2 + random() * 0.26,
      0.26,
    );
  }

  // The lamp turns on when the keeper receives all three sparks.
  const tower = new T.Group();
  tower.position.set(-4.37, 0, -2.78);
  scene.add(tower);
  const cylinder = (c: number | T.Material, top: number, base: number, h: number, y: number) =>
    put(tower, new T.CylinderGeometry(top, base, h, 12), c, 0, y, 0);
  cylinder(iron, 0.98, 1.13, 0.34, 0.05);
  cylinder(cream, 0.78, 0.97, 1.15, 0.75);
  cylinder(cherry, 0.65, 0.78, 0.78, 1.71);
  cylinder(cream, 0.58, 0.65, 0.54, 2.37);
  cylinder(iron, 0.93, 0.8, 0.18, 2.73);
  const lens = cylinder(0x427c97, 0.54, 0.54, 0.6, 3.12);
  cylinder(cherry, 0.07, 0.86, 0.58, 3.72);
  cylinder(iron, 0.034, 0.034, 0.6, 4.11);
  put(tower, cube, cherry, 0.39, 4.31, 0, 0.78, 0.29, 0.06);
  for (let i = 0; i < 6; i++) {
    const a = (i * Math.PI) / 3;
    put(tower, cube, iron, 0.56 * Math.cos(a), 3.13, 0.56 * Math.sin(a), 0.075, 0.7, 0.075);
  }
  put(tower, cube, iron, 0, 1, 0.83, 0.35, 0.55, 0.12);
  const lamp = new T.PointLight(0xffb83a, 0, 6);
  lamp.position.set(0.56, 3.15, 0.66);
  tower.add(lamp);
  const rays = new T.Group();
  rays.visible = false;
  tower.add(rays);
  for (let i = 0; i < 9; i++) {
    const a = (i * Math.PI) / 4.5;
    put(
      rays,
      cube,
      bulb,
      1.18 * Math.cos(a),
      3.1,
      1.18 * Math.sin(a),
      0.52,
      0.07,
      0.07,
    ).rotation.y = -a;
  }

  // A moored boat, on the far bank.
  const boat = new T.Group();
  boat.position.set(1.05, -1.31, -7.6);
  boat.rotation.y = -0.22;
  scene.add(boat);
  put(boat, cube, 0xef5039, 0, 0, 0, 2.88, 0.43, 1.1);
  put(boat, cube, cream, 0, 0.26, 0, 2.94, 0.12, 1.18);
  put(boat, cube, 0xedaa4b, -0.3, 0.67, 0, 1.3, 0.76, 0.89);
  put(boat, cube, bulb, -0.3, 0.76, 0.45, 0.95, 0.34, 0.05);
  put(boat, cube, iron, -0.3, 1.13, 0, 1.53, 0.17, 1.1);
  put(boat, cube, iron, -0.67, 1.45, 0, 0.25, 0.52, 0.25);
  put(boat, cube, cherry, -0.67, 1.74, 0, 0.25, 0.12, 0.25);
  const { npc, marker } = keeper();
  npc.position.set(4.9, 0.02, -0.6);
  const hero = courier();
  hero.name = 'courier';
  scene.add(hero, npc);
  game.onTick(({ tick }) => {
    marker.position.y = 1.92 + Math.sin(tick * 0.07) * 0.1;
    boat.position.y = -1.31 + Math.sin(tick * 0.043) * 0.085;
    rays.rotation.y = tick * 0.03;
  });
  function illuminate(on: boolean) {
    lens.material = on ? bulb : paints.get(0x427c97)!;
    lamp.intensity = on ? 30 : 0;
    rays.visible = on;
    marker.visible = !on;
  }
  return { hero, npc, illuminate };
}
