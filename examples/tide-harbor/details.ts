import * as T from '@tide3d/three';
import type { Level } from '@tide3d/engine';

// Batch props by material inside each streamed cell. Every piece keeps its
// transform and depth in the ID pass. Only the owner of a cell frees the batch.
export function detailKit(level: Level, black?: T.MeshBasicMaterial) {
  const cube = level.own(new T.BoxGeometry());
  const quad = level.own(new T.PlaneGeometry());
  const metal =
    black ?? level.own(new T.MeshStandardMaterial({ roughness: 0.72, metalness: 0.13 }));
  const tile = black ?? level.own(new T.MeshStandardMaterial({ roughness: 0.91 }));
  const lamp = black ?? level.own(new T.MeshBasicMaterial());
  // Remember shapes and paints, never a cell's instances or world positions.
  // Different facades share a small set of window and trim sizes.
  type Shape = {
    height: number;
    depth: number;
    yaw: number;
    matrix: Float32Array;
    scale: number;
  };
  const shapes = new Map<number, Shape[]>();
  const paints = new Map<number, T.Color>();
  const pose = new T.Object3D();
  function shape(width: number, height: number, depth: number, yaw: number) {
    let list = shapes.get(width);
    if (!list) {
      list = [];
      shapes.set(width, list);
    }
    for (const item of list)
      if (item.height === height && item.depth === depth && item.yaw === yaw) return item;
    pose.scale.set(width, height, depth);
    pose.rotation.y = yaw;
    pose.updateMatrix();
    const matrix = new Float32Array(pose.matrix.elements);
    // Match InstancedMesh.computeBoundingSphere after the Float32 conversion.
    const scale = new T.Matrix4().fromArray(matrix).getMaxScaleOnAxis();
    const item = { height, depth, yaw, matrix, scale };
    list.push(item);
    return item;
  }
  function pigment(rgb: number) {
    let color = paints.get(rgb);
    if (!color) {
      color = new T.Color(rgb);
      paints.set(rgb, color);
    }
    return color;
  }
  return (group: T.Group) => {
    const meshes: T.InstancedMesh[] = [];
    function parts(geometry: T.BufferGeometry, material: T.Material, shadow = false) {
      const items: number[] = [];
      return {
        add(color: number, x: number, y: number, z: number, w: number, h: number, d = 1, yaw = 0) {
          items.push(color, x, y, z, w, h, d, yaw);
        },
        build() {
          if (!items.length) return;
          const inst = new T.InstancedMesh(geometry, material, items.length / 8);
          const m = inst.instanceMatrix.array;
          if (!geometry.boundingSphere) geometry.computeBoundingSphere();
          // Both unit geometries are centred on their local origin.
          const radius = geometry.boundingSphere!.radius;
          const bound = new T.Sphere();
          const piece = new T.Sphere();
          for (let i = 0, k = 0; i < items.length; i += 8, k += 16) {
            const part = shape(items[i + 4], items[i + 5], items[i + 6], items[i + 7]);
            m.set(part.matrix, k);
            m[k + 12] = items[i + 1];
            m[k + 13] = items[i + 2];
            m[k + 14] = items[i + 3];
            if (!black) inst.setColorAt(i / 8, pigment(items[i]));

            // Skip the union for instances already inside the accumulated sphere.
            piece.center.fromArray(m, k + 12);
            piece.radius = radius * part.scale;
            const slack = bound.radius - piece.radius;
            if (slack < 0 || bound.center.distanceToSquared(piece.center) > slack * slack)
              bound.union(piece);
          }
          inst.instanceMatrix.needsUpdate = true;
          if (inst.instanceColor) inst.instanceColor.needsUpdate = true;
          inst.boundingSphere = bound;
          inst.castShadow = !black && shadow;
          inst.receiveShadow = !black && material !== lamp;
          group.add(inst);
          meshes.push(inst);
          items.length = 0;
        },
      };
    }
    const frame = parts(cube, metal, true);
    const paving = parts(cube, tile);
    const lights = parts(cube, lamp);
    const glass = parts(quad, lamp);
    return {
      frame: frame.add,
      paving: paving.add,
      lights: lights.add,
      glass: glass.add,
      build() {
        for (const p of [frame, paving, lights, glass]) p.build();
        return {
          dispose() {
            for (const m of meshes) m.dispose();
          },
        };
      },
    };
  };
}

type Painter = ReturnType<ReturnType<typeof detailKit>>;
type Lot = { x: number; z: number; w: number; d: number; h: number; style: number };

export function finishBuilding(p: Painter, { x, z, w, d, h, style }: Lot) {
  let seed = (Math.round(x * 37 + z * 331) ^ 0x31756) >>> 0;
  function roll() {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 4294967296;
  }
  const trim = [0x508095, 0xc7b6a1, 0xae644a][style];
  const border = [0x28425a, 0x776f69, 0x623f42][style];
  p.frame(border, x, 0.65, z, w + 0.2, 1.3, d + 0.2);
  p.frame(trim, x, h - 0.3, z, w + 0.22, 0.48, d + 0.22);
  p.frame(0x354859, x, h + 0.16, z, w + 0.48, 0.38, d + 0.48);
  p.frame([0x5b7181, 0x958b80, 0x825457][style], x, h + 0.37, z, w - 0.1, 0.14, d - 0.1);
  // Boiler house, skylights and occasional paired ventilation ducts.
  p.frame(border, x - w * 0.22, h + 0.91, z + 0.35, w * 0.38, 0.96, d * 0.53);
  for (let i = -1; i <= 1; i++) {
    p.frame(0x9ba8a2, x - w * 0.22, h + 1.45, z + 0.35 + i * 0.71, w * 0.29, 0.15, 0.43);
    p.lights(
      roll() < 0.45 ? 0xf4c783 : 0x58758b,
      x + w * 0.22,
      h + 0.48,
      z + i * 0.98,
      w * 0.29,
      0.14,
      0.69,
    );
  }
  if (roll() > 0.64) {
    p.frame(0x364b5c, x + w * 0.34, h + 1.95, z - d * 0.35, 0.36, 3.2, 0.36);
    p.lights(0xff6d42, x + w * 0.34, h + 3.63, z - d * 0.35, 0.39, 0.32, 0.39);
  }
  const floors = Math.floor((h - 1.3) / 3.1);
  for (let row = 0; row < floors; row++) {
    const y = 1.2 + ((h - 1.8) * (row + 0.49)) / floors;
    if (style !== 0 || row % 2 === 0) p.frame(border, x, y - 0.96, z, w + 0.17, 0.19, d + 0.17);
    for (let side = 0; side < 4; side++) {
      const angle = Math.PI * side * 0.5;
      const dx = Math.sin(angle),
        dz = Math.cos(angle);
      const width = side % 2 ? d : w;
      const offset = (side % 2 ? w : d) * 0.5 + 0.035;
      const columns = style === 1 ? 4 : 3;
      const occupied = roll() < 0.68;
      for (let i = 0; i < columns; i++) {
        const across = ((i - (columns - 1) / 2) * width * 0.8) / columns;
        const lamp = occupied && roll() < 0.68;
        const shade = lamp
          ? [0xffca79, 0xffe5a2, 0xf59a4d, 0x9adae3][Math.floor(roll() * 4)]
          : [0x253952, 0x46617a, 0x283047][Math.floor(roll() * 3)];
        p.glass(
          shade,
          x + dx * offset + dz * across,
          y,
          z + dz * offset - dx * across,
          (width * (style === 0 ? 0.73 : 0.6)) / columns,
          style === 2 ? 1.65 : 1.25,
          1,
          angle,
        );
      }
    }
  }
}
