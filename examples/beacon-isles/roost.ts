import * as T from '@tide3d/three';
import type { Level } from '@tide3d/engine';
import type { SquadHit } from '@tide3d/engine/kits';

const orb = new T.IcosahedronGeometry(1, 1);
const feather = new T.OctahedronGeometry(1);
const band = new T.TorusGeometry(1, 0.11, 6, 20);
const palette = new Map<number, T.MeshStandardMaterial>();
const navy = 0x1b2256,
  sky = 0x50ebff,
  gold = 0xffb328,
  orange = 0xf57120,
  cream = 0xfff9ce;
function shape(
  parent: T.Object3D,
  color: number,
  x: number,
  y: number,
  z: number,
  w: number,
  h: number,
  d: number,
  geo: T.BufferGeometry = orb,
) {
  if (!palette.has(color))
    palette.set(color, new T.MeshStandardMaterial({ color, flatShading: true, roughness: 1 }));
  const mesh = new T.Mesh(geo, palette.get(color)!);
  mesh.position.set(x, y, z);
  mesh.scale.set(w, h, d);
  parent.add(mesh);
  return mesh;
}
function bird(small: boolean) {
  const root = new T.Group(),
    body = new T.Group();
  root.add(body);
  const coat = small ? gold : 0x5541bf;
  const wings: T.Group[] = [];
  shape(body, coat, 0, 0, 0, 0.86, 0.96, 0.76);
  shape(body, small ? cream : navy, 0, -0.07, 0.39, 0.71, 0.78, 0.57);
  shape(body, orange, 0, -0.01, 1, 0.23, 0.19, 0.37, feather);
  shape(body, small ? orange : sky, 0, 1.04, 0.1, 0.2, 0.53, 0.18, feather).rotation.x = -0.46;
  for (const side of [-1, 1]) {
    shape(body, small ? navy : gold, side * 0.274, 0.2, 0.899, 0.11, 0.17, 0.072);
    shape(
      body,
      small ? cream : sky,
      side * 0.32,
      0.45,
      0.77,
      0.36,
      0.061,
      0.09,
      feather,
    ).rotation.z = side * 0.53;
    shape(body, orange, side * 0.3, -0.89, 0.18, 0.17, 0.11, 0.27);
    const wing = new T.Group();
    body.add(wing);
    wing.position.set(side * 0.57, 0.14, -0.05);
    const tint = small ? [orange, gold, cream] : [sky, 0x534fee, 0x9e83ff, navy];
    tint.forEach((c, i) => {
      shape(
        wing,
        c,
        side * (0.88 - i * 0.11),
        0.24 - i * 0.255,
        -0.15 * i,
        1.08 - i * 0.095,
        0.25,
        0.3,
        feather,
      ).rotation.z = side * (0.28 - i * 0.19);
    });
    wings.push(wing);
  }
  if (!small) shape(body, sky, 0, 1.45, 0, 0.75, 0.75, 0.75, band).rotation.x = Math.PI / 2;
  else body.scale.setScalar(0.55);
  root.position.set(small ? 16 : 17, 0, small ? 1 : -0.35);
  return {
    root,
    animate(t: number) {
      if (!root.visible) return;
      const phase = t * (small ? 8 : 4.8);
      body.position.y = (small ? 0.86 : 1.9) + 0.16 * Math.sin(phase);
      wings.forEach((w, i) => (w.rotation.z = (i ? 1 : -1) * (0.22 + 0.42 * Math.cos(phase))));
    },
  };
}
export function birds(level: Level, hero: T.Object3D) {
  const boss = bird(false),
    little = bird(true);
  const plume = shape(hero, sky, 0, 0.77, -0.47, 0.68, 0.73, 0.13, feather);
  const bell = shape(hero, gold, 0, 0.9, 0.49, 0.21, 0.25, 0.23);
  const halo = shape(hero, 0x7ce9ef, 0, 0.16, 0, 0.75, 0.75, 0.75, band);
  halo.rotation.x = Math.PI / 2;
  const burst = new T.Group();
  level.add(burst);
  for (let i = 0; i < 10; i++) {
    const a = (i * Math.PI) / 5;
    shape(
      burst,
      i % 2 ? sky : gold,
      Math.cos(a) * 1.4,
      Math.sin(a) * 1.4,
      0,
      0.095,
      0.44,
      0.09,
      feather,
    ).rotation.z = a - Math.PI / 2;
  }
  let flash = 0;
  return {
    thunder: boss.root,
    chick: little.root,
    hit(hits: SquadHit[]) {
      const hit = hits.find((h) => h.from === 'player') ?? hits[0];
      burst.position.copy(level.find(hit.to)!.position);
      burst.position.y = 1.8;
      flash = 0.46;
    },
    animate(t: number, dt: number, back: string | null, ring: boolean) {
      boss.animate(t);
      little.animate(t);
      plume.visible = back === 'plume';
      bell.visible = back === 'bell';
      halo.visible = ring;
      flash = Math.max(0, flash - dt);
      burst.visible = flash > 0;
      burst.rotation.z = t * 3;
      burst.scale.setScalar(1.74 - flash * 2);
    },
  };
}
