import * as T from '@tide3d/three';
import { detailKit, finishBuilding } from './details';
import { type Level, StaticCluster, type PartitionCell, streamPartition } from '@tide3d/engine';
import {
  ForgeCache,
  MATERIAL_PRESET_IDS,
  Materials,
  encodeBakedArchive,
  loadBakedArchive,
} from '@tide3d/engine/forge';
import {
  Delivery,
  type NetworkAgent,
  type NetworkAgentOptions,
  NetworkFlow,
  RoadNetwork,
} from '@tide3d/engine/kits';

export const GRID_SIDE = 5;
export const BLOCK_SIZE = 64;
export const COORDS = [-128, -64, 0, 64, 128] as const;

export const VEHICLE_COUNT = 480;
export const WALKER_COUNT = 9520;
export const TOTAL_AGENTS = VEHICLE_COUNT + WALKER_COUNT; // 10,000 active agents

// Row-major nodes. The lighthouse accepts only the mission's lamp oil.
export const HARBOR_SITES = [
  { id: 'west-refinery', name: 'WEST REFINERY', node: 10 },
  { id: 'north-docks', name: 'NORTH DOCKS', node: 2 },
  { id: 'central-quay', name: 'CENTRAL QUAY', node: 12 },
  { id: 'iron-foundry', name: 'IRON FOUNDRY', node: 20 },
  { id: 'customs-yard', name: 'CUSTOMS YARD', node: 22 },
  { id: 'east-lighthouse', name: 'EAST LIGHTHOUSE', node: 14 },
] as const;
type Site = (typeof HARBOR_SITES)[number];
export const [REFINERY, , , , , LIGHTHOUSE] = HARBOR_SITES;
export const SITE_RADIUS = 5;

// Undirected edge indices on 5x5 grid (horizontal edges 0..19: edge = z * 4 + x):
// The 5 west-to-east harbor crossings between x=-64 and x=0 are edges 1, 5, 9 (Main Drawbridge), 13, 17.
export const MAIN_BRIDGE_EDGE = 9;
export const ALL_EASTBOUND_BRIDGES = [1, 5, 9, 13, 17] as const;
export const HERO_TANKER_KEY = 'oil-001';

export interface VehiclePlan {
  readonly key: string;
  readonly orderId: string;
  readonly originSite: Site;
  readonly destinationSite: Site;
  readonly from: number;
  readonly to: number;
  readonly progress: number;
  readonly speed: number;
  readonly driver: string;
  readonly cargo: string;
}

const DRIVERS = [
  'LIN',
  'CHEN',
  'SATO',
  'VANCE',
  'OKAFOR',
  'MENDEZ',
  'KOWALSKI',
  'NOOR',
  'SOREN',
  'ALVAREZ',
  'PARK',
  'ROSSI',
];
const CARGOS = ['STEEL COILS', 'TIMBER', 'PROVISIONS', 'TURBINE PARTS', 'SEA SALT'];

export function manifestForVehicle(plan: VehiclePlan) {
  const { key, driver, cargo, orderId, originSite, destinationSite } = plan;
  return {
    key,
    driver,
    cargo,
    orderId,
    origin: originSite.name,
    originId: originSite.id,
    originNode: originSite.node,
    destination: destinationSite.name,
    destinationId: destinationSite.id,
    destinationNode: destinationSite.node,
    isOilTanker: key === HERO_TANKER_KEY,
  };
}

export function buildHarborRoads(): RoadNetwork {
  const nodes: { x: number; z: number }[] = [];
  for (let z = 0; z < GRID_SIDE; z++) {
    for (let x = 0; x < GRID_SIDE; x++) {
      nodes.push({ x: COORDS[x], z: COORDS[z] });
    }
  }
  const edges: [number, number][] = [];
  // Horizontal edges 0..19
  for (let z = 0; z < GRID_SIDE; z++) {
    for (let x = 0; x < GRID_SIDE - 1; x++) {
      const a = z * GRID_SIDE + x;
      edges.push([a, a + 1]);
    }
  }
  // Vertical edges 20..39
  for (let z = 0; z < GRID_SIDE - 1; z++) {
    for (let x = 0; x < GRID_SIDE; x++) {
      const a = z * GRID_SIDE + x;
      edges.push([a, a + GRID_SIDE]);
    }
  }
  return new RoadNetwork({ nodes, edges });
}

function directedLanes(roads: RoadNetwork): [number, number][] {
  const lanes: [number, number][] = [];
  for (const [a, b] of roads.edges) {
    lanes.push([a, b], [b, a]);
  }
  return lanes;
}

export const VEHICLE_GAP = 1.45;

