import * as T from '@tide3d/three';
import type { Level } from '@tide3d/engine';
import { NetworkFlow, RoadNetwork } from '@tide3d/engine/kits';

export const halfLength = 34;
export const quayZ = 2.12;
export const deck = -0.14;

const colors = [0xf1af37, 0x249a9b, 0xf06347, 0xe6e6cc, 0x8864ac, 0x2492cb];
const count = 97;
const ids = Array.from({ length: count }, (_, i) => 'walker-' + (i + 1));
const coats = new Map(
  ids.map((id, i) => [id, new T.Color(colors[(i * 5 + (i >> 2)) % colors.length])]),
);

// Bake local offsets once. Each visible walker shares the same two draws.
export function figure(parts: number[][]) {
  const positions: number[] = [],
    normals: number[] = [],
    rgb: number[] = [];
  const box = new T.BoxGeometry().toNonIndexed();
  const { position, normal } = box.attributes;
  for (const [x, y, z, w, h, d, hex = 0xffffff] of parts) {
    const { r, g, b } = new T.Color(hex);
    for (let i = 0; i < position.count; i++) {
      positions.push(
        x + position.getX(i) * w,
        deck + y + position.getY(i) * h,
        z + position.getZ(i) * d,
      );
      normals.push(normal.getX(i), normal.getY(i), normal.getZ(i));
      rgb.push(r, g, b);
    }
  }
  const geometry = new T.BufferGeometry();
  geometry.setAttribute('position', new T.Float32BufferAttribute(positions, 3));
  geometry.setAttribute('normal', new T.Float32BufferAttribute(normals, 3));
  geometry.setAttribute('color', new T.Float32BufferAttribute(rgb, 3));
  return geometry;
}

export function footpath() {
  return new RoadNetwork({
    nodes: [
      { x: -halfLength, z: quayZ },
      { x: halfLength, z: quayZ },
    ],
    edges: [[0, 1]],
  });
}
export function walkerFlow(road: RoadNetwork, saved?: string) {
  return new NetworkFlow(
    road,
    {
      gap: 0.46,
      offset: 0.27,
      agents: ids.map((id, i) => ({
        id,
        from: i % 2,
        to: 1 - (i % 2),
        progress: 0.94 + (i >> 1) * 1.37 + (i % 2) * 0.46,
        speed: 0.88 + ((i * 7) % 11) * 0.04,
      })),
    },
    saved,
  );
}
export function promenade(level: Level, flow = level.own(walkerFlow(level.own(footpath())))) {
  function batch(parts: number[][]) {
    const geometry = level.own(figure(parts));
    const material = level.own(new T.MeshStandardMaterial({ vertexColors: true }));
    const group = level.own(new T.InstancedMesh(geometry, material, count));
    group.castShadow = group.receiveShadow = true;
    level.add(group);
    return group;
  }
  const outfits = batch([
    [0, 0.38, 0, 0.34, 0.34, 0.24],
    [0, 0.81, 0, 0.32, 0.11, 0.32],
  ]);
  const details = batch([
    [0, 0.65, 0, 0.25, 0.24, 0.24, 0xffc694],
    [0, 0.76, -0.03, 0.36, 0.04, 0.38, 0xffefbb],
    [0, 0.65, 0.11, 0.26, 0.21, 0.06, 0x502a3a],
    [0.074, 0.11, 0.044, 0.107, 0.22, 0.13, 0x29293f],
    [-0.074, 0.11, -0.044, 0.107, 0.22, 0.13, 0x29293f],
  ]);
  const slots: string[] = [];
  const pose = new T.Matrix4();
  const point = new T.Vector3();
  const ray = new T.Raycaster();

  function draw() {
    // Keep all positions in the Rust simulation. Only copy the current window.
    const visible = flow.sync(outfits, details);
    let changed = false;
    for (let i = 0; i < visible; i++) {
      const id = flow.keyAt(i)!;
      if (slots[i] === id) continue;
      slots[i] = id;
      outfits.setColorAt(i, coats.get(id)!);
      changed = true;
    }
    slots.length = visible;
    if (changed) outfits.instanceColor!.needsUpdate = true;
  }
  draw();

  function hit(test: T.Raycaster) {
    outfits.updateWorldMatrix(true, false);
    details.updateWorldMatrix(true, false);
    const first = test.intersectObjects([outfits, details], false)[0];
    if (first?.instanceId === undefined) return;
    return { id: flow.keyAt(first.instanceId)!, distance: first.distance };
  }
  return {
    ids,
    flow,
    hit,
    submitted: (key: string) => slots.includes(key),
    step(center: number, span: number, wide: boolean) {
      const view = wide
        ? undefined
        : { minX: center - span, maxX: center + span, minZ: 1, maxZ: 3 };
      flow.step(-1, view);
      draw();
    },
    scan(camera: T.PerspectiveCamera) {
      camera.updateMatrixWorld();
      let nearest = Infinity,
        choice: T.Vector2 | undefined;
      for (let i = 0; i < outfits.count; i++) {
        outfits.getMatrixAt(i, pose);
        point.setFromMatrixPosition(pose);
        point.y = deck + 0.38;
        point.project(camera);
        if (Math.abs(point.x) >= Math.min(1, nearest) || Math.abs(point.y) > 1) continue;
        nearest = Math.abs(point.x);
        choice = new T.Vector2(point.x, point.y);
      }
      if (!choice) return;
      ray.setFromCamera(choice, camera);
      return hit(ray)?.id;
    },
    inspect() {
      // Only requested checkpoints inspect the full precision position stream.
      // Verify the current instance pose and its identity after window compaction.
      const walkers = flow.agents.map((a, i) => {
        outfits.getMatrixAt(i, pose);
        point.setFromMatrixPosition(pose);
        if (a.key !== slots[i] || Math.abs(a.x - point.x) > 1e-5 || Math.abs(a.z - point.z) > 1e-5)
          throw Error('Pedestrian identity or position drift');
        return [a.key, Math.round(a.x * 100), Math.round(a.z * 100)];
      });
      return { tick: flow.stats.tick, walkers };
    },
  };
}
