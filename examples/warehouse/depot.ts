import * as T from '@tide3d/three';
import { sorter } from './sorter';
import { route, pickup, drop, zone, Shift } from './dispatch';

const steel = 0x34475d,
  dark = 0x17283b,
  white = 0xf1f5e2,
  gold = 0xffab23;
const mint = 0x65f8de,
  ice = 0x98e9ff,
  red = 0xff394e;
const cube = new T.BoxGeometry();
const pipe = new T.CylinderGeometry(0.5, 0.5, 1, 10);

// Build the fixed scenery in three instance batches. Use the same inspector-
// visible scene objects on WebGL 2, WebGPU and native hosts.
class Parts {
  private readonly matrices: T.Matrix4[] = [];
  private readonly colors: number[] = [];
  put(
    x: number,
    y: number,
    z: number,
    w: number,
    h: number,
    d: number,
    color: number,
    yaw = 0,
    roll = 0,
    pitch = 0,
  ) {
    const matrix = new T.Matrix4().makeRotationFromEuler(new T.Euler(pitch, yaw, roll, 'YXZ'));
    this.matrices.push(matrix.scale(new T.Vector3(w, h, d)).setPosition(x, y, z));
    this.colors.push(color);
  }
  build(scene: T.Scene, geometry: T.BufferGeometry = cube, lit = false) {
    const material = lit
      ? new T.MeshBasicMaterial()
      : new T.MeshStandardMaterial({ roughness: 0.82 });
    const mesh = new T.InstancedMesh(geometry, material, this.matrices.length);
    this.matrices.forEach((m, i) => {
      mesh.setMatrixAt(i, m);
      mesh.setColorAt(i, new T.Color(this.colors[i]));
    });
    mesh.instanceMatrix.needsUpdate = mesh.instanceColor!.needsUpdate = true;
    mesh.castShadow = mesh.receiveShadow = !lit;
    scene.add(mesh);
  }
}

function markings(scene: T.Scene, metal: Parts, glow: Parts) {
  const strip = (x: number, width: number, color: number, y: number) => {
    const vertices: number[] = [],
      indices: number[] = [];
    const count = 220;
    route.each({ count }, (frame, i) => {
      for (const side of [-1, 1])
        vertices.push(...frame.point(x + (side * width) / 2, y).toArray());
      const a = i * 2,
        b = ((i + 1) % count) * 2;
      indices.push(a, a + 1, b, b, a + 1, b + 1);
    });
    const g = new T.BufferGeometry();
    g.setAttribute('position', new T.Float32BufferAttribute(vertices, 3));
    g.setIndex(indices);
    g.computeVertexNormals();
    const surface = new T.Mesh(g, new T.MeshStandardMaterial({ color, roughness: 0.85 }));
    surface.receiveShadow = true;
    scene.add(surface);
  };
  strip(0, 4.65, 0x2b4055, 0);
  for (const i of [-1, 1]) {
    strip(i * 1.1, 1.72, 0x43596c, 0.008);
    strip(i * 2.11, 0.086, 0xffdb83, 0.012);
    strip(i * 2.28, 0.05, 0x8599a1, 0.013);
  }
  route.each({ count: 60 }, (f) => {
    glow.put(f.position.x, 0.016, f.position.z, 0.05, 0.012, 0.52, 0x91aebd, f.yaw);
    for (const side of [-1, 1]) {
      const p = f.point(side * 2.39);
      metal.put(p.x, 0.025, p.z, 0.17, 0.073, 0.97, dark, f.yaw);
      glow.put(p.x, 0.07, p.z, 0.083, 0.024, 0.45, mint, f.yaw);
    }
  });
  route.each({ count: 13 }, (f) => {
    for (const side of [-1, 1])
      for (const j of [-1, 1]) {
        const p = f.point(side * 1.1 + j * 0.175);
        glow.put(p.x, 0.024, p.z, 0.11, 0.018, 0.48, 0x91b9cb, f.yaw + j * 0.83);
      }
  });
  route.each({ count: 13, start: zone.start, span: zone.end - zone.start }, (f) => {
    const p = f.point(2.71);
    metal.put(p.x, 0, p.z, 0.39, 0.02, 0.24, gold, f.yaw + 0.6);
  });
}

