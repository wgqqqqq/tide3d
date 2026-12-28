import * as T from '@tide3d/three';

const cube = new T.BoxGeometry();
const rock = new T.DodecahedronGeometry(1, 0);
const pine = new T.ConeGeometry(1, 1, 7);
const ball = new T.SphereGeometry(1, 12, 8);
const white = 0xfff4da,
  ink = 0x183452,
  red = 0xf44b35,
  tan = 0xe29451,
  yellow = 0xffb317;
const paint = new Map<number, T.MeshStandardMaterial>();
function mesh(
  parent: T.Object3D,
  shape: T.BufferGeometry,
  color: number | T.Material,
  x: number,
  y: number,
  z: number,
  w = 1,
  h = 1,
  d = 1,
) {
  if (typeof color === 'number') {
    if (!paint.has(color)) paint.set(color, new T.MeshStandardMaterial({ color, roughness: 0.83 }));
    color = paint.get(color)!;
  }
  const m = new T.Mesh(shape, color);
  m.position.set(x, y, z);
  m.scale.set(w, h, d);
  m.castShadow = m.receiveShadow = true;
  parent.add(m);
  return m;
}

export function courier() {
  const p = new T.Group();
  mesh(p, ball, white, 0, -0.02, 0, 0.38, 0.43, 0.32);
  mesh(p, cube, tan, 0, 0, -0.32, 0.49, 0.58, 0.22);
  mesh(p, ball, red, 0, 0.18, 0, 0.42, 0.12, 0.38);
  mesh(p, ball, white, 0, 0.44, 0, 0.43, 0.37, 0.41);
  mesh(p, ball, yellow, 0, 0.7, 0, 0.45, 0.24, 0.45);
  mesh(p, ball, yellow, 0, 0.62, 0.27, 0.44, 0.06, 0.31);
  mesh(p, cube, yellow, 0, 0.32, 0.41, 0.22, 0.1, 0.19);
  for (const side of [-1, 1]) {
    mesh(p, ball, ink, side * 0.16, 0.46, 0.37, 0.05, 0.075, 0.04);
    mesh(p, ball, ink, side * 0.36, -0.03, 0, 0.11, 0.2, 0.14);
    mesh(p, cube, yellow, side * 0.16, -0.43, 0.07, 0.21, 0.14, 0.34);
  }
  return p;
}
export function stone() {
  const gem = new T.Group();
  const gold = new T.MeshStandardMaterial({
    color: 0xffb000,
    emissive: 0xff8400,
    emissiveIntensity: 0.55,
  });
  mesh(gem, new T.OctahedronGeometry(), gold, 0, 0, 0, 0.34, 0.48, 0.34);
  mesh(
    gem,
    cube,
    new T.MeshBasicMaterial({ color: 0xfffee0 }),
    0.12,
    0.13,
    0.12,
    0.09,
    0.18,
    0.09,
  ).rotation.z = -0.35;
  return gem;
}

