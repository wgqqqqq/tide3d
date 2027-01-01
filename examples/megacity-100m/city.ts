import * as T from '@tide3d/three';
import { StaticCluster, WorldPartition, streamPartition } from '@tide3d/engine';
import {
  ForgeCache,
  Geometry,
  Materials,
  encodeBakedArchive,
  loadBakedArchive,
} from '@tide3d/engine/forge';

export const GRID_SIDE = 20; // 20 x 20 = 400 partition cells
export const CELL_SIZE = 64;
export const BUILDINGS_PER_CELL = 25; // 5 x 5 per block
export const TOTAL_CELLS = GRID_SIDE * GRID_SIDE;
export const TOTAL_BUILDINGS = TOTAL_CELLS * BUILDINGS_PER_CELL; // 10,000 buildings
export const HALF_EXTENT = (GRID_SIDE * CELL_SIZE) / 2; // 640 m (1,280 m x 1,280 m city)

export type ArchetypeId = 0 | 1 | 2 | 3;

export interface CityBuilding {
  id: number;
  x: number;
  z: number;
  w: number;
  h: number;
  d: number;
  rotY: number;
  archetype: ArchetypeId;
  farColor: number;
}

export interface ArchetypeSpec {
  id: ArchetypeId;
  name: string;
  farColor: number;
  lod0: T.BufferGeometry;
  lod1: T.BufferGeometry;
  lod0Tris: number;
  lod1Tris: number;
  material: T.Material;
}

function hash32(a: number, b: number, c: number): number {
  let x = (Math.imul(a, 374761393) ^ Math.imul(b, 668265263) ^ Math.imul(c, 2147483647)) >>> 0;
  x = Math.imul(x ^ (x >>> 13), 1274126177) >>> 0;
  return (x ^ (x >>> 16)) >>> 0;
}

function rand01(a: number, b: number, c: number): number {
  return hash32(a, b, c) / 4294967296;
}

// Build a genuine >= 10,080-triangle architectural LOD0 unit building (1 x 1 x 1 normalized footprint)
// with dense corrugated cladding panels, beveled floor cornices, corner pilasters, parapet and rooftop HVAC.
function buildLod0Archetype(variant: ArchetypeId): T.BufferGeometry {
  const parts: T.BufferGeometry[] = [];
  // Each wall panel across width 0.98 with spacing ~0.0085 produces ~115 ribs * 24 tris = ~2,760 tris/wall
  // Four walls = ~11,000 tris? Let's tune spacing so total per building is ~10,100-10,600 triangles.
  const wallSpacing = variant === 0 ? 0.0112 : variant === 1 ? 0.0108 : variant === 2 ? 0.011 : 0.0106;
  const wallDepth = variant === 1 ? 0.022 : 0.018;
  const floors = 8 + variant;

  // 1. Stepped beveled plinth
  parts.push(
    Geometry.box(1.04, 0.06, 1.04)
      .bevel(0.012)
      .translate(0, 0.03, 0)
      .build(),
  );

  // 2. Four dense corrugated architectural facade panels (+Z, -Z, +X, -X)
  const makeWall = () =>
    Geometry.box(0.98, 0.88, 0.026)
      .corrugate({ spacing: wallSpacing, depth: wallDepth, bothSides: false })
      .build();

  const front = makeWall();
  front.translate(0, 0.5, 0.485);
  parts.push(front);

  const back = makeWall();
  back.rotateY(Math.PI);
  back.translate(0, 0.5, -0.485);
  parts.push(back);

  const right = makeWall();
  right.rotateY(Math.PI / 2);
  right.translate(0.485, 0.5, 0);
  parts.push(right);

  const left = makeWall();
  left.rotateY(-Math.PI / 2);
  left.translate(-0.485, 0.5, 0);
  parts.push(left);

  // 3. Structural floor slab cornices + corner pilasters (beveled)
  for (let f = 1; f <= floors; f++) {
    const y = 0.06 + (f / (floors + 0.5)) * 0.88;
    parts.push(
      Geometry.box(1.025, 0.022, 1.025)
        .bevel(0.005)
        .translate(0, y, 0)
        .build(),
    );
  }
  const corners: [number, number][] = [
    [-0.49, -0.49],
    [0.49, -0.49],
    [-0.49, 0.49],
    [0.49, 0.49],
  ];
  for (const [cx, cz] of corners) {
    parts.push(
      Geometry.box(0.065, 0.94, 0.065)
        .bevel(0.01)
        .translate(cx, 0.5, cz)
        .build(),
    );
  }

  // 4. Rooftop parapet + mechanical penthouse + cylindrical HVAC cooling towers
  parts.push(
    Geometry.box(1.03, 0.055, 1.03)
      .bevel(0.01)
      .translate(0, 0.97, 0)
      .build(),
  );
  parts.push(
    Geometry.box(0.46, 0.09, 0.36)
      .bevel(0.012)
      .translate(variant % 2 === 0 ? -0.14 : 0.14, 1.04, -0.12)
      .build(),
  );
  const stackCount = variant === 2 ? 3 : 2;
  for (let s = 0; s < stackCount; s++) {
    const sx = -0.22 + s * 0.22;
    parts.push(
      Geometry.cylinder(0.075, 0.085, 0.11, 24)
        .translate(sx, 1.05, 0.22)
        .build(),
    );
  }

  const merged = Geometry.merge(parts);
  for (const p of parts) p.dispose();
  return merged;
}

