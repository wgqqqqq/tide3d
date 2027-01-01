import * as T from '@tide3d/three';
import {
  Game,
  GamePanel,
  Models,
  StaticCluster,
  levels,
  openAssetPack,
  streamPartition,
  ui,
  type AssetPackModelHandle,
  type PartitionCell,
} from '@tide3d/engine';
import { Delivery, NetworkFlow, RoadNetwork } from '@tide3d/engine/kits';
import { ForgeCache, Materials, encodeBakedArchive, loadBakedArchive } from '@tide3d/engine/forge';

// Non-harbor 2nd map: Red-Rock Canyon Mining & Rail Freight Basin.
// Uses a braided canyon diamond/loop topology (NOT a Manhattan harbor grid),
// external GLB mining facilities via AssetPack, Forge BC7 rock/steel textures,
// 2-tier HLOD canyon outcrops, and 1,000 active ore haulers & miners—with ZERO engine edits.
const camera = new T.PerspectiveCamera(48, 1.6, 0.2, 340);
const game = new Game({
  scene: new T.Scene(),
  camera,
  systems: [levels, ui],
  saveKey: 'canyon-rail.v1',
  keys: {
    KeyA: 'left',
    KeyD: 'right',
    Space: 'rockfall',
    KeyF: 'dispatch',
    KeyK: 'save',
    KeyR: 'restart',
  },
});

const { input } = game;

function buildCanyonNetwork() {
  // Braided canyon rail & haul-road graph:
  // 0: West Quarry (-72, 0) -> 1: West Junction (-42, 0)
  // South Gorge main line: 1 -> 2 (-14, 16) -> 3 (14, 16) -> 4 (42, 0)
  // North Ridge high bypass: 1 -> 5 (-14, -22) -> 6 (14, -22) -> 4 (42, 0)
  // Central Crusher cross-link: 2 <-> 5, 3 <-> 6
  // East Smelter approach: 4 (42, 0) -> 7 (72, 0)
  const nodes = [
    { x: -72, z: 0 },
    { x: -42, z: 0 },
    { x: -14, z: 16 },
    { x: 14, z: 16 },
    { x: 42, z: 0 },
    { x: -14, z: -22 },
    { x: 14, z: -22 },
    { x: 72, z: 0 },
  ];
  const edges: [number, number][] = [
    [0, 1],
    [1, 2],
    [2, 3], // Edge 2: South Gorge Bridge (can be closed by rockfall!)
    [3, 4],
    [1, 5],
    [5, 6], // Edge 5: North Ridge Bypass
    [6, 4],
    [2, 5],
    [3, 6],
    [4, 7],
  ];
  return new RoadNetwork({ nodes, edges });
}

function createHaulers(roads: RoadNetwork, saved?: string) {
  const dirs: [number, number][] = [];
  for (const [a, b] of roads.edges) dirs.push([a, b], [b, a]); // 20 directed tracks, >= 28m each
  const count = 200;
  const perEdge = Math.ceil(count / dirs.length); // 10 per track
  const agents = Array.from({ length: count }, (_, i) => {
    if (i === 0) {
      return { id: 'ore-train-0', from: 0, to: 1, goal: 7, progress: 2.8, speed: 6.5 };
    }
    const [from, to] = dirs[i % dirs.length];
    const slot = Math.floor(i / dirs.length);
    return {
      id: `hauler-${i}`,
      from,
      to,
      goal: (from + 3) % roads.nodes.length,
      progress: 2.8 + slot * 2.4,
      speed: 2.6 + (i % 6) * 0.35,
    };
  });
  return new NetworkFlow(roads, { gap: 2.1, offset: 0.85, agents }, saved);
}

function createMiners(roads: RoadNetwork, saved?: string) {
  const dirs: [number, number][] = [];
  for (const [a, b] of roads.edges) dirs.push([a, b], [b, a]);
  const count = 800;
  const perEdge = Math.ceil(count / dirs.length); // 40 per track
  const agents = Array.from({ length: count }, (_, i) => {
    const [from, to] = dirs[i % dirs.length];
    const slot = Math.floor(i / dirs.length);
    return {
      id: `miner-${i}`,
      from,
      to,
      progress: 0.9 + slot * 0.65,
      speed: 0.9 + (i % 5) * 0.14,
    };
  });
  return new NetworkFlow(roads, { gap: 0.58, offset: 0.42, agents }, saved);
}