function shelves(parts: Parts, glow: Parts) {
  const box = parts.put.bind(parts);
  const palette = [0xf9ac5e, 0xd98751, 0xfcc685, 0x62c4bf, 0xdb6a47, 0xffac62, 0x5992c0];
  function rack(x: number, z: number, rows: number, bays: number, seed: number) {
    const next = () => (seed = (1664525 * seed + 1013904223) >>> 0) / 4294967296;
    const width = bays * 2.42;
    box(x, 0.13, z, width + 0.22, 0.26, 1.85, dark);
    for (let i = 0; i <= bays; i++) {
      const px = x - width / 2 + i * 2.42;
      for (const face of [-1, 1]) {
        box(px, rows * 0.56 + 0.15, z + face * 0.76, 0.105, rows * 1.12 + 0.3, 0.14, steel);
        box(px, 0.38, z + face * 0.76, 0.2, 0.68, 0.21, gold);
      }
    }
    for (let row = 0; row < rows; row++) {
      const y = 0.31 + row * 1.12;
      box(x, y, z, width + 0.15, 0.14, 1.58, steel);
      box(x, y, z + 0.79, width + 0.24, 0.135, 0.093, 0xf47731);
      for (let bay = 0; bay < bays; bay++) {
        const px = x - width / 2 + (bay + 0.5) * 2.42;
        glow.put(px, y, z + 0.84, 0.32, 0.085, 0.02, white);
        for (const j of [-1, 1]) {
          if (next() < 0.13) continue;
          const h = 0.53 + next() * 0.37,
            w = 0.85 + next() * 0.18;
          const u = px + j * 0.54;
          box(u, y + h / 2 + 0.073, z, w, h, 1.22, palette[Math.floor(next() * palette.length)]);
          box(u, y + h + 0.082, z, 0.125, 0.022, 1.226, 0xffdfa5);
          box(u - w * 0.18, y + h * 0.6, z + 0.617, 0.28, 0.19, 0.016, white);
        }
      }
    }
  }
  rack(0, -2.87, 3, 7, 9);
  rack(-5.35, 0.02, 2, 3, 4);
  rack(5.35, 0.02, 2, 3, 37);
  for (const sign of [-1, 1]) {
    rack(sign * 18.2, -5, 5, 3, 80 + sign);
    rack(sign * 18.2, -1.3, 4, 3, 43 + sign);
    rack(sign * 18.2, 2.4, 3, 3, 90 + sign);
    rack(sign * 18.2, 6.1, 2, 3, 37 + sign);
  }
}

// Back wall with three numbered roll-up docks, ribs and illuminated clerestory.
function hall(parts: Parts, glow: Parts, tubes: Parts) {
  const box = parts.put.bind(parts),
    light = glow.put.bind(glow);
  box(0, -0.23, 0, 54, 0.42, 44, 0x6b8190);
  for (let i = -7; i <= 7; i++) {
    box(i * 3, -0.014, 0, 0.024, 0.007, 40, 0x42546c);
    box(0, -0.013, 3 * i, 51, 0.007, 0.027, 0x42546c);
  }
  box(0, 5.5, -12.6, 52, 11, 0.4, 0x4e6e87);
  box(0, 1, -12.29, 52, 2, 0.18, 0x20364a);
  box(0, 2.1, -12.26, 52, 0.22, 0.21, gold);
  box(0, 6.8, -12.2, 52, 0.4, 0.52, dark);
  for (let x = -24; x <= 24; x += 3) {
    box(x, 5.2, -12, 0.21, 10.4, 0.7, steel);
    light(x + 1.5, 8.5, -12.27, 2.68, 2.8, 0.3, 0x71b6d7);
    light(x + 1.5, 7.6, -12.08, 2.68, 0.76, 0.05, 0x9bd6e8);
    for (let i = 0; i < 3; i++) box(x + i, 8.4, -12, 0.071, 3.25, 0.1, steel);
    box(x, 8.48, -11.94, 3, 0.082, 0.11, steel);
  }
  for (const y of [5.8, 6.2])
    tubes.put(0, y, -11.5, 0.21, 47, 0.21, y > 6 ? steel : 0x8c9c9e, 0, Math.PI / 2);
  for (const j of [-1, 0, 1]) {
    const x = j * 9;
    box(x, 2.6, -11.7, 6.5, 5.2, 0.75, dark);
    for (let i = 0; i < 13; i++)
      box(x, 0.18 + i * 0.33, -11.23, 5.3, 0.305, 0.26, j ? 0x6a8699 : 0x15978e);
    for (const s of [-1, 1]) {
      box(x + s * 2.85, 2.52, -11.16, 0.25, 4.96, 0.34, gold);
      for (let i = 0; i < 4; i++)
        box(x + s * 2.85, i * 0.46 + 0.17, -10.97, 0.26, 0.19, 0.04, dark, 0, 0.38);
      light(x + s * 2.4, 4.72, -11.27, 0.31, 0.16, 0.27, j ? ice : mint);
    }
    light(x, 5.27, -11.19, 4.9, 0.12, 0.26, ice);
    const digit = (x: number, segments: string) => {
      for (const i of segments) {
        const k = Number(i);
        if (k < 3) light(x, 2.7 - k * 0.81, -11.08, 0.97, 0.17, 0.08, white);
        else
          light(x + (k % 2 ? -1 : 1) * 0.415, k < 5 ? 2.3 : 1.49, -11.08, 0.15, 0.78, 0.08, white);
      }
    };
    digit(x - 0.68, '023456');
    digit(x + 0.58, ['46', '01245', '01246'][j + 1]);
  }
}

