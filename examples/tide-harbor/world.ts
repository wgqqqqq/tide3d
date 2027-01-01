import * as T from '@tide3d/three';
import { type Level, StaticCluster, type PartitionCell, streamPartition } from '@tide3d/engine';
import {
  Assets,
  ForgeCache,
  Geometry,
  MATERIAL_PRESET_IDS,
  Materials,
  encodeBakedArchive,
  loadBakedArchive,
} from '@tide3d/engine/forge';
import { Delivery, type NetworkAgent, NetworkFlow, RoadNetwork } from '@tide3d/engine/kits';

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

export function createHarborWalkers(roads: RoadNetwork, saved?: unknown): NetworkFlow {
  const lanes = directedLanes(roads); // 80 directed lanes
  const gap = 0.36;
  const offset = 0.26;
  const perLane = Math.ceil(WALKER_COUNT / lanes.length);
  const usable = BLOCK_SIZE - gap * 2;
  const stepSpace = usable / perLane;

  const agents: {
    id: string;
    from: number;
    to: number;
    progress: number;
    speed: number;
    goal: number;
  }[] = [];

  for (let i = 0; i < WALKER_COUNT; i++) {
    const laneIdx = i % lanes.length;
    const slot = (i / lanes.length) | 0;
    const [from, to] = lanes[laneIdx];
    const rawGoal = (from + 1 + ((i * 11 + 5) % (roads.nodes.length - 1))) % roads.nodes.length;
    const goal = rawGoal === from ? to : rawGoal;
    agents.push({
      id: `wk-${i}`,
      from,
      to,
      progress: gap + slot * stepSpace,
      speed: 2.1 + (i % 5) * 0.25,
      goal,
    });
  }

  return new NetworkFlow(roads, { offset, gap, agents }, saved as never);
}

// Multi-part articulated port oil tanker / cargo truck geometry (NOT a single cube!)
export function buildTruckGeometry(): T.BufferGeometry {
  const parts: T.BufferGeometry[] = [
    // Lower chassis
    Geometry.box(1.65, 0.36, 3.6).translate(0, 0.42, 0).build(),
    // Forward cab + windshield visor
    Geometry.box(1.56, 1.02, 1.15).bevel(0.08).translate(0, 1.05, 1.12).build(),
    // Cylindrical pressurized oil tank / cargo drum
    Geometry.cylinder(0.68, 0.68, 2.25, 12)
      .rotateX(Math.PI / 2)
      .translate(0, 1.12, -0.58)
      .build(),
    // Four wheel housings
    Geometry.box(0.32, 0.56, 0.64).translate(-0.78, 0.28, 1.05).build(),
    Geometry.box(0.32, 0.56, 0.64).translate(0.78, 0.28, 1.05).build(),
    Geometry.box(0.32, 0.56, 0.64).translate(-0.78, 0.28, -1.05).build(),
    Geometry.box(0.32, 0.56, 0.64).translate(0.78, 0.28, -1.05).build(),
  ];
  const merged = Geometry.merge(parts);
  for (const p of parts) p.dispose();
  return merged;
}

// Multi-part humanoid harbor worker silhouette geometry (NOT a single cube!)
export function buildWalkerGeometry(): T.BufferGeometry {
  const parts: T.BufferGeometry[] = [
    // Legs
    Geometry.box(0.18, 0.68, 0.2).translate(-0.12, 0.34, 0).build(),
    Geometry.box(0.18, 0.68, 0.2).translate(0.12, 0.34, 0).build(),
    // Safety jacket torso
    Geometry.box(0.46, 0.62, 0.28).translate(0, 0.98, 0).build(),
    // Hardhat head
    Geometry.box(0.28, 0.28, 0.28).translate(0, 1.44, 0).build(),
  ];
  const merged = Geometry.merge(parts);
  for (const p of parts) p.dispose();
  return merged;
}