export function island(scene: T.Scene, water: T.Material) {
  function box(c: number, x: number, y: number, z: number, w: number, h: number, d: number) {
    return mesh(scene, cube, c, x, y, z, w, h, d);
  }
  scene.background = new T.Color(0x92d9f4);
  const sun = new T.DirectionalLight(0xffedcb, 2.05);
  sun.position.set(-4, 8, 5);
  sun.castShadow = true;
  sun.shadow.mapSize.set(1024, 1024);
  Object.assign(sun.shadow.camera, { left: -9, right: 9, top: 9, bottom: -9 });
  sun.shadow.normalBias = 0.025;
  sun.shadow.bias = -0.0004;
  scene.add(sun, new T.HemisphereLight(0xe4f7ff, 0xffdfec, 1.68));

  // Ripples are generated from a private sequence so that decoration never
  // changes gameplay randomness or the number of bodies in the replay.
  let n = 7;
  const random = () => (n = (n * 16807) % 2147483647) / 2147483647;
  const sea = mesh(scene, cube, water, 0, -1.65, 0, 80, 0.1, 80);
  sea.castShadow = false;
  sea.name = 'sea';
  for (let i = 0; i < 108; i++) {
    const x = random() * 22 - 11,
      z = random() * 20 - 13;
    if (Math.abs(x) < 5.7 && Math.abs(z) < 2) continue;
    const wave = box(
      i % 4 === 0 ? 0xd8fff7 : 0x55dadd,
      x,
      -1.59,
      z,
      0.16 + random() * 0.92,
      0.018,
      0.04 + random() * 0.06,
    );
    wave.castShadow = false;
  }
  function boat(x: number, z: number, s: number) {
    box(ink, x, -1.5, z, 1.75 * s, 0.27 * s, 0.56 * s);
    box(white, x, -1.32, z, 1.64 * s, 0.13 * s, 0.48 * s);
    box(ink, x, -1.3 + s, z, 0.045, 2.2 * s, 0.045);
    for (const side of [-1, 1]) {
      const shape = new T.Shape();
      shape.moveTo(0, 0);
      shape.lineTo(0.75 * s * side, 0);
      shape.lineTo(0, s * (side > 0 ? 1.85 : 1.45));
      mesh(
        scene,
        new T.ExtrudeGeometry(shape, { bevelEnabled: false, depth: 0.05 }),
        side > 0 ? white : red,
        x + side * 0.07,
        -1.27,
        z,
      );
    }
  }
  boat(4.65, -9.25, 1.1);
  // Two pairs of swept wings above the channel.
  for (const [x, y, z] of [[0.5, 3.7, -2.4], [1.8, 3.4, -2.7]]) {
    for (const side of [-1, 1]) {
      const wing = box(white, x + side * 0.18, y, z, 0.4, 0.065, 0.16);
      wing.rotation.z = 0.39 * side;
      wing.castShadow = false;
    }
  }
  boat(-8, -5.8, 0.7);
  for (const [x, z, s] of [
    [-6.7, 2, 0.7],
    [5.8, 3.7, 0.8],
    [6.8, 3.4, 0.4],
    [-5.1, 3.8, 0.5],
    [1.7, -8, 0.45],
  ]) {
    mesh(scene, rock, 0x496785, x, -1.45, z, s, s * 0.79, s * 0.93);
  }
  // Layered basalt, turf, sand and the boardwalk.
  for (let i = -6; i <= 6; i++) {
    const width = Math.abs(i) === 6 ? 1.85 : 2.8 + 0.45 * random();
    mesh(scene, rock, i % 3 === 0 ? 0x936655 : 0xae7250, i, -1.16, -0.28, 1.06, 0.95, width);
    box(0x6ebd46, i, -0.27, -0.45, 1.16, 0.31, width * 1.67);
    box(0x9cd750, i, -0.11, -0.45, 1.17, 0.13, width * 1.64);
  }
  const floor = box(0xa96940, 0, -0.14, 0.8, 11.9, 0.28, 1.9);
  floor.name = 'pier';
  for (let i = -12; i <= 12; i++) {
    box(i % 3 === 0 ? 0xf1af6a : 0xffc580, i * 0.47, 0.012, 0.8, 0.44, 0.042, 1.85);
    if (i % 4 === 0) {
      box(0x764832, i * 0.47, 0.24, -0.13, 0.15, 0.87, 0.15);
      box(white, i * 0.47, 0.69, -0.13, 0.18, 0.09, 0.18);
      box(0x754833, i * 0.47, -0.8, 1.87, 0.22, 1.88, 0.26);
      box(tan, i * 0.47, 0.14, 1.87, 0.23, 0.09, 0.27);
    }
  }
  box(0xa2613b, 0, 0.38, -0.13, 11.3, 0.1, 0.09);
  const gate = (x: number) => {
    const wall = box(ink, x, 0.61, 0.8, 0.4, 1.22, 1.82);
    for (const z of [0.1, 0.8, 1.5]) box(yellow, x, 1.24, z, 0.43, 0.08, 0.31);
    return wall;
  };
  const west = gate(-5.3),
    east = gate(5.3);
  west.name = 'west';
  east.name = 'east';
  // Signal tower and pennant.
  const tower = (c: number, a: number, b: number, h: number, y: number) =>
    mesh(scene, new T.CylinderGeometry(a, b, h, 12), c, -2.85, y, -1.52);
  tower(ink, 0.99, 1.04, 0.32, 0.08);
  tower(white, 0.72, 0.9, 1.37, 0.9);
  tower(red, 0.6, 0.73, 0.88, 2);
  tower(white, 0.55, 0.61, 0.52, 2.7);
  tower(ink, 0.91, 0.76, 0.16, 3.02);
  tower(yellow, 0.55, 0.55, 0.62, 3.4);
  for (let i = 0; i < 6; i++) {
    const a = (i * Math.PI) / 3;
    box(ink, -2.85 + 0.55 * Math.cos(a), 3.41, -1.52 + 0.55 * Math.sin(a), 0.08, 0.7, 0.08);
  }
  tower(red, 0.06, 0.87, 0.62, 4.01);
  tower(ink, 0.036, 0.036, 0.65, 4.5);
  box(red, -2.46, 4.65, -1.52, 0.73, 0.29, 0.06);
  box(ink, -2.85, 1.08, -0.73, 0.35, 0.53, 0.1);
  for (const [x, z, h] of [
    [-5.65, -0.95, 2.1],
    [-4.65, -1.6, 2.8],
    [-0.94, -1.98, 1.96],
    [0.2, -1.22, 1.32],
    [3.6, -1.8, 2.85],
    [4.7, -1.09, 1.89],
    [5.7, -0.84, 1.36],
  ]) {
    box(0x865539, x, 0.4, z, 0.22, 0.91, 0.22);
    for (let i = 0; i < 3; i++) {
      const w = h * (0.33 - 0.052 * i);
      mesh(
        scene,
        pine,
        [0x087363, 0x15946c, 0x46b45c][i],
        x,
        h * (0.38 + 0.22 * i),
        z,
        w,
        h * 0.53,
        w,
      );
    }
  }
  for (let i = 0; i < 23; i++) {
    const x = random() * 10 - 5;
    mesh(scene, rock, i % 2 ? white : yellow, x, 0.033, 1.98 + random() * 0.13, 0.09, 0.1, 0.09);
  }
  return { floor, west, east };
}