function bridge(s: number, tint: number, parts: Parts, glow: Parts, tubes: Parts) {
  const { x, z } = route.center(s);
  const box = parts.put.bind(parts),
    light = glow.put.bind(glow);
  // One conveyor feeds each bridge. The outward end is left open to see
  // the load travel over the scanner and land on the cart.
  box(x, 0.72, z - 4.36, 2.26, 1.44, 2.72, dark);
  for (let j = 0; j < 9; j++)
    tubes.put(x, 1.48, z - 5.74 + j * 0.32, 0.24, 1.91, 0.24, 0x8196a4, 0, Math.PI / 2);
  for (const j of [-1, 1]) {
    box(x + j * 1.05, 1.44, z - 4.26, 0.16, 0.34, 3.02, gold);
    box(x + j * 1.05, 2.05, z - 2.94, 0.22, 4.1, 0.48, steel);
    light(x + j * 1.05, 2.86, z - 2.69, 0.11, 1.39, 0.04, tint);
  }
  box(x, 4.02, z - 2.96, 2.6, 0.58, 0.61, dark);
  light(x, 4.05, z - 2.64, 2.07, 0.17, 0.04, tint);
  box(x, 3.83, z - 0.42, 0.38, 0.32, 4.94, steel);
  box(x, 4.02, z - 0.42, 0.16, 0.082, 4.82, gold);
  for (const j of [-1, 1]) light(x + j * 0.19, 3.87, z - 0.4, 0.03, 0.08, 4.74, tint);
  box(x, 3.79, z + 1.93, 0.49, 0.38, 0.52, gold);
  light(x, 3.78, z + 2.21, 0.32, 0.15, 0.04, tint);
  for (const dz of [-4.95, -3.66]) {
    box(x, 2.03, z + dz, 1.03, 0.86, 1.03, 0xf99a48);
    box(x, 2.33, z + dz, 0.19, 0.28, 1.05, 0xffda92);
  }
  for (const dx of [-0.7, 0.7]) light(x + dx, 0.028, z, 0.066, 0.02, 4.05, tint);
}

export function depot(scene: T.Scene) {
  scene.background = new T.Color(0x102438);
  const sun = new T.DirectionalLight(0xffe1bc, 2.1);
  sun.position.set(-11, 19, 9);
  sun.castShadow = true;
  sun.shadow.mapSize.set(2048, 2048);
  Object.assign(sun.shadow.camera, {
    left: -21,
    right: 21,
    top: 20,
    bottom: -20,
    near: 0.5,
    far: 55,
  });
  sun.shadow.camera.updateProjectionMatrix();
  sun.shadow.bias = -0.00028;
  sun.shadow.normalBias = 0.036;
  scene.add(sun, new T.HemisphereLight(0xb5dfff, 0x8797c8, 1.05));
  const parts = new Parts(),
    glow = new Parts(),
    tubes = new Parts();
  hall(parts, glow, tubes);
  shelves(parts, glow);
  markings(scene, parts, glow);
  bridge(pickup, mint, parts, glow, tubes);
  bridge(drop, 0xffb634, parts, glow, tubes);
  for (const x of [-9, 0, 9]) {
    const fill = new T.PointLight(0x5cdaff, 33, 9);
    fill.position.set(x, 4, -9.4);
    scene.add(fill);
  }
  for (const s of [pickup, drop]) {
    const light = new T.PointLight(s === pickup ? mint : gold, 19, 6);
    light.position.copy(route.frame(s).point(-1.3, 3.52));
    scene.add(light);
  }
  const animate = sorter(scene);
  const gate = route.frame(zone.start);
  const post = gate.point(2.75);
  parts.put(post.x, 0.65, post.z, 0.55, 1.3, 0.55, gold);
  parts.put(post.x, 1.35, post.z, 0.6, 0.25, 0.59, dark);
  const signal = new T.Mesh(cube, new T.MeshBasicMaterial());
  signal.position.copy(post).y = 1.6;
  signal.scale.set(0.37, 0.31, 0.37);
  const warning = new T.PointLight(red, 11, 4);
  warning.position.copy(post).y = 1.88;
  const stop = new T.Mesh(cube, signal.material);
  stop.scale.set(2.12, 0.055, 0.19);
  route.pose(stop, zone.start, 1.09, 0.06);
  scene.add(signal, warning, stop);
  parts.build(scene);
  tubes.build(scene, pipe);
  glow.build(scene, cube, true);
  return (shift: Shift) => {
    animate(shift.flow.stats.tick);
    signal.material.color.setHex(shift.closed ? red : mint);
    warning.color.copy(signal.material.color);
    warning.intensity = shift.closed ? 18 + 8 * Math.sin(shift.flow.stats.tick * 0.16) : 7;
  };
}