// Start the shift with trucks already distributed over the city's directed lanes.
// The dispatch site and the first visible lane need not be the same place.
export function buildVehiclePlans(roads: RoadNetwork, count = VEHICLE_COUNT): VehiclePlan[] {
  const lanes = directedLanes(roads);
  const heroLane = lanes.findIndex(([a, b]) => a === REFINERY.node && b === a + 1);
  const spacing = (BLOCK_SIZE - 2 * VEHICLE_GAP) / Math.ceil(count / lanes.length);
  const depots = HARBOR_SITES.filter((s) => s !== LIGHTHOUSE);
  return Array.from({ length: count }, (_, i) => {
    // Swap the first slot with the hero's lane to keep an even population.
    const lane = i === 0 ? heroLane : i === heroLane ? 0 : i % lanes.length;
    const [from, to] = lanes[lane];
    const slot = Math.floor(i / lanes.length);
    const destinations = depots.filter((s) => s.node !== from && s.node !== to);
    const destinationSite = i === 0 ? LIGHTHOUSE : destinations[(i + slot) % destinations.length];
    const origins = HARBOR_SITES.filter((s) => s !== destinationSite);
    const originSite = i === 0 ? REFINERY : origins[(lane + slot) % origins.length];
    const num = String(i + 1).padStart(4, '0');
    return {
      key: i === 0 ? HERO_TANKER_KEY : `veh-${num}`,
      orderId: `ORD-${num}`,
      driver: i === 0 ? 'CAPT. LIN' : DRIVERS[i % DRIVERS.length],
      cargo: i === 0 ? 'LAMP OIL' : CARGOS[i % CARGOS.length],
      originSite,
      destinationSite,
      from,
      to,
      progress: VEHICLE_GAP + slot * spacing + (i === 0 ? 0.4 : 0),
      speed: i === 0 ? 16 : 12.8 + (i % 7) * 0.65,
    };
  });
}

export function createHarborVehicles(roads: RoadNetwork, plans: VehiclePlan[], saved?: unknown) {
  const agents = plans.map(({ key, from, to, progress, speed, destinationSite }) => ({
    id: key,
    from,
    to,
    progress,
    speed,
    goal: destinationSite.node,
  }));
  return new NetworkFlow(
    roads,
    { offset: 1.15, gap: VEHICLE_GAP, agents },
    saved as string | undefined,
  );
}

export function createHarborDelivery(roads: RoadNetwork, plans: VehiclePlan[], saved?: unknown) {
  const sites = HARBOR_SITES.map((site) => ({
    id: site.id,
    ...roads.nodes[site.node],
    radius: SITE_RADIUS,
    stock: plans.filter((p) => p.originSite === site).length,
  }));
  const orders = plans.map(({ key, orderId, originSite, destinationSite }) => ({
    id: orderId,
    carrier: key,
    from: originSite.id,
    to: destinationSite.id,
    quantity: 1,
  }));
  return new Delivery({ sites, orders }, saved as string | undefined);
}

// A closure cannot revoke a lane the vehicle has already entered. Forecast from
// the next junction, using cruise speed even when the truck is queued.
export function liveRoute(roads: RoadNetwork, pose: NetworkAgent, speed: number, closed: number[]) {
  const routeNodes = roads.path(pose.to, pose.goal, closed);
  const blocked = !routeNodes.length && pose.to !== pose.goal;
  const edges = routeNodes.slice(1).map((b, i) => {
    const a = routeNodes[i];
    return roads.edges.findIndex(([u, v]) => (u === a && v === b) || (u === b && v === a));
  });
  const bridges = edges.filter((edge) => ALL_EASTBOUND_BRIDGES.some((b) => b === edge));
  const remainingMeters = blocked
    ? null
    : Math.max(0, BLOCK_SIZE - pose.progress) + Math.max(0, routeNodes.length - 1) * BLOCK_SIZE;
  return {
    routeNodes,
    bridges,
    blocked,
    remainingMeters,
    etaSec: remainingMeters === null ? null : remainingMeters / speed,
    nextClosure: bridges[0] ?? edges[0] ?? null,
  };
}

export const FOOTPATH = 4.4;
export const WALKER_GAP = 0.44;
export const WALKER_OFFSET = 0.31;

// Both sides of every avenue are linked by pedestrian crossings.
export function buildFootpaths() {
  const positions = COORDS.flatMap((v) => [v - FOOTPATH, v + FOOTPATH]);
  const nodes = positions.flatMap((z) => positions.map((x) => ({ x, z })));
  const edges: [number, number][] = [];
  const n = positions.length;
  for (let i = 0; i < nodes.length; i++) {
    if ((i + 1) % n !== 0) edges.push([i, i + 1]);
    if (i + n < nodes.length) edges.push([i, i + n]);
  }
  return new RoadNetwork({ nodes, edges });
}

