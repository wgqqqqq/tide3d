import * as T from '@tide3d/three';
import type { Level, SceneInstance } from '@tide3d/engine';

const paint = (color: number, metalness = 0.15) =>
  new T.MeshStandardMaterial({ color, roughness: 0.55, metalness });
const flat = (color: number) => new T.MeshBasicMaterial({ color });
const night = paint(0x203559, 0.45),
  steel = paint(0x536885, 0.6),
  shell = paint(0xffefd2),
  gold = paint(0xff9930, 0.32),
  red = paint(0xcb3842),
  turf = paint(0x44ba99),
  stone = paint(0x546a99),
  plume = flat(0x70fff6),
  hot = flat(0xff563f),
  light = flat(0xfff0a0),
  bronze = paint(0xbd6342);
const block = new T.BoxGeometry(),
  rock = new T.DodecahedronGeometry(1),
  ring = new T.TorusGeometry(1, 0.085, 8, 36),
  spire = new T.CylinderGeometry(0.92, 0.32, 1, 7),
  orb = new T.SphereGeometry(1, 16, 12);
function piece(
  parent: T.Object3D,
  shape: T.BufferGeometry,
  mat: T.Material,
  x: number,
  y: number,
  z: number,
  w: number,
  h = w,
  d = w,
) {
  const mesh = new T.Mesh(shape, mat);
  mesh.position.set(x, y, z);
  mesh.scale.set(w, h, d);
  mesh.receiveShadow = true;
  mesh.castShadow = parent instanceof T.Group && h > 0.18 && h < 5;
  parent.add(mesh);
  return mesh;
}
function box(
  p: T.Object3D,
  m: T.Material,
  x: number,
  y: number,
  z: number,
  w: number,
  h: number,
  d: number,
) {
  return piece(p, block, m, x, y, z, w, h, d);
}
function group(p: T.Object3D, x: number, y: number, z: number) {
  const g = new T.Group();
  g.position.set(x, y, z);
  p.add(g);
  return g;
}
function island(p: T.Object3D, x: number, y: number, z: number, r: number) {
  piece(p, spire, stone, x, y - r, z, r, 1.94 * r, r);
  piece(p, spire, turf, x, y - 0.12 * r, z, 1.1 * r, r * 0.23, 1.1 * r);
  for (let i = 0; i < 5; i++) {
    const a = i * 2.4;
    piece(
      p,
      rock,
      stone,
      x + 0.71 * r * Math.sin(a),
      y - (0.69 + i * 0.11) * r,
      z + 0.71 * r * Math.cos(a),
      0.33 * r,
      (0.65 + 0.11 * i) * r,
      0.33 * r,
    );
  }
}
function mast(p: T.Object3D, x: number, y: number, z: number, h: number) {
  const root = group(p, x, y, z);
  box(root, night, 0, h * 0.5, 0, 0.15, h, 0.15);
  box(root, bronze, 0, 0.56, 0, 0.46, 1.12, 0.46);
  box(root, shell, 0, 1.05, 0, 0.5, 0.12, 0.5);
  box(root, hot, 0, h * 0.65, 0, 0.58, h * 0.56, 0.1);
  box(root, light, 0, h * 0.84, 0, 0.61, 0.12, 0.12);
  box(root, gold, 0, h, 0, 0.82, 0.12, 0.2);
  piece(root, rock, light, 0, h + 0.35, 0, 0.15, 0.32, 0.15);
}
export function daylight(scene: T.Scene) {
  scene.background = new T.Color(0x91c9ec);
  const band = new Uint8Array(256 * 4);
  const horizon = new T.Color(0xffedc7),
    zenith = new T.Color(0x337dd0);
  for (let i = 0; i < 256; i++) {
    const rgb = horizon
      .clone()
      .lerp(zenith, T.MathUtils.smoothstep(i, 121, 169))
      .convertLinearToSRGB();
    band.set(
      [Math.round(rgb.r * 255), Math.round(rgb.g * 255), Math.round(rgb.b * 255), 255],
      i * 4,
    );
  }
  const sky = new T.DataTexture(band, 1, 256);
  sky.colorSpace = T.SRGBColorSpace;
  sky.magFilter = sky.minFilter = T.LinearFilter;
  sky.needsUpdate = true;
  const dome = new T.Mesh(
    new T.SphereGeometry(105, 32, 28),
    new T.MeshBasicMaterial({ map: sky, side: T.BackSide, fog: false }),
  );
  dome.position.z = -15;
  scene.add(dome);
  scene.fog = new T.Fog(0xffe6d8, 16, 80);
  const sun = new T.DirectionalLight(0xffe3bd, 2.7);
  sun.position.set(-8, 13, 6);
  sun.castShadow = true;
  scene.add(sun, new T.HemisphereLight(0xe4f5ff, 0xffbab0, 1.25));
  // A tiny linear environment probe. The horizon and the sun are authored separately from the sky.
  const pixels = new Uint8Array(64 * 32 * 4);
  for (let j = 0; j < 32; j++)
    for (let i = 0; i < 64; i++) {
      const v = j / 31;
      pixels.set(
        Math.hypot(i - 9, j - 22) < 3
          ? [255, 232, 170, 255]
          : v < 0.5
            ? [26 + v * 45, 33 + v * 60, 58 + v * 60, 255]
            : [171 - 125 * v, 210 - 95 * v, 222, 255],
        4 * (64 * j + i),
      );
    }
  const probe = new T.DataTexture(pixels, 64, 32);
  probe.mapping = T.EquirectangularReflectionMapping;
  probe.needsUpdate = true;
  scene.environment = probe;
  scene.environmentIntensity = 0.57;
  const cloud = flat(0xfff2e6),
    haze = flat(0xe2edff);
  const disk = new T.MeshBasicMaterial({ color: 0xfff5ca, fog: false });
  piece(scene, orb, disk, -27, 15, -81, 7.5);
  for (const radius of [8.6, 9.1]) {
    const arc = new T.TorusGeometry(radius, 0.075, 5, 64);
    piece(scene, arc, disk, -27, 15, -81, 1);
  }
  for (let i = 0; i < 34; i++) {
    const x = (i % 2 ? 1 : -1) * (12 + ((i * 31) % 51)),
      z = 16 - i * 2.5,
      y = 2 + Math.sin(i * 57) * 9;
    piece(scene, rock, haze, x, -17, z, 10, 5, 8);
    piece(scene, rock, cloud, x, y, z, 6, 0.66, 2.1);
    piece(scene, rock, cloud, x + 1, y + 0.45, z, 2.5, 1.25, 2);
  }
  for (let i = 0; i < 14; i++) {
    const x = (i % 2 ? 1 : -1) * (11 + ((i * 7) % 14)),
      z = 2 - i * 4.4,
      y = Math.sin(i * 12.94 + 2) * 5 - 1;
    island(scene, x, y, z, 3 + (i % 3));
    for (let k = -1; k <= 1; k++) {
      const h = (1 + Math.cos(k * 1.8 + i)) * 4 + 1.2;
      box(scene, shell, x + k * 1.48, y + h / 2, z, 1.12, h, 1.24);
      box(scene, bronze, x + k * 1.48, y + h, z, 1.35, 0.42, 1.4);
      box(scene, night, x + k * 1.48, y + h * 0.52, z + 0.63, 0.29, h * 0.85, 0.09);
    }
    mast(scene, x, y, z + 2.2, 3 + (i % 4));
  }
  for (let i = 0; i < 9; i++)
    piece(scene, rock, haze, Math.sin(i) * 36, -6, -71 + (i % 3) * 4, 12, 10 + (i % 5) * 3, 12);
}
export function course(level: Level, stage: SceneInstance) {
  const world = level.root;
  world.traverse((node) => {
    if (node instanceof T.Mesh) {
      node.receiveShadow = true;
      node.castShadow = true;
    }
  });
  function court(id: string) {
    const floor = stage.get(id),
      [w, h, d] = stage.size(id);
    const y = floor.position.y + h / 2,
      z = floor.position.z;
    island(world, 0, y - 0.48, z, w * 0.64);
    box(floor, night, 0, 0, 0, w, h, d);
    for (let i = -2; i <= 2; i++) {
      box(
        world,
        Math.abs(i) === 1 ? steel : shell,
        (i * w) / 5,
        y - 0.048,
        z,
        w / 5 - 0.035,
        0.1,
        d - 0.03,
      );
    }
    for (const side of [-1, 1]) {
      const x = side * w * 0.46;
      if (id === 'arena') mast(world, x, y, z - d / 2 + 0.46, 6.2);
      for (let i = 1; i < d; i += 1.45)
        box(world, steel, side * w * 0.248, y + 0.006, z - d / 2 + i, w * 0.49, 0.008, 0.018);
      box(world, gold, x, y - 0.12, z, 0.19, 0.27, d);
      box(world, night, side * w * 0.083, y + 0.008, z, 0.067, 0.016, d);
      box(world, plume, side * w * 0.3, y + 0.017, z, 0.06, 0.026, d);
      for (let i = 0; i < d - 1; i += 1.3)
        box(
          world,
          night,
          side * w * 0.39,
          y + 0.015,
          z - d / 2 + 1 + i,
          0.45,
          0.03,
          0.1,
        ).rotation.y = side * -0.44;
    }
  }
  court('runway');
  court('dock');
  court('arena');
  const ramp = stage.get('bridge'),
    [, rise, run] = stage.size('bridge');
  const path = group(ramp, 0, 0, 0);
  path.rotation.x = Math.atan2(rise, run);
  const len = Math.hypot(rise, run);
  box(path, night, 0, -0.19, 0, 5, 0.38, len);
  for (let i = -4; i <= 4; i++)
    box(path, steel, 0, -0.04, (i * len) / 9, 4.62, 0.09, len / 9 - 0.035);
  for (const dir of [-1, 1]) {
    box(path, gold, 2.38 * dir, 0.01, 0, 0.22, 0.08, len);
    box(path, plume, 1.99 * dir, 0.02, 0, 0.085, 0.04, len);
    for (let i = -2; i <= 2; i++)
      box(path, light, 0.32 * dir, 0.02, i * 1.1, 0.76, 0.025, 0.13).rotation.y = -dir * 0.54;
  }
  const lift = stage.get('shuttle');
  box(lift, night, 0, 0, 0, 5, 0.56, 4.4);
  box(lift, gold, 0, 0.18, 0, 4.88, 0.21, 4.26);
  for (let i = -3; i <= 3; i++) box(lift, steel, i * 0.64, 0.275, 0, 0.59, 0.035, 3.78);
  for (const r of [1.4, 0.75])
    piece(lift, ring, plume, 0, 0.322, 0, r, r, 0.2).rotation.x = Math.PI / 2;
  for (const dir of [-1, 1]) {
    box(world, steel, dir * 2.92, 1.07, -17.2, 0.2, 0.3, 12.4);
    box(world, plume, dir * 2.92, 1.24, -17.2, 0.12, 0.06, 12.4);
  }
  const wall = stage.get('hurdle'),
    [width, h, d] = stage.size('hurdle');
  box(wall, red, 0, 0, 0, width, h, d);
  for (let i = -14; i <= 14; i++)
    box(wall, light, i * 0.5, 0, d / 2 + 0.01, 0.18, h * 0.88, 0.03).rotation.z = -0.5;
  const shield = stage.get('shield');
  for (let i = -3; i <= 3; i++) box(shield, hot, 0, i * 0.345, 0, 15, 0.039, 0.08);
  for (const x of [-7.25, 7.25]) {
    box(shield, night, x, 0.5, 0, 0.5, 3.25, 0.5);
    box(shield, hot, x, 0.5, 0.25, 0.18, 3, 0.07);
  }
  const exit = stage.get('exit');
  piece(exit, ring, gold, 0, 0, 0, 2.35);
  piece(exit, ring, plume, 0, 0, 0, 2);
  for (let i = 0; i < 12; i++) {
    const a = (i * Math.PI) / 6;
    box(exit, night, 2.37 * Math.sin(a), 2.37 * Math.cos(a), 0, 0.35, 0.71, 0.51).rotation.z = -a;
  }
  const gate = piece(exit, orb, plume, 0, 0, 0, 1.93, 1.93, 0.16);
  const beam = box(world, plume, 0, 0, 0, 0.05, 0.05, 1);
  const drones = level.query('enemy').map((bot, index) => {
    const boss = bot === stage.get('archon');
    const halo = piece(bot, ring, hot, 0, 0, 0.79, 1);
    const lock = piece(bot, ring, plume, 0, 0, 0.88, 0.7, 0.7, 0.25);
    const flash = piece(bot, orb, light, 0, 0, 0.72, 0.34);
    halo.visible = lock.visible = flash.visible = false;
    return { bot, halo, lock, flash, boss, index, home: bot.position.clone(), blink: 0 };
  });
  const seals = level.query('relic').map((node) => ({ node, y: node.position.y }));
  gate.visible = beam.visible = false;
  return { deck: stage.kinematic('shuttle'), gate, exit, beam, drones, seals, shield };
}
