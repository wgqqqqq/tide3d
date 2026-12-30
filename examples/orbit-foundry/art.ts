import * as T from '@tide3d/three';
import { StudioLighting, type Level } from '@tide3d/engine';

export const ice = 0x55fdec, gold = 0xffb441, red = 0xff3359;
const tau = 2 * Math.PI;

// A deterministic dust lane and two depths of stars. No canvas or external images.
function sky() {
  const w = 1024, h = 576;
  const pixels = new Uint8Array(w * h * 4);
  let seed = 17;
  function random() {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 4294967296;
  }
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const d = (y - 0.42 * x - 32 * Math.sin(x / 107)) / h;
      const dust = Math.exp(-17 * d * d) * (0.7 + 0.3 * random());
      const star = random() > 0.998 ? 65 + 130 * random() : 0;
      pixels.set([6 + 36 * dust + star, 10 + 14 * dust + star, 28 + 47 * dust + star, 255], (y * w + x) * 4);
    }
  }
  const texture = new T.DataTexture(pixels, w, h);
  texture.colorSpace = T.SRGBColorSpace;
  texture.magFilter = T.LinearFilter;
  texture.needsUpdate = true;
  return texture;
}

export function buildYard(scene: T.Scene, level: Level, sites: readonly (readonly [number, number])[]) {
  scene.background = level.own(sky());
  const rig = level.own(new StudioLighting(scene, { radius: 10, intensity: 0.44 }));
  rig.sun.position.set(-7, 10, -5);
  rig.sun.color.setHex(0xffdab4);
  rig.sun.intensity = 3.2;
  rig.sky.color.setHex(0xadcaff);
  rig.sky.groundColor.setHex(0x604663);
  const rim = new T.DirectionalLight(0x84cdff, 1.05);
  rim.position.set(4, 2, 6);
  level.add(rim);

  const alloy = (color: number, metalness = 0.32) =>
    level.own(new T.MeshStandardMaterial({ color, metalness, roughness: 0.47 }));
  const lamp = (emissive: number, emissiveIntensity = 2) =>
    level.own(new T.MeshStandardMaterial({ color: 0x050817, emissive, emissiveIntensity }));
  const steel = alloy(0x405079), enamel = alloy(0xe2e7f0), brass = alloy(0xcf6434);
  const basalt = alloy(0x403752, 0), black = alloy(0x151832), blue = alloy(0x2261b7);
  const weld = lamp(ice), amber = lamp(gold), laser = lamp(red), reactor = lamp(ice);
  const cube = level.own(new T.BoxGeometry());
  const drum = level.own(new T.CylinderGeometry(1, 1, 1, 12));
  const stone = level.own(new T.DodecahedronGeometry());
  const shard = level.own(new T.OctahedronGeometry());
  const ball = level.own(new T.SphereGeometry(1, 24, 16));

  function group(parent: T.Object3D, x = 0, y = 0, z = 0) {
    const node = new T.Group();
    node.position.set(x, y, z);
    parent.add(node);
    return node;
  }
  function part(parent: T.Object3D, shape: T.BufferGeometry, surface: T.Material,
                x: number, y: number, z: number, w: number, h = w, d = w) {
    const mesh = new T.Mesh(shape, surface);
    mesh.position.set(x, y, z);
    mesh.scale.set(w, h, d);
    mesh.receiveShadow = mesh.castShadow = true;
    parent.add(mesh);
    return mesh;
  }
  function band(parent: T.Object3D, surface: T.Material, y: number, radius: number, width: number) {
    const hoop = level.own(new T.TorusGeometry(radius, width, 6, 96));
    const mesh = part(parent, hoop, surface, 0, y, 0, 1);
    mesh.rotation.x = Math.PI / 2;
    mesh.castShadow = false;
    return mesh;
  }

  const root = level.root;
  const planet = group(root, -12.7, -9, -20);
  planet.rotation.z = -0.24;
  part(planet, ball, alloy(0xb75c72, 0), 0, 0, 0, 4.3);
  for (const r of [5.3, 5.6, 6.2]) band(planet, alloy(0xcf8393), 0, r, r === 5.6 ? 0.18 : 0.06);
  for (let i = 0; i < 55; i++) {
    const a = i * 2.41;
    const r = 10 + i % 7;
    const rock = part(root, stone, basalt, r * Math.cos(a), -6 - i % 6, r * Math.sin(a) - 6,
      0.22 + (i % 11) * 0.07, 0.23 + (i % 5) * 0.1, 0.5);
    rock.rotation.set(a, a * 0.75, 0);
  }

  // Hanging counterweights, docking clamps and a luminous inner seam.
  function dock(x: number, z: number, surface: T.Material) {
    const base = group(root, x, 0, z);
    part(base, stone, basalt, 0, -1.26, 0, 1.55, 1.53, 1.55);
    part(base, drum, black, 0, -0.58, 0, 1.58, 0.64, 1.58);
    part(base, drum, steel, 0, -0.15, 0, 1.44, 0.25, 1.44);
    part(base, drum, black, 0, 0, 0, 0.96, 0.14, 0.96);
    band(base, surface, -0.37, 1.58, 0.037);
    band(base, surface, 0.09, 0.85, 0.036);
    for (let i = 0; i < 6; i++) {
      const leg = group(base);
      leg.rotation.y = i * tau / 6;
      part(leg, cube, i % 2 ? brass : enamel, 0, -0.32, 1.47, 0.46, 0.75, 0.46);
      part(leg, cube, steel, 0, -0.65, 1.47, 0.52, 0.22, 0.52);
      part(leg, cube, black, 0, 0.07, 1.47, 0.22, 0.04, 0.29);
    }
    return base;
  }
  const mines = sites.map(([x, z], index) => {
    const stripe = lamp(gold);
    const base = dock(x, z, stripe);
    level.register('quarry-' + index, base, ['mine']);
    const ore = group(base);
    part(ore, shard, alloy(0xff9d1d, 0.12), 0, 0, 0, 0.46, 0.75, 0.46);
    for (const side of [-1, 1]) {
      part(ore, shard, amber, side * 0.4, -0.17, 0, 0.17, 0.44, 0.17).rotation.z = -side * 0.48;
    }
    const light = new T.PointLight(gold, 3.6, 3);
    light.position.y = 0.97;
    base.add(light);
    return { stripe, ore, light };
  });

  const hearth = dock(0, 0, reactor);
  hearth.scale.setScalar(1.24);
  level.register('foundry', hearth);
  const core = part(hearth, ball, reactor, 0, 0.5, 0, 0.41);
  const gyro = group(hearth, 0, 0.5, 0);
  band(gyro, enamel, 0, 0.67, 0.065).rotation.x = 0.4;
  band(gyro, brass, 0, 0.77, 0.041).rotation.x = -0.44;
  const beacon = new T.PointLight(ice, 7, 5);
  beacon.position.y = 1.13;
  hearth.add(beacon);
  for (const side of [-1, 1]) {
    const wing = group(hearth, side * 1.91, -0.7, 0);
    wing.rotation.z = side * 0.2;
    part(wing, cube, enamel, 0, 0, 0, 1.3, 0.08, 2);
    for (let row = -2; row <= 2; row++) {
      part(wing, cube, blue, 0, 0.055, row * 0.38, 1.22, 0.04, 0.347);
    }
  }
  band(root, lamp(0xae3956, 0.64), -0.33, 3.45, 0.017);
  const sentries = [-1, 1].map(side => {
    const body = group(root);
    part(body, stone, black, 0, 0, 0, 0.42);
    band(body, laser, 0, 0.46, 0.06);
    part(body, ball, laser, 0, 0.26, 0, 0.21);
    for (let i = 0; i < 4; i++) {
      const arm = group(body);
      arm.rotation.y = i * tau / 4;
      part(arm, shard, brass, 0, 0, 0.52, 0.16, 0.16, 0.27);
    }
    return { side, body };
  });

  const tug = level.register('tug', group(root));
  part(tug, stone, enamel, 0, 0, 0, 0.45, 0.32, 0.84);
  part(tug, ball, blue, 0, 0.18, -0.25, 0.31, 0.24, 0.43);
  part(tug, cube, weld, 0, 0.3, -0.43, 0.38, 0.06, 0.08);
  for (const side of [-1, 1]) {
    part(tug, cube, brass, side * 0.49, 0, 0.1, 0.72, 0.13, 0.36).rotation.y = -side * 0.41;
    part(tug, cube, enamel, side * 0.61, 0, 0.19, 0.25, 0.29, 0.81);
    part(tug, cube, black, side * 0.61, 0, 0.56, 0.27, 0.3, 0.14);
    part(tug, shard, weld, side * 0.61, 0, 0.68, 0.12, 0.12, 0.31);
  }
  const freight = part(tug, shard, amber, 0, 0.44, 0.37, 0.27, 0.38, 0.27);
  return { tug, freight, mines, sentries, reactor, beacon, gyro, core };
}
