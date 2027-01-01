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
export const GRID_SIDE = 6; // 6x6 = 36 harbor city blocks (288m x 288m)
export const NODE_SPAN = GRID_SIDE + 1; // 7x7 = 49 intersections, 84 undirected / 168 directed lanes
export const HALF_EXTENT = (GRID_SIDE * CELL_SIZE) / 2; // 144m
export const BUILDINGS_PER_CELL = 16; // 36 * 16 = 576 textured BC7 buildings

export interface ScaleTier {
  readonly totalAgents: number;
  readonly vehicles: number;
  readonly walkers: number;
}

export function resolveScaleTier(requested?: number): ScaleTier {
  const allowed = [2000, 5000, 8000, 10000];
  const totalAgents = allowed.includes(requested ?? 0) ? requested! : 10000;
  // Freeze 20% vehicles / 80% pedestrians ratio across every ladder tier.
  const vehicles = Math.round(totalAgents * 0.2);
  const walkers = totalAgents - vehicles;
  return { totalAgents, vehicles, walkers };
}

export interface BuildingSlot {
  readonly id: string;
  readonly x: number;
  readonly z: number;
  readonly width: number;
  readonly depth: number;
  readonly height: number;
  readonly style: number;
}

// Connected 7x7 harbor avenue grid spanning [-144, +144] in X and Z.
// Node 0 = (-144, -144) West Terminal, Node 48 = (+144, +144) East Terminal,
// Node 24 = (0, 0) Central Harbor Plaza.
export function buildHarbor10kRoads(): RoadNetwork {
  const nodes: { x: number; z: number }[] = [];
  const edges: [number, number][] = [];
  for (let gz = 0; gz < NODE_SPAN; gz++) {
    for (let gx = 0; gx < NODE_SPAN; gx++) {
      nodes.push({ x: -HALF_EXTENT + gx * CELL_SIZE, z: -HALF_EXTENT + gz * CELL_SIZE });
    }
  }
  for (let gz = 0; gz < NODE_SPAN; gz++) {
    for (let gx = 0; gx < NODE_SPAN; gx++) {
      const i = gz * NODE_SPAN + gx;
      if (gx + 1 < NODE_SPAN) edges.push([i, i + 1]);
      if (gz + 1 < NODE_SPAN) edges.push([i, i + NODE_SPAN]);
    }
  }
  return new RoadNetwork({ nodes, edges });
}

