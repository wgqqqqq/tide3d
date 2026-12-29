import * as T from '@tide3d/three';

const steel = (color: number) =>
  new T.MeshStandardMaterial({ color, metalness: 0.27, roughness: 0.48 });
export const glow = (emissive: number, emissiveIntensity = 3) =>
  new T.MeshStandardMaterial({ color: 0, emissive, emissiveIntensity });
export const ink = steel(0x14213e),
  white = steel(0xf5ece0),
  ochre = steel(0xff6a16),
  aqua = glow(0x18faff),
  amber = glow(0xff9931, 4),
  red = glow(0xff2243, 4);
const teal = steel(0x126579),
  rust = steel(0xdf3834),
  blue = steel(0x314275);
const cube = new T.BoxGeometry(),
  drum = new T.CylinderGeometry(0.5, 0.5, 1, 18);
export function box(
  root: T.Object3D,
  m: T.Material,
  x: number,
  y: number,
  z: number,
  w: number,
  h: number,
  d: number,
  g: T.BufferGeometry = cube,
) {
  const part = new T.Mesh(g, m);
  part.position.set(x, y, z);
  part.scale.set(w, h, d);
  root.add(part);
  return part;
}
function bar(
  root: T.Object3D,
  m: T.Material,
  x: number,
  y: number,
  X: number,
  Y: number,
  z: number,
  r: number,
) {
  const a = box(root, m, (x + X) / 2, (y + Y) / 2, z, Math.hypot(x - X, y - Y), r, r);
  a.rotation.z = Math.atan2(Y - y, X - x);
  return a;
}

// Different textures on purpose. The grey wall's cladding is independent of the lit window grid.
function facade(hue: number, seed: number) {
  const size = 128;
  function texture(mask: boolean) {
    const pixels = new Uint8Array(size * size * 4);
    for (let y = 0; y < size; y++)
      for (let x = 0; x < size; x++) {
        const cell = Math.floor(x / 16) + 8 * Math.floor(y / 16) + seed;
        const lit = Math.sin(cell * 41.1) > 0.05;
        const pane = x % 16 >= 3 && x % 16 <= 12 && y % 16 > 5 && y % 16 <= 12 && x % 16 !== 8;
        const v = mask
          ? pane && lit
            ? 145 + (cell % 5) * 24
            : 0
          : pane
            ? 38
            : x % 16 < 2 || y % 16 < 2
              ? 88
              : 126 + (y % 16);
        pixels.set([v, v, v, 255], (y * size + x) * 4);
      }
    const tex = new T.DataTexture(pixels, size, size);
    if (!mask) tex.colorSpace = T.SRGBColorSpace;
    tex.needsUpdate = true;
    return tex;
  }
  return new T.MeshStandardMaterial({
    color: 0x7b99e3,
    map: texture(false),
    emissive: hue,
    emissiveMap: texture(true),
    emissiveIntensity: 2.3,
  });
}
export const windows = [facade(0xffac50, 4), facade(0x5adfff, 21), facade(0xff6471, 43)];

function beacon(scene: T.Scene) {
  const tower = new T.Group();
  scene.add(tower);
  tower.position.set(-11, 0.2, -23);
  const ring = (m: T.Material, y: number, d: number, h: number) =>
    box(tower, m, 0, y, 0, d, h, d, drum);
  ring(ink, 0.65, 6.4, 1.5);
  ring(teal, 1.54, 5.9, 0.38);
  for (let i = 0; i < 5; i++) ring(i % 2 ? rust : white, 2.55 + i * 1.65, 3.5 - i * 0.26, 1.67);
  ring(ink, 10, 3.52, 0.5);
  ring(amber, 10.28, 3.38, 0.086);
  ring(ink, 10.62, 2.42, 0.63);
  ring(glow(0xffe69c, 6), 11.62, 2.16, 1.48);
  ring(ink, 12.44, 3.05, 0.24);
  ring(ochre, 12.88, 2.9, 0.8).geometry = new T.CylinderGeometry(0.12, 0.5, 1, 18);
  ring(ink, 13.9, 0.12, 1.4);
  ring(red, 14.65, 0.23, 0.22);
  for (let j = 0; j < 12; j++) {
    const a = (j * Math.PI) / 6;
    box(tower, ink, Math.cos(a) * 1.1, 11.63, Math.sin(a) * 1.1, 0.091, 1.63, 0.091);
    box(tower, white, Math.cos(a) * 1.67, 10.68, Math.sin(a) * 1.67, 0.047, 0.75, 0.047);
    box(tower, white, Math.cos(a) * 1.61, 11, Math.sin(a) * 1.61, 0.09, 0.085, 0.91).rotation.y =
      -a;
  }
  for (let i = 0; i < 3; i++)
    box(tower, amber, 0.46, 3.3 + 2.53 * i, 1.68 - i * 0.2, 0.33, 0.7, 0.12);
}