interface FacilitySpec {
  readonly id: string;
  readonly x: number;
  readonly z: number;
  readonly model: string;
  readonly privateTex: string;
}

const FACILITIES: readonly FacilitySpec[] = [
  { id: 'west-quarry-tipple', x: -64, z: -12, model: 'west-tipple', privateTex: 'tipple-steel' },
  { id: 'east-canyon-smelter', x: 64, z: -12, model: 'east-smelter', privateTex: 'smelter-brick' },
];

game.levels.add('basin', (level) => {
  const roads = level.own(buildCanyonNetwork());
  const {
    state: s,
    systems: { haulers, miners, ore },
  } = level.world('canyon', {
    version: 1,
    state: {
      x: -640, // starts at West Quarry (-64.0 m)
      rockfall: false,
      dispatches: 0,
    },
    systems: {
      haulers: (saved) => createHaulers(roads, saved),
      miners: (saved) => createMiners(roads, saved),
      ore: (saved) =>
        new Delivery(
          {
            sites: [
              { id: 'quarry', ...roads.nodes[0], radius: 3.2, stock: 1 },
              { id: 'smelter', ...roads.nodes[7], radius: 3.2 },
            ],
            orders: [{ id: 'ore-batch', carrier: 'ore-train-0', from: 'quarry', to: 'smelter', quantity: 1 }],
          },
          saved,
        ),
    },
    validate({ state, systems }) {
      const tick = systems.haulers.stats.tick;
      systems.ore.assertAt(tick);
      return (
        systems.miners.stats.tick === tick &&
        typeof state.rockfall === 'boolean' &&
        Number.isSafeInteger(state.x) &&
        Math.abs(state.x) <= 720 &&
        Number.isSafeInteger(state.dispatches) &&
        state.dispatches >= 0
      );
    },
  });

  // Desert sunset canyon atmosphere
  game.scene.background = new T.Color(0x3a241b);
  const sun = new T.DirectionalLight(0xffcfa0, 3.0);
  sun.position.set(-40, 64, 34);
  sun.castShadow = true;
  sun.shadow.mapSize.set(1024, 1024);
  Object.assign(sun.shadow.camera, {
    left: -95,
    right: 95,
    bottom: -60,
    top: 60,
    near: 1,
    far: 220,
  });
  level.add(new T.HemisphereLight(0xffe1bf, 0x6a3c2a, 1.4), sun);

  // Forge BC7 4:1 compressed canyon rock PBR material for mesa outcrops & floor
  const forgeCache = level.own(new ForgeCache({ maxTextureBytes: 8 << 20 }));
  const rockRecipe = {
    preset: 'rock',
    repeat: [4, 4] as const,
    physical: false,
    normalScale: 0.85,
    aoIntensity: 0.85,
    side: T.FrontSide,
    color: '#9b583d',
    moss: 0.04,
    wetness: 0.0,
    resolution: 128,
    seed: 901,
  };
  const rockMaps = Materials.bakeMaps('rock', rockRecipe);
  const plane = rockMaps.size * rockMaps.size * 4;
  const pkt = new Uint8Array(plane * 4);
  pkt.set(rockMaps.baseColor, 0);
  pkt.set(rockMaps.normal, plane);
  pkt.set(rockMaps.orm, plane * 2);
  pkt.set(rockMaps.coat, plane * 3);
  const bc7Bytes = encodeBakedArchive(
    [{ key: forgeCache.key('material', rockRecipe), preset: 6, resolution: rockMaps.size, seed: 901, packet: pkt }],
    { codec: 'bc7' },
  );
  loadBakedArchive(forgeCache, bc7Bytes);
  const canyonRockMat = Materials.rock({ ...rockRecipe, cache: forgeCache });

  const floor = new T.Mesh(level.own(new T.PlaneGeometry(240, 140)), canyonRockMat);
  floor.rotation.x = -Math.PI / 2;
  floor.receiveShadow = true;
  level.add(floor);

  // Canyon rail beds following braided network edges
  const trackGeom = level.own(new T.BoxGeometry(1, 0.14, 1));
  const trackMat = level.own(new T.MeshStandardMaterial({ color: 0x3b3532, roughness: 0.85 }));
  for (const [a, b] of roads.edges) {
    const u = roads.nodes[a];
    const v = roads.nodes[b];
    const seg = new T.Mesh(trackGeom, trackMat);
    seg.position.set((u.x + v.x) * 0.5, 0.07, (u.z + v.z) * 0.5);
    seg.scale.set(Math.hypot(v.x - u.x, v.z - u.z) + 3.2, 1, 3.2);
    seg.rotation.y = Math.atan2(u.z - v.z, v.x - u.x);
    seg.receiveShadow = true;
    level.add(seg);
  }

  // Rockfall barricade indicator on South Gorge Bridge (edge 2: x=0, z=16)
  const barricade = new T.Mesh(
    level.own(new T.DodecahedronGeometry(2.4, 0)),
    level.own(new T.MeshStandardMaterial({ color: 0xc2482b, roughness: 0.9 })),
  );
  barricade.position.set(0, 1.5, 16);
  barricade.visible = false;
  level.add(barricade);

  // 2-tier HLOD canyon mesas & storage silos across 6 sectors (96 structures)
  const mesaBox = level.own(new T.BoxGeometry(1, 1, 1));
  const mesaProxyMat = level.own(new T.MeshStandardMaterial({ color: 0xa65f42, roughness: 0.92 }));
  const mesaItems = Array.from({ length: 96 }, (_, i) => ({
    x: -78 + (i % 16) * 10.4,
    z: i < 48 ? -38 - (i % 3) * 6 : 32 + (i % 3) * 6,
    w: 5.5 + (i % 4) * 1.4,
    h: 5.0 + (i % 6) * 2.4,
    d: 5.5 + ((i >> 2) % 3) * 1.5,
  }));
  const mesaStream = level.own(
    streamPartition({
      origin: [-84, -56],
      cellSize: 42,
      near: 1,
      far: 2,
      concurrency: 2,
      budgetBytes: 4 << 20,
      items: mesaItems,
      bytes: (cell) => (cell.detail === 'near' ? 128 : 32) * 1024,
      async load(cell, req) {
        await Promise.resolve();
        if (req.cancelled) throw Error('Cancelled');
        if (cell.detail === 'far') {
          const cluster = new StaticCluster(level.root, { minSize: 1.5, bakeColors: false });
          for (const m of cell.items) {
            const box = new T.Mesh(mesaBox, mesaProxyMat);
            box.position.set(m.x, m.h * 0.5, m.z);
            box.scale.set(m.w, m.h, m.d);
            cluster.add(box);
          }
          return { cluster, dispose: () => cluster.dispose() };
        }
        const inst = new T.InstancedMesh(mesaBox, canyonRockMat, cell.items.length);
        const dummy = new T.Object3D();
        for (let i = 0; i < cell.items.length; i++) {
          const m = cell.items[i];
          dummy.position.set(m.x, m.h * 0.5, m.z);
          dummy.scale.set(m.w, m.h, m.d);
          dummy.updateMatrix();
          inst.setMatrixAt(i, dummy.matrix);
        }
        inst.instanceMatrix.needsUpdate = true;
        inst.castShadow = true;
        inst.receiveShadow = true;
        return { inst, dispose: () => { inst.removeFromParent(); inst.dispose(); } };
      },
      mount(cell, data) {
        if ('cluster' in data && data.cluster) data.cluster.build('far');
        else if ('inst' in data && data.inst) level.root.add(data.inst);
        return {
          dispose() {
            if ('inst' in data && data.inst) data.inst.removeFromParent();
          },
        };
      },
    }),
  );

  // External AssetPack streaming for West Tipple & East Smelter GLB facilities
  const pack = openAssetPack();
  const mountedFacilities = new Map<string, AssetPackModelHandle>();
  let facilityStream: ReturnType<typeof streamPartition<FacilitySpec, { handles: AssetPackModelHandle[]; dispose(): void }>> | null = null;
  if (pack) {
    level.own(pack);
    const models = level.own(new Models());
    facilityStream = level.own(
      streamPartition<FacilitySpec, { handles: AssetPackModelHandle[]; dispose(): void }>({
        origin: [-84, -36],
        cellSize: 56, // cell 0 = [-84..-28] (west tipple), cell 1 = [-28..+28] (mid), cell 2 = [+28..+84] (east smelter)
        near: 1,
        far: 1,
        concurrency: 2,
        budgetBytes: 512 * 1024,
        items: FACILITIES,
        bytes: 128 * 1024,
        async load(cell: PartitionCell<FacilitySpec>, request) {
          const handles: AssetPackModelHandle[] = [];
          try {
            for (const spec of cell.items) {
              const h = await pack.loadModel(models, spec.model, {
                sharedTextures: { basalt: 'canyon-basalt' },
                privateTextures: { hull: spec.privateTex },
                request,
              });
              handles.push(h);
            }
            return { handles, dispose: () => handles.forEach((h) => h.dispose()) };
          } catch (err) {
            handles.forEach((h) => h.dispose());
            throw err;
          }
        },
        mount(cell, loaded) {
          const group = new T.Group();
          for (let i = 0; i < cell.items.length; i++) {
            const spec = cell.items[i];
            const h = loaded.handles[i];
            h.scene.position.set(spec.x, 0, spec.z);
            group.add(h.scene);
            mountedFacilities.set(spec.id, h);
          }
          level.root.add(group);
          return {
            dispose() {
              group.removeFromParent();
              for (const spec of cell.items) mountedFacilities.delete(spec.id);
            },
          };
        },
      }),
    );
  }

  // 200 ore haulers + 800 canyon miners = 1,000 active entities
  const haulerMesh = level.own(
    new T.InstancedMesh(
      level.own(new T.BoxGeometry(1.5, 1.1, 2.8)),
      level.own(new T.MeshStandardMaterial({ color: 0xeb9b34, roughness: 0.45, metalness: 0.35 })),
      200,
    ),
  );
  haulers.bind(haulerMesh);
  const minerMesh = level.own(
    new T.InstancedMesh(
      level.own(new T.BoxGeometry(0.42, 1.3, 0.42)),
      level.own(new T.MeshStandardMaterial({ color: 0x4fc3d9, roughness: 0.7 })),
      800,
    ),
  );
  miners.bind(minerMesh);
  level.add(haulerMesh, minerMesh);

  const hud = new GamePanel(340, 52);
  level.mount(hud, { anchor: 'top-left', width: 340 / 640, margin: 0.03 });
  let hudStr = '';

  function present() {
    const fx = s.x / 10;
    mesaStream.update([fx, 0]);
    facilityStream?.update([fx, 0]);
    barricade.visible = s.rockfall;
    camera.position.set(fx, 26, 44);
    camera.lookAt(fx, 2, -6);
    const l1 = `CANYON  ORE ${ore.stock('smelter')}  N 1000`;
    const l2 = `${s.rockfall ? 'GORGE BLOCKED' : 'GORGE OPEN'}  FACILITIES ${mountedFacilities.size}`;
    if (hudStr !== l1 + l2) {
      hudStr = l1 + l2;
      hud.clear().rect(0, 0, 340, 52, 0x261611).rect(0, 0, 4, 52, 0xf2a33a);
      hud.text(l1, 12, 8, { color: 0xfff1dc, scale: 2 });
      hud.text(l2, 12, 32, { color: 0xf2a33a, scale: 1 });
    }
  }

  level.inspect('basin', () => ({
    tick: haulers.stats.tick,
    state: { ...s },
    train: haulers.get('ore-train-0'),
    arrival: ore.arrival('ore-batch') ?? null,
    stock: ore.stock('smelter'),
    violations: haulers.stats.violations + miners.stats.violations,
    rerouted: haulers.stats.rerouted,
    mesas: mesaStream.stats,
    facilities: pack
      ? {
          resident: [...mountedFacilities.keys()].sort(),
          stream: facilityStream!.stats,
          pack: pack.stats(),
        }
      : null,
  }));

  level.onTick(() => {
    if (input.pressed('restart')) {
      game.restart(null);
      game.levels.go('basin');
      return;
    }
    if (input.pressed('rockfall')) s.rockfall = !s.rockfall;
    if (input.pressed('dispatch')) s.dispatches++;
    const dx = input.axis()[0];
    s.x = T.MathUtils.clamp(s.x + Math.round(dx * 10), -720, 720);
    const fx = s.x / 10;
    const { tick } = haulers.step(
      s.rockfall ? 2 : -1,
      { minX: fx - 45, maxX: fx + 45, minZ: -30, maxZ: 30 },
      null,
    );
    miners.step(-1, { minX: fx - 40, maxX: fx + 40, minZ: -30, maxZ: 30 }, null);
    const train = haulers.get('ore-train-0');
    if (train) ore.observe(tick, 'ore-batch', 'ore-train-0', train);
    if (input.pressed('save')) game.save();
    present();
  });

  present();
});

game.load();
game.levels.go('basin');
game.start();
