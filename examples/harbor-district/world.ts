import * as T from '@tide3d/three';
import {
  StaticCluster,
  streamPartition,
  type Level,
  type PartitionCell,
} from '@tide3d/engine';
import { Delivery, NetworkFlow, RoadNetwork } from '@tide3d/engine/kits';
import {
  ForgeCache,
  Materials,
  encodeBakedArchive,
  loadBakedArchive,
} from '@tide3d/engine/forge';

export const CELL_SIZE = 48;
export const GRID_SIDE = 4; // 4x4 = 16 district cells
export const BUILDINGS_PER_CELL = 24; // 16 * 24 = 384 textured buildings
export const TOTAL_BUILDINGS = GRID_SIDE * GRID_SIDE * BUILDINGS_PER_CELL;
export const VEHICLE_COUNT = 400;
export const WALKER_COUNT = 1600;
export const TOTAL_AGENTS = VEHICLE_COUNT + WALKER_COUNT; // 2,000 active agents

export interface BuildingSlot {
  readonly id: string;
  readonly x: number;
  readonly z: number;
  readonly width: number;
  readonly depth: number;
  readonly height: number;
  readonly style: number;
}

// Connected 5x5 city avenue grid spanning [-96, +96] in X and Z.
// Node 0 = (-96, -96) West Depot, Node 24 = (+96, +96) East Terminal.
export function buildCityRoads(): RoadNetwork {
  const nodes: { x: number; z: number }[] = [];
  const edges: [number, number][] = [];
  const span = 5;
  for (let gz = 0; gz < span; gz++) {
    for (let gx = 0; gx < span; gx++) {
      nodes.push({ x: -96 + gx * CELL_SIZE, z: -96 + gz * CELL_SIZE });
    }
  }
  for (let gz = 0; gz < span; gz++) {
    for (let gx = 0; gx < span; gx++) {
      const i = gz * span + gx;
      if (gx + 1 < span) edges.push([i, i + 1]);
      if (gz + 1 < span) edges.push([i, i + span]);
    }
  }
  return new RoadNetwork({ nodes, edges });
}

// Deterministic 384 textured buildings arranged across 16 city blocks, keeping avenues clear.
export function buildCityBuildings(): BuildingSlot[] {
  const items: BuildingSlot[] = [];
  let idx = 0;
  for (let cz = 0; cz < GRID_SIDE; cz++) {
    for (let cx = 0; cx < GRID_SIDE; cx++) {
      const baseX = -96 + cx * CELL_SIZE;
      const baseZ = -96 + cz * CELL_SIZE;
      // 4x6 parcels inside each 48m x 48m city block (6m setback from avenues).
      for (let rz = 0; rz < 4; rz++) {
        for (let rx = 0; rx < 6; rx++) {
          const hash = ((idx * 2654435761) >>> 0) % 1000;
          const x = baseX + 8.5 + rx * 6.2;
          const z = baseZ + 9.0 + rz * 10.0;
          const width = 4.2 + (hash % 14) * 0.1;
          const depth = 5.4 + ((hash >> 3) % 16) * 0.12;
          const height = 4.5 + ((hash >> 5) % 18) * 0.85;
          items.push({
            id: `bldg-${cx}-${cz}-${rx}-${rz}`,
            x,
            z,
            width,
            depth,
            height,
            style: idx % 3,
          });
          idx++;
        }
      }
    }
  }
  return items;
}

function allDirectedEdges(roads: RoadNetwork): [number, number][] {
  const dirs: [number, number][] = [];
  for (const [a, b] of roads.edges) {
    dirs.push([a, b], [b, a]);
  }
  return dirs;
}

export function createVehicles(roads: RoadNetwork, saved?: string): NetworkFlow {
  // 80 directed edges x 5 vehicles/edge = 400 vehicles, evenly spaced along each 48m edge.
  // Agent 0 (`freight-0`) is the tracked oil delivery freighter traveling West(0) -> East(24).
  const dirs = allDirectedEdges(roads);
  const perEdge = VEHICLE_COUNT / dirs.length; // 5
  const agents = Array.from({ length: VEHICLE_COUNT }, (_, i) => {
    const edgeIdx = Math.floor(i / perEdge);
    const slot = i % perEdge;
    const [from, to] = dirs[edgeIdx];
    if (i === 0) {
      return {
        id: 'freight-0',
        from: 0,
        to: 1,
        goal: 24,
        progress: 4.0,
        speed: 4.8,
      };
    }
    const goal = (from + 12) % 25;
    return {
      id: `veh-${i}`,
      from,
      to,
      goal: goal === from ? to : goal,
      progress: 4.0 + slot * 8.5,
      speed: 2.2 + (i % 7) * 0.25,
    };
  });
  return new NetworkFlow(roads, { gap: 2.6, offset: 0.9, agents }, saved);
}