// Encode a 1-based agent ID (1..10,000) into exact 24-bit sRGB color for occlusion ID-map inspection
export function encodeIdColor(id: number, target: T.Color): T.Color {
  const r = ((id >> 16) & 0xff) / 255;
  const g = ((id >> 8) & 0xff) / 255;
  const b = (id & 0xff) / 255;
  return target.setRGB(r, g, b, T.SRGBColorSpace);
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
        const x = cx - 22 + gx * 8.8;
        const z = cz - 19 + gz * 12.6;
        // Keep space around central drawbridge plaza clear so traffic is richly visible
        if (Math.abs(x) < 18 && Math.abs(z) < 22) continue;
        const h = 9 + ((bx * 17 + bz * 31 + i * 13) & 15) * 1.4;
        out.push({
          x,
          z,
          w: 6.2,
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
  const roofMat = idPass
    ? occluderMat
    : level.own(new T.MeshStandardMaterial({ color: 0x262e3c, roughness: 0.85, metalness: 0.15 }));
  const windowMat = idPass
    ? occluderMat
    : level.own(
        new T.MeshStandardMaterial({
          color: 0xffd27a,
          emissive: 0xd98a26,
          emissiveIntensity: 1.4,
          roughness: 0.25,
          metalness: 0.1,
        }),
      );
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
        const roofs = new T.InstancedMesh(box, roofMat, cell.items.length);
        const windows = new T.InstancedMesh(box, windowMat, cell.items.length);
        for (let i = 0; i < cell.items.length; i++) {
          const b = cell.items[i];
          dummy.position.set(b.x, b.h + 0.35, b.z);
          dummy.scale.set(b.w + 0.35, 0.7, b.d + 0.35);
          dummy.updateMatrix();
          roofs.setMatrixAt(i, dummy.matrix);

          dummy.position.set(b.x, b.h * 0.62, b.z);
          dummy.scale.set(b.w + 0.14, 1.05, b.d * 0.55);
          dummy.updateMatrix();
          windows.setMatrixAt(i, dummy.matrix);
        }
        roofs.instanceMatrix.needsUpdate = true;
        windows.instanceMatrix.needsUpdate = true;
        roofs.computeBoundingSphere();
        windows.computeBoundingSphere();
        group.add(roofs, windows);
        owned.push(roofs, windows);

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

export function mountHarborWaterfront(level: Level, roads: RoadNetwork, idPass: boolean) {
  const occluderMat = level.own(new T.MeshBasicMaterial({ color: 0x000000 }));

  // City concrete deck + avenues (bounded right at West/East Pier seawalls)
  const deckGeo = level.own(new T.PlaneGeometry(294, 306));
  deckGeo.rotateX(-Math.PI / 2);
  const deckMat = idPass
    ? occluderMat
    : level.own(new T.MeshStandardMaterial({ color: 0x1b222c, roughness: 0.92, metalness: 0.08 }));
  const deck = new T.Mesh(deckGeo, deckMat);
  deck.position.set(0, 0, 0);
  deck.receiveShadow = !idPass;
  level.add(deck);

  // Surrounding Dusk Harbor Sea (extends east past Lighthouse Pier, south past Quay, west past Refinery)
  const seaGeo = level.own(new T.PlaneGeometry(920, 760));
  seaGeo.rotateX(-Math.PI / 2);
  const seaMat = idPass
    ? occluderMat
    : level.own(
        new T.MeshStandardMaterial({
          color: 0x0e2a44,
          roughness: 0.16,
          metalness: 0.72,
        }),
      );
  const sea = new T.Mesh(seaGeo, seaMat);
  sea.position.set(0, -1.2, 40);
  level.add(sea);

  // Seawall embankments along South Quay, East Lighthouse Pier, and West Refinery Pier
  const quayGeo = level.own(new T.BoxGeometry(300, 2.4, 5));
  const quayMat = idPass
    ? occluderMat
    : level.own(new T.MeshStandardMaterial({ color: 0x3b4450, roughness: 0.9 }));
  const quay = new T.Mesh(quayGeo, quayMat);
  quay.position.set(0, -0.5, 155);
  const sideQuayGeo = level.own(new T.BoxGeometry(5, 2.4, 312));
  const eastQuay = new T.Mesh(sideQuayGeo, quayMat);
  eastQuay.position.set(149, -0.5, 0);
  const westQuay = new T.Mesh(sideQuayGeo, quayMat);
  westQuay.position.set(-149, -0.5, 0);
  level.add(eastQuay, westQuay);
  level.add(quay);

  // Forge freighter, cranes and streetlamps are occluders in both passes.
  {
    const cache = level.own(new ForgeCache());
    const freighter = level.own(
      Assets.freighter({ length: 48, beam: 11, seed: 2026, cache, resolution: 64 }),
    );
    freighter.root.position.set(-48, -0.8, 174);
    freighter.root.rotation.y = Math.PI / 2;
    if (idPass) maskMeshes(freighter.root, occluderMat);
    level.add(freighter.root);

    for (const cx of [-74, 48]) {
      const crane = level.own(
        Assets.crane({ boomLength: 16, height: 18, seed: cx + 500, cache, resolution: 64 }),
      );
      crane.root.position.set(cx, 0, 146);
      if (idPass) maskMeshes(crane.root, occluderMat);
      level.add(crane.root);
    }

    // Glowing warm amber streetlamps along Main Harbor Boulevard (z = -6 and z = +6)
    const poleGeo = level.own(new T.BoxGeometry(0.28, 6.2, 0.28));
    const poleMat = level.own(
      new T.MeshStandardMaterial({ color: 0x384352, metalness: 0.6, roughness: 0.5 }),
    );
    const bulbGeo = level.own(new T.BoxGeometry(0.65, 0.35, 0.65));
    const bulbMat = level.own(
      new T.MeshStandardMaterial({
        color: 0xffe4a0,
        emissive: 0xffb340,
        emissiveIntensity: 2.0,
        roughness: 0.2,
      }),
    );
    const lampXs = [-112, -80, -48, -16, 16, 48, 80, 112];
    const poles = level.own(
      new T.InstancedMesh(poleGeo, idPass ? occluderMat : poleMat, lampXs.length * 2),
    );
    const bulbs = level.own(
      new T.InstancedMesh(bulbGeo, idPass ? occluderMat : bulbMat, lampXs.length * 2),
    );
    const dummy = new T.Object3D();
    let idx = 0;
    for (const lx of lampXs) {
      for (const lz of [-7.5, 7.5]) {
        dummy.position.set(lx, 3.1, lz);
        dummy.updateMatrix();
        poles.setMatrixAt(idx, dummy.matrix);
        dummy.position.set(lx, 6.3, lz);
        dummy.updateMatrix();
        bulbs.setMatrixAt(idx, dummy.matrix);
        idx++;
      }
    }
    poles.instanceMatrix.needsUpdate = true;
    bulbs.instanceMatrix.needsUpdate = true;
    poles.computeBoundingSphere();
    bulbs.computeBoundingSphere();
    level.add(poles, bulbs);
  }

  // One mesh per undirected edge, perpendicular to traffic at its midpoint.
  const gateGeo = level.own(new T.BoxGeometry(1.4, 2.2, 11.5));
  const gateMat = idPass
    ? occluderMat
    : level.own(
        new T.MeshStandardMaterial({
          color: 0xe64532,
          emissive: 0x7c150c,
          emissiveIntensity: 1.1,
          roughness: 0.4,
        }),
      );
  const gates = roads.edges.map(([from, to]) => {
    const a = roads.nodes[from],
      b = roads.nodes[to];
    const gate = new T.Mesh(gateGeo, gateMat);
    gate.position.set((a.x + b.x) / 2, 1.1, (a.z + b.z) / 2);
    gate.rotation.y = Math.atan2(a.z - b.z, b.x - a.x);
    gate.visible = false;
    level.add(gate);
    return gate;
  });

  // East Pier Lighthouse Lantern Core & Rotating Dusk Beam (ONLY ignites after real lamp-oil delivery!)
  const lanternGeo = level.own(new T.SphereGeometry(2.1, 14, 10));
  const lanternMat = level.own(
    new T.MeshStandardMaterial({
      color: 0x454f5e,
      emissive: 0x000000,
      emissiveIntensity: 0,
      roughness: 0.25,
    }),
  );
  const lantern = new T.Mesh(lanternGeo, idPass ? occluderMat : lanternMat);
  lantern.position.set(130.2, 23.8, -13.0);
  level.add(lantern);

  const beamGeo = level.own(new T.ConeGeometry(7.5, 42, 14, 1, true));
  beamGeo.rotateZ(Math.PI / 2);
  beamGeo.translate(21, 0, 0);
  const beamMat = level.own(
    new T.MeshBasicMaterial({
      color: 0xffdf7a,
      transparent: true,
      opacity: 0.28,
      depthWrite: false,
      side: T.DoubleSide,
    }),
  );
  const beam = new T.Mesh(beamGeo, beamMat);
  beam.position.set(130.2, 23.8, -13.0);
  beam.visible = false;
  level.add(beam);

  return {
    setLighthouseLit(lit: boolean, timeSec: number) {
      if (idPass) return;
      if (lit) {
        lanternMat.color.setHex(0xfff1b0);
        lanternMat.emissive.setHex(0xffb830);
        lanternMat.emissiveIntensity = 2.8;
        beam.visible = true;
        beam.rotation.y = timeSec * 0.9;
      } else {
        lanternMat.color.setHex(0x454f5e);
        lanternMat.emissive.setHex(0x000000);
        lanternMat.emissiveIntensity = 0;
        beam.visible = false;
      }
    },
    setClosures(closed: readonly number[]) {
      gates.forEach((gate, edge) => {
        gate.visible = closed.includes(edge);
      });
    },
    visibleGates() {
      return gates.flatMap((gate, edge) => (gate.visible ? [edge] : []));
    },
  };
}