// Mid-range LOD1 architectural mesh (~124 triangles) preserving silhouette and UVs for BC7 textures.
function buildLod1Archetype(variant: ArchetypeId): T.BufferGeometry {
  const parts: T.BufferGeometry[] = [
    Geometry.box(1.03, 0.06, 1.03).translate(0, 0.03, 0).build(),
    Geometry.box(0.98, 0.88, 0.98).bevel(0.025).translate(0, 0.5, 0).build(),
    Geometry.box(1.02, 0.05, 1.02).translate(0, 0.965, 0).build(),
    Geometry.box(0.44, 0.08, 0.34)
      .translate(variant % 2 === 0 ? -0.14 : 0.14, 1.03, -0.12)
      .build(),
    Geometry.cylinder(0.075, 0.085, 0.1, 8).translate(0.18, 1.04, 0.22).build(),
  ];
  const merged = Geometry.merge(parts);
  for (const p of parts) p.dispose();
  return merged;
}

export function generateCityBuildings(): CityBuilding[] {
  const buildings: CityBuilding[] = [];
  const farColors = [0x8b95a3, 0x355c7d, 0x8e4234, 0x6c7a89];
  let id = 0;

  for (let cz = 0; cz < GRID_SIDE; cz++) {
    for (let cx = 0; cx < GRID_SIDE; cx++) {
      const cellMinX = -HALF_EXTENT + cx * CELL_SIZE;
      const cellMinZ = -HALF_EXTENT + cz * CELL_SIZE;
      const centerDist = Math.hypot(cx - (GRID_SIDE - 1) / 2, cz - (GRID_SIDE - 1) / 2);
      const skylineBoost = Math.max(0, 1 - centerDist / 11);

      for (let gz = 0; gz < 5; gz++) {
        for (let gx = 0; gx < 5; gx++) {
          const lx = 7.4 + gx * 12.3 + (rand01(cx, cz, id * 3 + 1) - 0.5) * 1.4;
          const lz = 7.4 + gz * 12.3 + (rand01(cx, cz, id * 3 + 2) - 0.5) * 1.4;
          const w = 7.4 + rand01(cx, cz, id * 5 + 3) * 2.8;
          const d = 7.4 + rand01(cx, cz, id * 5 + 4) * 2.8;
          const baseH = 9 + rand01(cx, cz, id * 7 + 5) * 18;
          const h = baseH + skylineBoost * (12 + rand01(cx, cz, id * 7 + 6) * 22);
          const archetype = (hash32(cx, cz, id) & 3) as ArchetypeId;
          const rotY = ((hash32(cx + 17, cz + 31, id) & 3) * Math.PI) / 2;

          buildings.push({
            id: id++,
            x: cellMinX + lx,
            z: cellMinZ + lz,
            w,
            h,
            d,
            rotY,
            archetype,
            farColor: farColors[archetype],
          });
        }
      }
    }
  }
  return buildings;
}