export function createWalkers(roads: RoadNetwork, saved?: string): NetworkFlow {
  // 80 directed edges x 20 walkers/edge = 1,600 walkers, evenly spaced by 2.1m along each 48m edge.
  // The 8 directed edges around central node 12 (0,0) keep >160 walkers + vehicles in view.
  const dirs = allDirectedEdges(roads);
  const perEdge = WALKER_COUNT / dirs.length; // 20
  const agents = Array.from({ length: WALKER_COUNT }, (_, i) => {
    const edgeIdx = Math.floor(i / perEdge);
    const slot = i % perEdge;
    const [from, to] = dirs[edgeIdx];
    return {
      id: `walk-${i}`,
      from,
      to,
      progress: 2.2 + slot * 2.1,
      speed: 0.85 + (i % 7) * 0.1,
    };
  });
  return new NetworkFlow(roads, { gap: 1.5, offset: 1.1, agents }, saved);
}

export function createDelivery(roads: RoadNetwork, saved?: string): Delivery {
  return new Delivery(
    {
      sites: [
        { id: 'west', ...roads.nodes[0], radius: 3.5, stock: 1 },
        { id: 'east', ...roads.nodes[24], radius: 3.5 },
      ],
      orders: [{ id: 'district-oil', carrier: 'freight-0', from: 'west', to: 'east', quantity: 1 }],
    },
    saved,
  );
}

// Bake 3 shared architectural PBR materials into a TFORGE2 BC7 4:1 archive so all
// 384 textured buildings share GPU-direct BC7 textures (zero per-building texture bloat).
export function createDistrictMaterials(level: Level) {
  const cache = level.own(new ForgeCache({ maxTextureBytes: 16 << 20 }));
  const presets = [
    {
      preset: 'paintedSteel' as const,
      recipe: {
        preset: 'paintedSteel',
        repeat: [2, 2] as const,
        physical: false,
        normalScale: 0.85,
        aoIntensity: 0.85,
        side: T.FrontSide,
        color: '#2d5c78',
        rust: 0.28,
        wear: 0.4,
        wetness: 0.0,
        resolution: 128,
        seed: 301,
      },
      presetId: 0,
    },
    {
      preset: 'weatheredConcrete' as const,
      recipe: {
        preset: 'weatheredConcrete',
        repeat: [2, 2] as const,
        physical: false,
        normalScale: 0.85,
        aoIntensity: 0.85,
        side: T.FrontSide,
        color: '#8f939a',
        grime: 0.35,
        cracks: 0.25,
        wetness: 0.0,
        resolution: 128,
        seed: 302,
      },
      presetId: 2,
    },
    {
      preset: 'paintedSteel' as const,
      recipe: {
        preset: 'paintedSteel',
        repeat: [2, 2] as const,
        physical: false,
        normalScale: 0.85,
        aoIntensity: 0.85,
        side: T.FrontSide,
        color: '#9b4436',
        rust: 0.32,
        wear: 0.35,
        wetness: 0.0,
        resolution: 128,
        seed: 303,
      },
      presetId: 0,
    },
  ];
  const entries = presets.map(({ preset, recipe, presetId }) => {
    const maps = Materials.bakeMaps(preset, recipe);
    const plane = maps.size * maps.size * 4;
    const packet = new Uint8Array(plane * 4);
    packet.set(maps.baseColor, 0);
    packet.set(maps.normal, plane);
    packet.set(maps.orm, plane * 2);
    packet.set(maps.coat, plane * 3);
    return {
      key: cache.key('material', recipe),
      preset: presetId,
      resolution: maps.size,
      seed: recipe.seed,
      packet,
    };
  });
  const bc7Archive = encodeBakedArchive(entries, { codec: 'bc7' });
  const loadedArchive = loadBakedArchive(cache, bc7Archive);
  const materials: T.Material[] = presets.map(({ preset, recipe }) =>
    preset === 'paintedSteel'
      ? Materials.paintedSteel({ ...recipe, cache })
      : Materials.weatheredConcrete({ ...recipe, cache }),
  );
  const roofMat = level.own(
    new T.MeshStandardMaterial({ color: 0x323b4c, roughness: 0.82, metalness: 0.12 }),
  );
  const glassMat = level.own(
    new T.MeshStandardMaterial({
      color: 0xffd788,
      emissive: 0x996520,
      roughness: 0.3,
      metalness: 0.2,
    }),
  );
  return {
    cache,
    archiveBytes: bc7Archive.byteLength,
    archiveInfo: loadedArchive,
    facades: materials,
    roofMat,
    glassMat,
  };
}