function crane(scene: T.Scene, x: number, z: number, s: number) {
  const g = new T.Group();
  g.position.set(x, 0, z);
  g.scale.setScalar(s);
  scene.add(g);
  for (const sign of [-1, 1]) {
    bar(g, ochre, sign * 1.6, 0.2, sign * 0.72, 8.8, 0, 0.48);
    bar(g, ochre, sign * 0.83, 8.7, 0, 11.1, 0, 0.21);
    bar(g, ink, 0, 11.1, sign < 0 ? -7 : 3.5, 9.1, 0, 0.054);
  }
  for (let i = 0; i < 11; i++)
    bar(g, ochre, i - 7, 8.35 + (i % 2) * 0.72, i - 6, 9.07 - (i % 2) * 0.72, 0, 0.135);
  for (const y of [8.28, 9.14]) box(g, ochre, -1.5, y, 0, 11.5, 0.2, 0.38);
  box(g, ink, 3, 7.86, 0, 1.83, 0.81, 1.2);
  box(g, teal, -1, 7.58, 0, 1.5, 1.2, 1);
  box(g, amber, -1, 7.76, 0.51, 1.2, 0.4, 0.05);
  for (const X of [-6.5, -6.22]) box(g, ink, X, 7.1, 0, 0.035, 2.45, 0.034);
  box(g, ink, -6.36, 5.75, 0, 0.55, 0.34, 0.53);
  box(g, red, -7.14, 9.31, 0, 0.2, 0.2, 0.2);
  box(g, red, 0, 11.22, 0, 0.17, 0.17, 0.17);
}