export interface MegacityController {
  root: T.Group;
  archetypes: ArchetypeSpec[];
  bc7ArchiveBytes: number;
  totalBuildings: number;
  totalSourceTriangles: number;
  update(focus: [number, number]): void;
  pump(budget?: number): void;
  summary(): {
    sourceTriangles: number;
    residentTriangles: number;
    lod0Cells: number;
    lod1Cells: number;
    lod2Cells: number;
  };
  inspect(camera: T.PerspectiveCamera): {
    totalBuildings: number;
    totalCells: number;
    sourceTriangles: number;
    lod0Cells: number;
    lod1Cells: number;
    lod2Cells: number;
    unloadedCells: number;
    lod0Buildings: number;
    lod1Buildings: number;
    lod2Buildings: number;
    residentBuildings: number;
    residentSourceTriangles: number;
    residentTriangles: number;
    submittedMeshes: number;
    submittedTriangles: number;
    frustumCulledMeshes: number;
    frustumCulledTriangles: number;
    hlodCompressionRatio: number;
    innerLoaded: number;
    innerRetired: number;
    outerLoaded: number;
    outerRetired: number;
  };
  dispose(): void;
}

export function createMegacity(buildings: CityBuilding[]): MegacityController {
  const cache = new ForgeCache();
  const root = new T.Group();
  root.name = 'megacity-100m';

  // Bake 4 architectural PBR materials into a single BC7 TFORGE2 archive (4:1 GPU VRAM)
  const matDefs = [
    {
      name: 'concrete-tower',
      preset: 'weatheredConcrete' as const,
      presetId: 1,
      params: { color: '#9ca5b0', staining: 0.45, cracks: 0.35, wear: 0.3, resolution: 128, seed: 4101 },
      farColor: 0x8b95a3,
    },
    {
      name: 'maritime-depot',
      preset: 'paintedSteel' as const,
      presetId: 0,
      params: { color: '#2b5478', edgeWear: 0.45, rust: 0.32, rustStreaks: 0.4, resolution: 128, seed: 4202 },
      farColor: 0x355c7d,
    },
    {
      name: 'oxide-foundry',
      preset: 'paintedSteel' as const,
      presetId: 0,
      params: { color: '#8f3f31', edgeWear: 0.5, rust: 0.42, rustStreaks: 0.35, resolution: 128, seed: 4303 },
      farColor: 0x8e4234,
    },
    {
      name: 'steel-office',
      preset: 'galvanizedSteel' as const,
      presetId: 2,
      params: { color: '#798796', patina: 0.35, wear: 0.25, resolution: 128, seed: 4404 },
      farColor: 0x6c7a89,
    },
  ];

  const entries = matDefs.map((m) => {
    const maps = Materials.bakeMaps(m.preset, m.params);
    const plane = maps.size * maps.size * 4;
    const packet = new Uint8Array(plane * 4);
    packet.set(maps.baseColor, 0);
    packet.set(maps.normal, plane);
    packet.set(maps.orm, plane * 2);
    packet.set(maps.coat, plane * 3);
    return {
      key: cache.key('material', { preset: m.preset, ...m.params }),
      preset: m.presetId,
      resolution: maps.size,
      seed: m.params.seed,
      packet,
    };
  });
  const archive = encodeBakedArchive(entries, { codec: 'bc7' });
  const bc7ArchiveBytes = archive.byteLength;
  loadBakedArchive(cache, archive);

  const archetypes: ArchetypeSpec[] = matDefs.map((m, i) => {
    const id = i as ArchetypeId;
    const lod0 = buildLod0Archetype(id);
    const lod1 = buildLod1Archetype(id);
    const material =
      m.preset === 'weatheredConcrete'
        ? Materials.weatheredConcrete({ ...m.params, cache })
        : m.preset === 'galvanizedSteel'
          ? Materials.galvanizedSteel({ ...m.params, cache })
          : Materials.paintedSteel({ ...m.params, cache });
    return {
      id,
      name: m.name,
      farColor: m.farColor,
      lod0,
      lod1,
      lod0Tris: Geometry.triangleCount(lod0),
      lod1Tris: Geometry.triangleCount(lod1),
      material,
    };
  });

  // Compute exact total source triangle count across all 10,000 buildings
  let totalSourceTriangles = 0;
  for (const b of buildings) {
    totalSourceTriangles += archetypes[b.archetype].lod0Tris;
  }

  interface MeshEntry {
    mesh: T.Object3D;
    boundsSphere: T.Sphere;
    triangles: number;
    tier: 0 | 1 | 2;
    buildings: number;
    sourceTriangles: number;
  }
  const activeEntries = new Set<MeshEntry>();
  let lod0Cells = 0;
  let lod1Cells = 0;
  let lod2Cells = 0;
  let residentTrianglesLive = 0;

  const dummy = new T.Object3D();
  const proxyGeo = new T.BoxGeometry(1, 1, 1);
  const farMaterials = [0x8b95a3, 0x355c7d, 0x8e4234, 0x6c7a89].map(
    (c) => new T.MeshStandardMaterial({ color: c, roughness: 0.9, metalness: 0.1 }),
  );

  // Persistent GPU-resident LOD0 InstancedMesh pools (one per >=10k-tri archetype, capacity 25).
  // Reusing the GPU vertex/index buffers when the hero LOD0 cell crosses a partition boundary
  // updates only <=25 instance matrices (1.6 KiB) instead of re-packing 44,000+ vertices in JS.
  const lod0Pools = archetypes.map((spec) => {
    const mesh = new T.InstancedMesh(spec.lod0, spec.material, BUILDINGS_PER_CELL);
    mesh.count = 0;
    mesh.visible = false;
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    root.add(mesh);
    return mesh;
  });
  // Per-building distance-adaptive LOD0 promotion: inside the active near cell(s), promote
  // buildings within LOD0_PROMOTE_RADIUS of the focus point to full >=10k-tri LOD0 while
  // seamlessly keeping peripheral buildings in the LOD1 BC7 pool (real AAA hybrid HLOD + actor LOD).
  const LOD0_PROMOTE_RADIUS = 38;
  let currentHeroItems: CityBuilding[] = [];
  let heroLod0BuildingsCount = 0;
  let heroLod0TrisCount = 0;
  let heroLod1DemotedItems: CityBuilding[] = [];
  let lastPromoteKey = '';

  function syncHeroLod0(fx: number, fz: number) {
    // Quantize promotion updates to an 8 m grid so steady frames do zero matrix rewrites
    const qx = Math.round(fx / 8);
    const qz = Math.round(fz / 8);
    const key = `${qx},${qz}:${currentHeroItems.length}`;
    if (key === lastPromoteKey) return;
    lastPromoteKey = key;

    const r2 = LOD0_PROMOTE_RADIUS * LOD0_PROMOTE_RADIUS;
    const promoted: CityBuilding[][] = [[], [], [], []];
    const demoted: CityBuilding[] = [];
    let pCount = 0;
    let pTris = 0;

    for (const b of currentHeroItems) {
      const dx = b.x - fx;
      const dz = b.z - fz;
      if (dx * dx + dz * dz <= r2) {
        promoted[b.archetype].push(b);
        pCount++;
        pTris += archetypes[b.archetype].lod0Tris;
      } else {
        demoted.push(b);
      }
    }
    // Guarantee at least the 6 closest buildings are always full LOD0 even at cell corners
    if (pCount < Math.min(6, currentHeroItems.length)) {
      demoted.sort(
        (a, b) =>
          (a.x - fx) * (a.x - fx) +
          (a.z - fz) * (a.z - fz) -
          ((b.x - fx) * (b.x - fx) + (b.z - fz) * (b.z - fz)),
      );
      while (pCount < Math.min(6, currentHeroItems.length) && demoted.length > 0) {
        const b = demoted.shift()!;
        promoted[b.archetype].push(b);
        pCount++;
        pTris += archetypes[b.archetype].lod0Tris;
      }
    }

    for (let a = 0; a < 4; a++) {
      const list = promoted[a];
      const mesh = lod0Pools[a];
      mesh.count = list.length;
      mesh.visible = list.length > 0;
      for (let i = 0; i < list.length; i++) {
        const b = list[i];
        dummy.position.set(b.x, 0, b.z);
        dummy.rotation.set(0, b.rotY, 0);
        dummy.scale.set(b.w, b.h, b.d);
        dummy.updateMatrix();
        mesh.setMatrixAt(i, dummy.matrix);
      }
      mesh.instanceMatrix.needsUpdate = true;
      if (list.length > 0) mesh.computeBoundingSphere();
    }

    residentTrianglesLive -= heroLod0TrisCount;
    heroLod0BuildingsCount = pCount;
    heroLod0TrisCount = pTris;
    residentTrianglesLive += heroLod0TrisCount;
    heroLod1DemotedItems = demoted;
    const dCounts = [0, 0, 0, 0];
    for (const b of demoted) {
      const a = b.archetype;
      const mesh = heroDemotedPools[a];
      const idx = dCounts[a]++;
      dummy.position.set(b.x, 0, b.z);
      dummy.rotation.set(0, b.rotY, 0);
      dummy.scale.set(b.w, b.h, b.d);
      dummy.updateMatrix();
      mesh.setMatrixAt(idx, dummy.matrix);
    }
    for (let a = 0; a < 4; a++) {
      const mesh = heroDemotedPools[a];
      mesh.count = dCounts[a];
      mesh.visible = dCounts[a] > 0;
      mesh.instanceMatrix.needsUpdate = true;
      if (dCounts[a] > 0) mesh.computeBoundingSphere();
    }
  }

  // Persistent GPU-resident LOD1 InstancedMesh pools (one per archetype across all 24 mid-range cells).
  // Collapses 24 cells x 4 archetypes = 96 draw calls into just 4 persistent draw calls!
  const lod1Pools = archetypes.map((spec) => {
    const mesh = new T.InstancedMesh(spec.lod1, spec.material, 25 * BUILDINGS_PER_CELL);
    mesh.count = 0;
    mesh.visible = false;
    mesh.castShadow = false;
    mesh.receiveShadow = true;
    root.add(mesh);
    return mesh;
  });
  // Dedicated tiny pool (<=25 instances) for peripheral buildings inside the hero cell so
  // intra-cell distance promotion updates <=19 matrices without rewriting the 600-building LOD1 pools.
  const heroDemotedPools = archetypes.map((spec) => {
    const mesh = new T.InstancedMesh(spec.lod1, spec.material, BUILDINGS_PER_CELL);
    mesh.count = 0;
    mesh.visible = false;
    mesh.castShadow = false;
    mesh.receiveShadow = true;
    root.add(mesh);
    return mesh;
  });
  const lod1CellsMap = new Map<string, CityBuilding[]>();
  let lod1Dirty = false;

  function syncLod1Pools() {
    if (!lod1Dirty) return;
    lod1Dirty = false;
    const counts = [0, 0, 0, 0];
    const emit = (items: CityBuilding[]) => {
      for (const b of items) {
        const a = b.archetype;
        const mesh = lod1Pools[a];
        const idx = counts[a]++;
        dummy.position.set(b.x, 0, b.z);
        dummy.rotation.set(0, b.rotY, 0);
        dummy.scale.set(b.w, b.h, b.d);
        dummy.updateMatrix();
        mesh.setMatrixAt(idx, dummy.matrix);
      }
    };
    for (const items of lod1CellsMap.values()) emit(items);
    for (let a = 0; a < 4; a++) {
      const mesh = lod1Pools[a];
      mesh.count = counts[a];
      mesh.visible = counts[a] > 0;
      mesh.instanceMatrix.needsUpdate = true;
      if (counts[a] > 0) mesh.computeBoundingSphere();
    }
  }

  function computeCellSphere(items: CityBuilding[]): T.Sphere {
    let minX = Infinity,
      maxX = -Infinity,
      minZ = Infinity,
      maxZ = -Infinity,
      maxH = 0;
    for (const b of items) {
      if (b.x - b.w * 0.5 < minX) minX = b.x - b.w * 0.5;
      if (b.x + b.w * 0.5 > maxX) maxX = b.x + b.w * 0.5;
      if (b.z - b.d * 0.5 < minZ) minZ = b.z - b.d * 0.5;
      if (b.z + b.d * 0.5 > maxZ) maxZ = b.z + b.d * 0.5;
      if (b.h > maxH) maxH = b.h;
    }
    const cx = (minX + maxX) * 0.5;
    const cy = maxH * 0.5;
    const cz = (minZ + maxZ) * 0.5;
    const r = Math.hypot((maxX - minX) * 0.5, cy, (maxZ - minZ) * 0.5);
    return new T.Sphere(new T.Vector3(cx, cy, cz), r);
  }

  function mountLod0Cell(items: CityBuilding[]) {
    currentHeroItems = items;
    lastPromoteKey = '';
    lod0Cells++;

    return {
      dispose() {
        lod0Cells--;
        if (lod0Cells === 0) {
          currentHeroItems = [];
          heroLod1DemotedItems = [];
          residentTrianglesLive -= heroLod0TrisCount;
          heroLod0BuildingsCount = 0;
          heroLod0TrisCount = 0;
          lastPromoteKey = '';
          lod1Dirty = true;
          for (const mesh of lod0Pools) {
            mesh.count = 0;
            mesh.visible = false;
          }
          for (const mesh of heroDemotedPools) {
            mesh.count = 0;
            mesh.visible = false;
          }
        }
      },
    };
  }

  function mountInstancedCell(items: CityBuilding[], tier: 0 | 1, key: string) {
    if (tier === 0) return mountLod0Cell(items);
    let tris = 0;
    let sourceTris = 0;
    for (const b of items) {
      tris += archetypes[b.archetype].lod1Tris;
      sourceTris += archetypes[b.archetype].lod0Tris;
    }
    const entry: MeshEntry = {
      mesh: root,
      boundsSphere: computeCellSphere(items),
      triangles: tris,
      tier: 1,
      buildings: items.length,
      sourceTriangles: sourceTris,
    };
    lod1CellsMap.set(key, items);
    lod1Dirty = true;
    activeEntries.add(entry);
    residentTrianglesLive += tris;
    lod1Cells++;

    return {
      dispose() {
        lod1CellsMap.delete(key);
        lod1Dirty = true;
        activeEntries.delete(entry);
        residentTrianglesLive -= tris;
        lod1Cells--;
      },
    };
  }

  function mountFarHlodCell(items: CityBuilding[]) {
    const clusterRoot = new T.Group();
    const cluster = new StaticCluster(clusterRoot, { minSize: 1.4, bakeColors: false });
    let sourceTris = 0;
    for (const b of items) {
      sourceTris += archetypes[b.archetype].lod0Tris;
      const m = new T.Mesh(proxyGeo, farMaterials[b.archetype]);
      m.position.set(b.x, b.h * 0.5, b.z);
      m.rotation.y = b.rotY;
      m.scale.set(b.w, b.h, b.d);
      cluster.add(m);
    }
    cluster.build('far');

    let tris = 0;
    clusterRoot.traverse((child: T.Object3D) => {
      const m = child as T.Mesh;
      if (m.isMesh && m.geometry) {
        if ((m as T.InstancedMesh).isInstancedMesh) {
          tris += (m as T.InstancedMesh).count * Geometry.triangleCount(m.geometry);
        } else {
          m.geometry.computeBoundingSphere();
          tris += Geometry.triangleCount(m.geometry);
        }
      }
    });

    const entry: MeshEntry = {
      mesh: clusterRoot,
      boundsSphere: computeCellSphere(items),
      triangles: tris,
      tier: 2,
      buildings: items.length,
      sourceTriangles: sourceTris,
    };
    activeEntries.add(entry);
    residentTrianglesLive += tris;
    lod2Cells++;
    root.add(clusterRoot);

    return {
      dispose() {
        root.remove(clusterRoot);
        residentTrianglesLive -= tris;
        activeEntries.delete(entry);
        lod2Cells--;
        cluster.dispose();
      },
    };
  }

  // Deterministic per-frame streaming pump: initial boot mounts synchronously (level load),
  // then during live flight every new far StaticCluster cell is budgeted to 1-2 per frame so
  // crossing a cell boundary never stalls a frame with 11 synchronous StaticCluster builds.
  let warmedUp = false;
  const pendingLoads: (() => void)[] = [];
  const deferLoad = <TVal>(value: TVal) =>
    new Promise<TVal>((resolve) => {
      pendingLoads.push(() => resolve(value));
    });

  // Ring 1 + 2: LOD0 (near=0, hero cell: 25 full >=10k-tri buildings) & LOD1 (far=2, 24 cells: 600 mid BC7 buildings)
  // InstancedMesh mounting is <0.5 ms/cell so synchronous WorldPartition keeps foreground LOD0/LOD1 instantaneous.
  const innerGrid = new WorldPartition({
    cellSize: CELL_SIZE,
    origin: [-HALF_EXTENT, -HALF_EXTENT],
    near: 0,
    far: 2,
    items: buildings,
    mount(cell) {
      return mountInstancedCell(
        cell.items as CityBuilding[],
        cell.detail === 'near' ? 0 : 1,
        cell.key,
      );
    },
  });

  // Ring 3: LOD2 Rust StaticCluster HLOD (rings 3..5: 96 far cells = 2,400 skyline buildings)
  // Amortized via deterministic streamPartition so crossing a cell never stalls a frame with 11 StaticCluster builds.
  const outerGrid = streamPartition({
    cellSize: CELL_SIZE,
    origin: [-HALF_EXTENT, -HALF_EXTENT],
    near: 2,
    far: 5,
    concurrency: 2,
    items: buildings,
    load: (cell) => (!warmedUp || cell.detail === 'near' ? cell : deferLoad(cell)),
    mount(cell) {
      if (cell.detail === 'near') return { dispose() {} };
      return mountFarHlodCell(cell.items as CityBuilding[]);
    },
  });

  const frustum = new T.Frustum();
  const projScreen = new T.Matrix4();

  return {
    root,
    archetypes,
    bc7ArchiveBytes,
    totalBuildings: buildings.length,
    totalSourceTriangles,
    update(focus) {
      innerGrid.update(focus);
      syncHeroLod0(focus[0], focus[1]);
      syncLod1Pools();
      outerGrid.update(focus);
      warmedUp = true;
    },
    pump(budget = 3) {
      for (let i = 0; i < budget && pendingLoads.length > 0; i++) {
        const fn = pendingLoads.shift();
        if (fn) fn();
      }
    },
    summary() {
      return {
        sourceTriangles: totalSourceTriangles,
        residentTriangles: residentTrianglesLive,
        lod0Cells,
        lod1Cells,
        lod2Cells,
      };
    },
    inspect(camera) {
      camera.updateMatrixWorld(true);
      projScreen.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
      frustum.setFromProjectionMatrix(projScreen);

      let lod0Buildings = heroLod0BuildingsCount;
      let lod1Buildings = heroLod1DemotedItems.length;
      let lod2Buildings = 0;
      let residentSourceTriangles = 0;
      let residentTriangles = heroLod0TrisCount;
      let submittedMeshes = 0;
      let submittedTriangles = 0;
      let frustumCulledMeshes = 0;
      let frustumCulledTriangles = 0;

      for (const b of currentHeroItems) residentSourceTriangles += archetypes[b.archetype].lod0Tris;
      for (const b of heroLod1DemotedItems) residentTriangles += archetypes[b.archetype].lod1Tris;
      for (let a = 0; a < 4; a++) {
        const mesh = lod0Pools[a];
        if (!mesh.visible || mesh.count === 0) continue;
        const tris = mesh.count * archetypes[a].lod0Tris;
        if (!mesh.boundingSphere || frustum.intersectsSphere(mesh.boundingSphere)) {
          submittedMeshes++;
          submittedTriangles += tris;
        } else {
          frustumCulledMeshes++;
          frustumCulledTriangles += tris;
        }
      }
      if (heroLod1DemotedItems.length > 0) {
        const demotedTris = heroLod1DemotedItems.reduce(
          (acc, b) => acc + archetypes[b.archetype].lod1Tris,
          0,
        );
        submittedMeshes++;
        submittedTriangles += demotedTris;
      }

      for (const entry of activeEntries) {
        if (entry.tier === 0) lod0Buildings += entry.buildings;
        else if (entry.tier === 1) lod1Buildings += entry.buildings;
        else lod2Buildings += entry.buildings;
        residentSourceTriangles += entry.sourceTriangles;
        residentTriangles += entry.triangles;

        if (frustum.intersectsSphere(entry.boundsSphere)) {
          submittedMeshes++;
          submittedTriangles += entry.triangles;
        } else {
          frustumCulledMeshes++;
          frustumCulledTriangles += entry.triangles;
        }
      }

      const residentBuildings = lod0Buildings + lod1Buildings + lod2Buildings;
      const activeCells = lod0Cells + lod1Cells + lod2Cells;
      return {
        totalBuildings: buildings.length,
        totalCells: TOTAL_CELLS,
        sourceTriangles: totalSourceTriangles,
        lod0Cells,
        lod1Cells,
        lod2Cells,
        unloadedCells: TOTAL_CELLS - activeCells,
        lod0Buildings,
        lod1Buildings,
        lod2Buildings,
        residentBuildings,
        residentSourceTriangles,
        residentTriangles,
        submittedMeshes,
        submittedTriangles,
        frustumCulledMeshes,
        frustumCulledTriangles,
        hlodCompressionRatio:
          residentTriangles > 0 ? Number((totalSourceTriangles / residentTriangles).toFixed(1)) : 0,
        innerLoaded: innerGrid.stats.loaded,
        innerRetired: innerGrid.stats.retired,
        outerLoaded: outerGrid.stats.loaded,
        outerRetired: outerGrid.stats.retired,
      };
    },
    dispose() {
      pendingLoads.length = 0;
      innerGrid.dispose();
      outerGrid.dispose();
      for (const pool of lod0Pools) {
        root.remove(pool);
        pool.dispose();
      }
      for (const pool of lod1Pools) {
        root.remove(pool);
        pool.dispose();
      }
      for (const pool of heroDemotedPools) {
        root.remove(pool);
        pool.dispose();
      }
      proxyGeo.dispose();
      for (const mat of farMaterials) mat.dispose();
      for (const spec of archetypes) {
        spec.lod0.dispose();
        spec.lod1.dispose();
        spec.material.dispose();
      }
      cache.dispose();
    },
  };
}