export function mountDistrictBuildings(level: Level, items: readonly BuildingSlot[]) {
  const palette = createDistrictMaterials(level);
  const box = level.own(new T.BoxGeometry(1, 1, 1));
  const proxyColors = [0x2d5c78, 0x8f939a, 0x9b4436].map((c) =>
    level.own(new T.MeshStandardMaterial({ color: c, roughness: 0.85 })),
  );
  const live = new Map<string, { tier: 'near' | 'far'; count: number }>();

  interface CellPayload {
    tier: 'near' | 'far';
    node?: T.Group;
    cluster?: StaticCluster;
    dispose(): void;
  }

  const prepare = (cell: PartitionCell<BuildingSlot>): CellPayload => {
    if (cell.detail === 'far') {
      // Far HLOD tier: Rust StaticCluster proxy merging building silhouettes.
      const cluster = new StaticCluster(level.root, { minSize: 1.2, bakeColors: false });
      try {
        for (const b of cell.items) {
          const proxyBox = new T.Mesh(box, proxyColors[b.style]);
          proxyBox.position.set(b.x, b.height * 0.5, b.z);
          proxyBox.scale.set(b.width, b.height, b.depth);
          cluster.add(proxyBox);
        }
        return {
          tier: 'far',
          cluster,
          dispose() {
            cluster.dispose();
          },
        };
      } catch (error) {
        cluster.dispose();
        throw error;
      }
    }

    // Near tier: Instanced textured buildings sharing Forge TFORGE2 BC7 4:1 VRAM materials.
    const group = new T.Group();
    const owned: { dispose(): void }[] = [];
    const byStyle: BuildingSlot[][] = [[], [], []];
    for (const b of cell.items) byStyle[b.style].push(b);
    const dummy = new T.Object3D();

    for (let s = 0; s < byStyle.length; s++) {
      const list = byStyle[s];
      if (!list.length) continue;
      const inst = new T.InstancedMesh(box, palette.facades[s], list.length);
      inst.castShadow = true;
      inst.receiveShadow = true;
      for (let i = 0; i < list.length; i++) {
        const b = list[i];
        dummy.position.set(b.x, b.height * 0.5, b.z);
        dummy.scale.set(b.width, b.height, b.depth);
        dummy.updateMatrix();
        inst.setMatrixAt(i, dummy.matrix);
      }
      inst.instanceMatrix.needsUpdate = true;
      group.add(inst);
      owned.push(inst);
    }

    const roofs = new T.InstancedMesh(box, palette.roofMat, cell.items.length);
    const crowns = new T.InstancedMesh(box, palette.glassMat, cell.items.length);
    for (let i = 0; i < cell.items.length; i++) {
      const b = cell.items[i];
      dummy.position.set(b.x, b.height + 0.3, b.z);
      dummy.scale.set(b.width + 0.35, 0.6, b.depth + 0.35);
      dummy.updateMatrix();
      roofs.setMatrixAt(i, dummy.matrix);

      dummy.position.set(b.x, b.height * 0.72, b.z + b.depth * 0.51);
      dummy.scale.set(b.width * 0.68, Math.min(1.4, b.height * 0.22), 0.12);
      dummy.updateMatrix();
      crowns.setMatrixAt(i, dummy.matrix);
    }
    roofs.instanceMatrix.needsUpdate = true;
    crowns.instanceMatrix.needsUpdate = true;
    group.add(roofs, crowns);
    owned.push(roofs, crowns);

    return {
      tier: 'near',
      node: group,
      dispose() {
        group.removeFromParent();
        for (const item of owned) item.dispose();
      },
    };
  };

  const grid = level.own(
    streamPartition<BuildingSlot, CellPayload>({
      origin: [-96, -96],
      cellSize: CELL_SIZE,
      near: 1,
      far: 2,
      concurrency: 2,
      budgetBytes: 8 << 20,
      items,
      bytes: (cell) => (cell.detail === 'near' ? 256 : 64) * 1024,
      async load(cell, request) {
        await Promise.resolve();
        if (request.cancelled) throw Error('Cancelled');
        return prepare(cell);
      },
      mount(cell, payload) {
        if (payload.cluster) payload.cluster.build('far');
        else if (payload.node) level.root.add(payload.node);
        const key = cell.key + ':' + cell.detail;
        live.set(key, { tier: cell.detail, count: cell.items.length });
        return {
          dispose() {
            live.delete(key);
            if (payload.node) payload.node.removeFromParent();
          },
        };
      },
    }),
  );

  return {
    grid,
    palette,
    inspect() {
      let nearCells = 0;
      let farCells = 0;
      let residentBuildings = 0;
      for (const item of live.values()) {
        residentBuildings += item.count;
        if (item.tier === 'near') nearCells++;
        else farCells++;
      }
      return {
        totalBuildings: items.length,
        residentBuildings,
        nearCells,
        farCells,
        bc7ArchiveBytes: palette.archiveBytes,
        bc7Codec: palette.archiveInfo.codec,
        stream: grid.stats,
      };
    },
  };
}