function depot(scene: T.Scene, side: number, z: number, paint: T.Material) {
  const g = new T.Group();
  g.position.set(side * 7.92, 2.52, z);
  g.rotation.y = (-side * Math.PI) / 2;
  scene.add(g);
  box(g, ink, 0, 0, 0, 7.18, 3.25, 0.12);
  for (let i = 0; i < 11; i++) box(g, paint, 0, -1.44 + i * 0.264, 0.11, 6.75, 0.248, 0.09);
  for (let i = 0; i < 4; i++) box(g, ink, i * 2.14 - 3.21, -0.06, 0.19, 0.074, 3.15, 0.08);
  box(g, ochre, 0, 1.44, 0.22, 6.8, 0.22, 0.18);
  // Number seven on the east shutter. Containers on the west quay.
  if (side > 0) {
    for (const x of [-1.85, -0.55]) box(g, white, x, -0.02, 0.23, 0.25, 1.86, 0.064);
    for (const y of [-0.88, 0.84]) box(g, white, -1.2, y, 0.23, 1.5, 0.25, 0.064);
    box(g, white, 1.25, 0.84, 0.23, 1.52, 0.25, 0.064);
    bar(g, white, 1.88, 0.86, 0.86, -0.96, 0.24, 0.26);
  } else {
    for (let i = 0; i < 3; i++) {
      const x = i === 2 ? -0.86 : i * 2.74 - 1.38,
        y = i === 2 ? 0.24 : -0.97;
      const m = i ? teal : rust;
      box(g, m, x, y, 0.68, 2.63, 1.19, 1.15);
      for (let j = 0; j < 10; j++) box(g, m, x + j * 0.26 - 1.17, y, 1.29, 0.085, 1.08, 0.08);
      box(g, white, x + 0.69, y + 0.31, 1.35, 0.48, 0.25, 0.04);
    }
  }
}
export function harbor(scene: T.Scene) {
  depot(scene, 1, -7, steel(0x717f99));
  depot(scene, -1, -7, blue);
  depot(scene, -1, -39, blue);
  depot(scene, 1, -55, teal);

  beacon(scene);
  crane(scene, 15, -24, 1.27);
  crane(scene, 17, -29, 1.09);
  crane(scene, -12, -61, 1.2);
  let seed = 401;
  const rand = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  // The city recedes in two layers behind the elevated railway.
  for (let i = 0; i < 67; i++) {
    // Leave an open channel through the central skyline to the outer lanes.
    const offset = ((i % 34) - 16.5) * 5.2;
    const x = offset + Math.sign(offset) * 32,
      z = -96 + Math.floor(i / 34) * 8;
    const h = 5 + rand() ** 2 * 25 + Math.abs(offset) * 0.25;
    const w = 4 + rand() * 4;
    box(scene, windows[i % 3], x, h / 2, z, w, h, w);
    box(scene, blue, x, h + 0.75, z, w * 0.63, 1.5, w * 0.71);
    if (h > 15) {
      box(scene, ink, x, h + 3, z, 0.25, 4, 0.25);
      box(scene, red, x, h + 5, z, 0.34, 0.31, 0.34);
    }
  }
  box(scene, ink, 0, 6, -81, 96, 0.94, 2.2);
  box(scene, aqua, 0, 6, -79.85, 96, 0.11, 0.05);
  for (let i = -4; i <= 4; i++)
    if (i) {
      box(scene, blue, i * 9, 3, -81, 1.5, 6, 2);
      box(scene, amber, i * 9, 7, -81, 0.33, 1, 0.33);
    }
  for (const side of [-1, 1]) {
    box(scene, ink, side * 12, 0.38, -35, 11, 1, 94);
    box(scene, teal, side * 6.5, 0.92, -35, 0.27, 0.25, 94);
    for (let i = 0; i < 11; i++) {
      const z = 1 - i * 8;
      const h = 4 + rand() * 11;
      box(scene, windows[(i + 1) % 3], side * (18 + 5 * rand()), h / 2, z, 9, h, 7.8);
      if (i === 2 && side < 0) continue;
      box(scene, windows[i % 3], side * 11, 2.47, z, 6, 3.3, 7.5);
      box(scene, blue, side * 11, 4.24, z, 6.6, 0.33, 7.85);
      box(scene, i % 3 ? aqua : amber, side * 7.68, 4.16, z, 0.075, 0.11, 7.7);
      for (let j = 0; j < 3; j++)
        box(scene, ink, side * 7.91, 2.48, z + j * 3.48 - 3.46, 0.2, 3.3, 0.19);
    }
  }
  const spot = new T.SpotLight(0xffdb9e, 1450, 24, 0.17, 0.42, 2);
  spot.position.set(-6.4, 5.6, -5);
  spot.target.position.set(7.9, 2, -7);
  scene.add(spot, spot.target);
  const sun = new T.DirectionalLight(0xc8dbff, 2.1);
  sun.position.set(7, 10, 3);
  scene.add(sun, new T.HemisphereLight(0x94baff, 0xb478bc, 1.35));
  return spot;
}

// Buoys and dock equipment belong to the nearby cells. Shared materials and
// unit geometries live with the port and are never disposed by individual cells.
export function quay(ix: number, iz: number) {
  const cell = new T.Group();
  cell.position.z = iz * 16;
  if (ix !== 0) {
    const x = 6.39 * ix;
    for (let i = 0; i < 4; i++) {
      box(cell, ink, x, 0.79, 4 * i - 6, 0.38, 1.84, 0.38, drum);
      box(cell, i % 2 ? amber : aqua, x, 1.54, 4 * i - 6, 0.41, 0.14, 0.41, drum);
    }
    box(cell, ochre, 7.4 * ix, 1.44, 1, 0.86, 0.96, 1.92);
    for (const z of [0.4, 1.6]) box(cell, ink, 7.4 * ix, 1.44, z, 0.91, 1, 0.13);
  }
  return cell;
}