export function buildWorkerPlans(paths: RoadNetwork) {
  // Distribute by pavement length, including the short crossings. Three
  // quarters choose a city destination and the rest shuttle locally.
  const gap = WALKER_GAP;
  let seed = 488;
  const lanes = directedLanes(paths);
  const lengths = lanes.map(([a, b]) =>
    Math.hypot(paths.nodes[a].x - paths.nodes[b].x, paths.nodes[a].z - paths.nodes[b].z),
  );
  const total = lengths.reduce((a, b) => a + b);
  let distance = 0;
  const agents: NetworkAgentOptions[] = [];
  function rand() {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 4294967296;
  }
  for (const [i, [from, to]] of lanes.entries()) {
    const length = lengths[i];
    distance += length;
    const count = Math.round((WALKER_COUNT * distance) / total) - agents.length;
    for (let j = 0; j < count; j++) {
      const goal =
        rand() < 0.75
          ? (from + 1 + Math.floor(rand() * (paths.nodes.length - 1))) % paths.nodes.length
          : to;
      agents.push({
        id: 'wk-' + agents.length,
        from,
        to,
        goal,
        progress: gap + ((j + 0.5) * (length - 2 * gap)) / count,
        speed: 1.1 + rand() * 1.1,
      });
    }
  }
  return agents;
}

export function createHarborWalkers(paths: RoadNetwork, saved?: unknown) {
  return new NetworkFlow(
    paths,
    { offset: WALKER_OFFSET, gap: WALKER_GAP, agents: buildWorkerPlans(paths) },
    saved as string | undefined,
  );
}

export interface CityBlockBuilding {
  x: number;
  z: number;
  w: number;
  h: number;
  d: number;
  style: 0 | 1 | 2;
}

// Reserve four lots around the plaza. Report the occupied lots from the generated list.
export function buildHarborCityBuildings(): CityBlockBuilding[] {
  const out: CityBlockBuilding[] = [];
  for (let bz = 0; bz < 4; bz++) {
    for (let bx = 0; bx < 4; bx++) {
      const cx = -96 + bx * BLOCK_SIZE;
      const cz = -96 + bz * BLOCK_SIZE;
      for (let i = 0; i < 24; i++) {
        const gx = i % 6;
        const gz = (i / 6) | 0;
        // Leave clear avenue corridor margins along the block perimeter
        const x = bx === 1 ? [-54, -48, -42, -22, -16, -10][gx] : cx - 22 + gx * 8.8;
        const z = cz - 19 + gz * 12.6;
        // Keep space around central drawbridge plaza clear so traffic is richly visible
        if (Math.abs(x) < 13 && Math.abs(z) < 22) continue;
        const h = 9 + ((bx * 17 + bz * 31 + i * 13) & 15) * 1.4;
        out.push({
          x,
          z,
          w: bx === 1 ? 4.8 : 6.2,
          d: 6.2,
          h,
          style: ((bx + bz + i) % 3) as 0 | 1 | 2,
        });
      }
    }
  }
  return out;
}

export interface HarborDistrictView {
  grid: ReturnType<typeof streamPartition>;
  bc7ArchiveBytes: number;
  inspect(): {
    totalBuildings: number;
    nearCells: number;
    nearKeys: string[];
    farCells: number;
    residentBuildings: number;
    cleanupErrors: number;
    failures: { key: string; error: string }[];
  };
}