export function buildHarbor10kBuildings(): BuildingSlot[] {
  const items: BuildingSlot[] = [];
  let idx = 0;
  for (let cz = 0; cz < GRID_SIDE; cz++) {
    for (let cx = 0; cx < GRID_SIDE; cx++) {
      const baseX = -HALF_EXTENT + cx * CELL_SIZE;
      const baseZ = -HALF_EXTENT + cz * CELL_SIZE;
      // 4x4 parcels inside each 48m x 48m block, leaving avenues clear.
      for (let rz = 0; rz < 4; rz++) {
        for (let rx = 0; rx < 4; rx++) {
          const hash = ((idx * 2654435761) >>> 0) % 1000;
          const x = baseX + 9.0 + rx * 10.0;
          const z = baseZ + 9.0 + rz * 10.0;
          const width = 5.4 + (hash % 12) * 0.14;
          const depth = 5.6 + ((hash >> 3) % 12) * 0.14;
          const height = 5.0 + ((hash >> 5) % 20) * 0.9;
          items.push({
            id: `h10k-${cx}-${cz}-${rx}-${rz}`,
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
  for (const [a, b] of roads.edges) dirs.push([a, b], [b, a]);
  return dirs;
}

export function createScaleVehicles(
  roads: RoadNetwork,
  count: number,
  saved?: string,
): NetworkFlow {
  const dirs = allDirectedEdges(roads); // 168 directed lanes, each 48m long
  const perEdge = Math.ceil(count / dirs.length); // <= 12 at 2,000 vehicles
  const spacing = 42.8 / Math.max(1, perEdge); // >= 3.56m > gap (2.0m)
  const agents = Array.from({ length: count }, (_, i) => {
    if (i === 0) {
      return {
        id: 'freight-0',
        from: 0,
        to: 1,
        goal: NODE_SPAN * NODE_SPAN - 1,
        progress: 2.6,
        speed: 5.2,
      };
    }
    const edgeIdx = i % dirs.length;
    const slot = Math.floor(i / dirs.length);
    const [from, to] = dirs[edgeIdx];
    const goal = (from + 19) % (NODE_SPAN * NODE_SPAN);
    return {
      id: `veh-${i}`,
      from,
      to,
      goal: goal === from ? to : goal,
      progress: 2.6 + slot * spacing,
      speed: 2.4 + (i % 7) * 0.25,
    };
  });
  return new NetworkFlow(roads, { gap: 2.0, offset: 0.75, agents }, saved);
}

export function createScaleWalkers(
  roads: RoadNetwork,
  count: number,
  saved?: string,
): NetworkFlow {
  const dirs = allDirectedEdges(roads); // 168 directed lanes, each 48m long
  const perEdge = Math.ceil(count / dirs.length); // <= 48 at 8,000 walkers
  const spacing = 45.6 / Math.max(1, perEdge); // >= 0.95m > gap (0.65m)
  const agents = Array.from({ length: count }, (_, i) => {
    const edgeIdx = i % dirs.length;
    const slot = Math.floor(i / dirs.length);
    const [from, to] = dirs[edgeIdx];
    return {
      id: `walk-${i}`,
      from,
      to,
      progress: 1.0 + slot * spacing,
      speed: 0.85 + (i % 7) * 0.1,
    };
  });
  return new NetworkFlow(roads, { gap: 0.65, offset: 0.48, agents }, saved);
}

export function createScaleDelivery(roads: RoadNetwork, saved?: string): Delivery {
  const last = NODE_SPAN * NODE_SPAN - 1;
  return new Delivery(
    {
      sites: [
        { id: 'west', ...roads.nodes[0], radius: 3.5, stock: 1 },
        { id: 'east', ...roads.nodes[last], radius: 3.5 },
      ],
      orders: [{ id: 'port-oil', carrier: 'freight-0', from: 'west', to: 'east', quantity: 1 }],
    },
    saved,
  );
}

export function mountHarbor10kBuildings(level: Level, items: readonly BuildingSlot[]) {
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
        color: '#255576',
        rust: 0.25,
        wear: 0.38,
        wetness: 0.0,
        resolution: 128,
        seed: 501,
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
        color: '#8c9199',
        grime: 0.32,
        cracks: 0.24,
        wetness: 0.0,
        resolution: 128,
        seed: 502,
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
        color: '#9e4332',
        rust: 0.3,
        wear: 0.35,
        wetness: 0.0,
        resolution: 128,
        seed: 503,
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
  const archiveInfo = loadBakedArchive(cache, bc7Archive);
  const facades: T.Material[] = presets.map(({ preset, recipe }) =>
    preset === 'paintedSteel'
      ? Materials.paintedSteel({ ...recipe, cache })
      : Materials.weatheredConcrete({ ...recipe, cache }),
  );
  const roofMat = level.own(
    new T.MeshStandardMaterial({ color: 0x2d3544, roughness: 0.82, metalness: 0.12 }),
  );
  const glassMat = level.own(
    new T.MeshStandardMaterial({
      color: 0xffd788,
      emissive: 0x996520,
      roughness: 0.3,
      metalness: 0.2,
    }),
  );
  const box = level.own(new T.BoxGeometry(1, 1, 1));
  const proxyColors = [0x255576, 0x8c9199, 0x9e4332].map((c) =>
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
      const cluster = new StaticCluster(level.root, { minSize: 1.4, bakeColors: false });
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
    const group = new T.Group();
    const owned: { dispose(): void }[] = [];
    const byStyle: BuildingSlot[][] = [[], [], []];
    for (const b of cell.items) byStyle[b.style].push(b);
    const dummy = new T.Object3D();
    for (let s = 0; s < byStyle.length; s++) {
      const list = byStyle[s];
      if (!list.length) continue;
      const inst = new T.InstancedMesh(box, facades[s], list.length);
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
    const roofs = new T.InstancedMesh(box, roofMat, cell.items.length);
    const crowns = new T.InstancedMesh(box, glassMat, cell.items.length);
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
      origin: [-HALF_EXTENT, -HALF_EXTENT],
      cellSize: CELL_SIZE,
      near: 1,
      far: 2,
      concurrency: 2,
      budgetBytes: 12 << 20,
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
        bc7ArchiveBytes: bc7Archive.byteLength,
        bc7Codec: archiveInfo.codec,
        stream: grid.stats,
      };
    },
  };
}
