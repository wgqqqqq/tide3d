import * as T from '@tide3d/three';
import {
  GpuNetworkFlow,
  NetworkFlow,
  type RoadNetwork,
  type NetworkAgentOptions,
} from '@tide3d/engine/kits';

export type Scale = 100 | 10000 | 100000;
export type Workload = {
  count?: Scale;
  copy?: boolean;
  kernel?: boolean;
  serial?: boolean;
  live?: boolean;
  manual?: boolean;
  submitAll?: boolean;
};

// The sample chooses which island gets the detailed scenery and closures.
// Its logical name is independent of its position in the region array.
const centerId = 'center';
export function islands(count: number) {
  const columns = Math.ceil(Math.sqrt(count));
  const center = Math.floor(columns / 2);
  const regions = [{ id: centerId, x: 0, z: 0, speedScale: 1 }];
  for (let i = 0; regions.length < count; i++) {
    const x = (i % columns) - center,
      z = Math.floor(i / columns) - center;
    if (x === 0 && z === 0) continue;
    const speedScale = (86 + ((regions.length * 17) % 28)) / 100;
    regions.push({ id: x + '/' + z, x: x * 224, z: z * 224, speedScale });
  }
  return regions;
}

// A low-detail island is one static instanced tile. Blocks are inset from
// the same 9x9 centre lines used by the simulation.
function blocks() {
  const xyz: number[] = [],
    rgb: number[] = [],
    indices: number[] = [];
  const color = new T.Color();
  function roof(x: number, z: number, w: number, h: number, d: number, y: number, hex: number) {
    const start = xyz.length / 3,
      l = x - w / 2,
      r = x + w / 2,
      f = z + d / 2,
      b = z - d / 2;
    xyz.push(l, y + h, b, l, y + h, f, r, y + h, f, r, y + h, b);
    color.setHex(hex);
    for (let j = 0; j < 4; j++) rgb.push(color.r, color.g, color.b);
    indices.push(start, start + 1, start + 2, start, start + 2, start + 3);
    if (h === 0) return;
    xyz.push(l, y, b, l, y, f, r, y, f, r, y, b);
    for (let j = 0; j < 4; j++) rgb.push(color.r * 0.2, color.g * 0.26, color.b * 0.36);
    for (let j = 0; j < 4; j++) {
      const a = start + j,
        c = start + ((j + 1) % 4);
      indices.push(a, a + 4, c + 4, a, c + 4, c);
    }
  }
  roof(0, 0, 192, 0, 192, -1.8, 0x3bcdd1);
  roof(0, 0, 179, 0, 179, -1, 0xffecb3);
  roof(0, 0, 170, 0, 170, -0.04, 0x203954);
  const palette = [0x53b495, 0xfab683, 0x76cdad, 0xe7cd93, 0x84cada, 0xff885c, 0xa6dbdb];
  for (let k = 0; k < 64; k++) {
    const x = ((k % 8) - 3.5) * 20,
      z = (Math.floor(k / 8) - 3.5) * 20;
    roof(x, z, 13.6, 0, 13.6, 0, 0x6fae84);
    if (k % 11 === 0) continue;
    const high = (k * 31) % 23;
    roof(x, z, 10, high < 14 ? 4 : high, 10, 0.2, palette[k % 7]);
  }
  const g = new T.BufferGeometry();
  g.setAttribute('position', new T.Float32BufferAttribute(xyz, 3));
  g.setAttribute('color', new T.Float32BufferAttribute(rgb, 3));
  g.setIndex(indices);
  return g;
}

export function regionScene(
  scene: T.Scene,
  road: RoadNetwork,
  agents: NetworkAgentOptions[],
  count: number,
  config: Workload,
) {
  const regions = islands(count / agents.length);
  if (config.copy && config.kernel) throw Error('GPU simulation requires a bound mesh');
  const kernel = config.kernel ? new GpuNetworkFlow(road, { agents, regions }) : undefined;
  const cpu = kernel
    ? undefined
    : new NetworkFlow(road, { agents, regions, parallel: !config.serial });
  const flow = kernel ?? cpu!;
  const tiles = new T.InstancedMesh(
    blocks(),
    new T.MeshBasicMaterial({ vertexColors: true }),
    regions.length - 1,
  );
  const transform = new T.Matrix4(),
    color = new T.Color();
  let tile = 0;
  for (const { id, x, z } of regions) {
    if (id === centerId) continue;
    const i = ++tile;
    tiles.setMatrixAt(i - 1, transform.makeTranslation(x, 0, z));
    tiles.setColorAt(
      i - 1,
      color.setHex([0xd6ffe9, 0xffddcc, 0xfffefa, 0xd3eaff][(i * 11 + (i % 7)) % 4]),
    );
  }
  tiles.frustumCulled = false;
  const car = new T.BoxGeometry(1.64, 1.3, 3.35).translate(0, 0.72, 0);
  const colors = new Float32Array(car.attributes.position.count * 3);
  for (let i = 0; i < colors.length / 3; i++) {
    const n = car.attributes.normal;
    color.setHex(
      n.getY(i) > 0.5
        ? 0xffe469
        : n.getZ(i) > 0.5
          ? 0xf85827
          : n.getZ(i) < -0.5
            ? 0xffffdd
            : 0xf59120,
    );
    color.toArray(colors, i * 3);
  }
  car.setAttribute('color', new T.BufferAttribute(colors, 3));
  const cars = new T.InstancedMesh(car, new T.MeshBasicMaterial({ vertexColors: true }), count);
  cars.frustumCulled = false;
  scene.add(tiles, cars);
  if (!config.copy) flow.bind(cars);
  const window = { minX: -110, minZ: -110, maxX: 110, maxZ: 110 };
  let narrowed = false,
    night = false;
  return {
    update(steps: number, edge: number, closeup: boolean, lights: boolean, submitAll: boolean) {
      const local = closeup && !submitAll;
      const view = local ? window : undefined;
      if (steps) flow.advance(steps, { region: centerId, edge }, view);
      else if (local !== narrowed) flow.observe(view);
      if (config.copy && (steps || local !== narrowed || !flow.stats.tick)) cpu!.sync(cars);
      narrowed = local;
      if (night !== lights) {
        night = lights;
        tiles.material.color.setHex(lights ? 0x5b7c9d : 0xffffff);
      }
      return { ...flow.stats, workerCount: cpu?.workerCount ?? 0, submitted: cars.count };
    },
    inspect(mode: 'now' | 'async') {
      return mode === 'async' && kernel
        ? { observation: kernel.inspectAsync() }
        : kernel?.inspect();
    },
    schedule() {
      return { workerLimit: cpu?.workerLimit ?? 0, exportWorkerCount: cpu?.exportWorkerCount ?? 0 };
    },
    dispose() {
      flow.dispose();
      for (const mesh of [tiles, cars]) {
        mesh.removeFromParent();
        mesh.dispose();
        mesh.geometry.dispose();
        mesh.material.dispose();
      }
    },
  };
}

export function overview(camera: T.PerspectiveCamera, count: number, aspect: number) {
  const span = Math.ceil(Math.sqrt(count / 100)) * 224;
  const distance = span * 2.38 * Math.max(1, 1.03 / aspect);
  camera.near = distance * 0.45;
  camera.far = distance * 1.8;
  camera.aspect = aspect;
  camera.position
    .set(0, 1, 0.39)
    .setLength(distance)
    .add(new T.Vector3(-112, 0, -112));
  camera.lookAt(-112, 0, -112);
  camera.updateProjectionMatrix();
}