export function mountHarborCity(
  level: Level,
  buildings: CityBlockBuilding[],
  idPass: boolean,
): HarborDistrictView {
  const cache = level.own(new ForgeCache());
  const presets = [
    {
      preset: 'paintedSteel' as const,
      presetId: MATERIAL_PRESET_IDS.paintedSteel,
      params: {
        color: '#274d6e',
        edgeWear: 0.45,
        rust: 0.34,
        rustStreaks: 0.4,
        resolution: 128,
        seed: 601,
      },
    },
    {
      preset: 'weatheredConcrete' as const,
      presetId: MATERIAL_PRESET_IDS.weatheredConcrete,
      params: {
        color: '#8f97a3',
        staining: 0.45,
        cracks: 0.3,
        wear: 0.25,
        resolution: 128,
        seed: 602,
      },
    },
    {
      preset: 'paintedSteel' as const,
      presetId: MATERIAL_PRESET_IDS.paintedSteel,
      params: {
        color: '#8e3f32',
        edgeWear: 0.45,
        rust: 0.38,
        rustStreaks: 0.35,
        resolution: 128,
        seed: 603,
      },
    },
  ];
  const entries = presets.map((p) => {
    const maps = Materials.bakeMaps(p.preset, p.params);
    const plane = maps.size * maps.size * 4;
    const packet = new Uint8Array(plane * 4);
    packet.set(maps.baseColor, 0);
    packet.set(maps.normal, plane);
    packet.set(maps.orm, plane * 2);
    packet.set(maps.coat, plane * 3);
    return {
      key: cache.key('material', { preset: p.preset, ...p.params }),
      preset: p.presetId,
      resolution: maps.size,
      seed: p.params.seed,
      packet,
    };
  });
  const bc7Archive = encodeBakedArchive(entries, { codec: 'bc7' });
  loadBakedArchive(cache, bc7Archive);

  const occluderMat = level.own(new T.MeshBasicMaterial({ color: 0x000000 }));
  const facades: T.Material[] = idPass
    ? [occluderMat, occluderMat, occluderMat]
    : presets.map((p) =>
        p.preset === 'weatheredConcrete'
          ? Materials.weatheredConcrete({ ...p.params, cache })
          : Materials.paintedSteel({ ...p.params, cache }),
      );
  const kit = detailKit(level, idPass ? occluderMat : undefined);
  const proxyMats = (idPass ? [0x000000, 0x000000, 0x000000] : [0x274d6e, 0x8f97a3, 0x8e3f32]).map(
    (c) =>
      level.own(
        idPass
          ? new T.MeshBasicMaterial({ color: c })
          : new T.MeshStandardMaterial({ color: c, roughness: 0.88 }),
      ),
  );
  const box = level.own(new T.BoxGeometry(1, 1, 1));
  const dummy = new T.Object3D();

  const grid = level.own(
    streamPartition<
      CityBlockBuilding,
      { tier: 'near' | 'far'; node?: T.Group; cluster?: StaticCluster; dispose(): void }
    >({
      cellSize: BLOCK_SIZE,
      origin: [-128, -128],
      near: 1,
      far: 3,
      concurrency: 4,
      items: buildings,
      load: (cell: PartitionCell<CityBlockBuilding>) => {
        if (cell.detail === 'far') {
          const cluster = new StaticCluster(level.root, { minSize: 1.4, bakeColors: false });
          for (const b of cell.items) {
            const m = new T.Mesh(box, proxyMats[b.style]);
            m.position.set(b.x, b.h * 0.5, b.z);
            m.scale.set(b.w, b.h, b.d);
            cluster.add(m);
          }
          return { tier: 'far', cluster, dispose: () => cluster.dispose() };
        }
        const group = new T.Group();
        const owned: { dispose(): void }[] = [];
        const byStyle: CityBlockBuilding[][] = [[], [], []];
        for (const b of cell.items) byStyle[b.style].push(b);
        for (let st = 0; st < 3; st++) {
          const list = byStyle[st];
          if (!list.length) continue;
          const inst = new T.InstancedMesh(box, facades[st], list.length);
          inst.castShadow = !idPass;
          inst.receiveShadow = !idPass;
          for (let i = 0; i < list.length; i++) {
            const b = list[i];
            dummy.position.set(b.x, b.h * 0.5, b.z);
            dummy.scale.set(b.w, b.h, b.d);
            dummy.updateMatrix();
            inst.setMatrixAt(i, dummy.matrix);
          }
          inst.instanceMatrix.needsUpdate = true;
          inst.computeBoundingSphere();
          group.add(inst);
          owned.push(inst);
        }
        const details = kit(group);
        for (const b of cell.items) finishBuilding(details, b);
        owned.push(details.build());

        return {
          tier: 'near',
          node: group,
          dispose() {
            for (const o of owned) o.dispose();
          },
        };
      },
      mount(_cell, payload) {
        payload.cluster?.build('far');
        if (payload.node) level.root.add(payload.node);
        // streamPartition owns the payload and disposes it after detaching.
        return { dispose: () => payload.node?.removeFromParent() };
      },
    }),
  );
  const lots = new Map<string, number>();
  for (const building of buildings) {
    const key = grid.cellAt(building);
    lots.set(key, (lots.get(key) ?? 0) + 1);
  }

  return {
    grid,
    bc7ArchiveBytes: bc7Archive.byteLength,
    inspect() {
      // During an LOD change the replacement mounts before the old view
      // retires. Use the stream's committed set rather than a second key map.
      const { near, far, cleanupErrors, failures } = grid.stats;
      return {
        totalBuildings: buildings.length,
        nearCells: near.length,
        nearKeys: near,
        farCells: far.length,
        residentBuildings: [...near, ...far].reduce((n, key) => n + lots.get(key)!, 0),
        cleanupErrors,
        failures,
      };
    },
  };
}

// Keep depth and transforms intact in the visibility pass, including for
// externally loaded multi-mesh assets. The asset owners retain their resources.
export function maskMeshes(root: T.Object3D, black: T.MeshBasicMaterial) {
  root.traverse((object) => {
    const mesh = object as T.Mesh;
    if (mesh.isMesh) {
      mesh.material = Array.isArray(mesh.material) ? mesh.material.map(() => black) : black;
    }
  });
}
