import * as T from '@tide3d/three';
import { Game, GamePanel, levels, ui } from '@tide3d/engine';
import {
  TOTAL_AGENTS,
  VEHICLE_COUNT,
  WALKER_COUNT,
  buildCityBuildings,
  buildCityRoads,
  createDelivery,
  createVehicles,
  createWalkers,
  mountDistrictBuildings,
} from './world';

const camera = new T.PerspectiveCamera(48, 1.6, 0.2, 320);
const game = new Game({
  scene: new T.Scene(),
  camera,
  systems: [levels, ui],
  saveKey: 'harbor-district.v1',
  keys: {
    KeyW: 'up',
    KeyS: 'down',
    KeyA: 'left',
    KeyD: 'right',
    Space: 'closeMain',
    KeyX: 'closeEast',
    KeyF: 'intervene',
    KeyV: 'track',
    KeyK: 'save',
    KeyR: 'restart',
  },
});

const { input } = game;
const buildingsData = buildCityBuildings();

game.levels.add('district', (level) => {
  const roads = level.own(buildCityRoads());
  const {
    state: s,
    systems: { vehicles, walkers, cargo },
  } = level.world('city', {
    version: 1,
    state: {
      x: 0, // integer decimeters -> x = 0.0 m (busy central avenue intersection)
      z: 0,
      closeMain: false,
      closeEast: false,
      tracking: false,
      interventions: 0,
      lastIntervened: '',
    },
    systems: {
      vehicles: (saved) => createVehicles(roads, saved),
      walkers: (saved) => createWalkers(roads, saved),
      cargo: (saved) => createDelivery(roads, saved),
    },
    validate({ state, systems }) {
      const tick = systems.vehicles.stats.tick;
      systems.cargo.assertAt(tick);
      return (
        systems.walkers.stats.tick === tick &&
        typeof state.closeMain === 'boolean' &&
        typeof state.closeEast === 'boolean' &&
        typeof state.tracking === 'boolean' &&
        Number.isSafeInteger(state.x) &&
        Number.isSafeInteger(state.z) &&
        Math.abs(state.x) <= 960 &&
        Math.abs(state.z) <= 960 &&
        Number.isSafeInteger(state.interventions) &&
        state.interventions >= 0 &&
        typeof state.lastIntervened === 'string'
      );
    },
  });

  // Warm harbor lighting & asphalt ground plane
  game.scene.background = new T.Color(0x162436);
  const sun = new T.DirectionalLight(0xffdfb8, 2.8);
  sun.position.set(42, 68, 36);
  sun.castShadow = true;
  sun.shadow.mapSize.set(1024, 1024);
  Object.assign(sun.shadow.camera, {
    left: -90,
    right: 90,
    bottom: -90,
    top: 90,
    near: 1,
    far: 220,
  });
  level.add(new T.HemisphereLight(0xcfe4ff, 0x3b4858, 1.35), sun);

  const ground = new T.Mesh(
    level.own(new T.PlaneGeometry(260, 260)),
    level.own(new T.MeshStandardMaterial({ color: 0x2a333f, roughness: 0.9, metalness: 0.05 })),
  );
  ground.rotation.x = -Math.PI / 2;
  ground.receiveShadow = true;
  level.add(ground);

  // Avenue road markings matching RoadNetwork edges
  const roadMat = level.own(
    new T.MeshStandardMaterial({ color: 0x1d232c, roughness: 0.85, metalness: 0.08 }),
  );
  const roadGeom = level.own(new T.BoxGeometry(1, 0.08, 1));
  for (const [a, b] of roads.edges) {
    const u = roads.nodes[a];
    const v = roads.nodes[b];
    const span = Math.hypot(v.x - u.x, v.z - u.z);
    const seg = new T.Mesh(roadGeom, roadMat);
    seg.position.set((u.x + v.x) * 0.5, 0.04, (u.z + v.z) * 0.5);
    seg.scale.set(span + 5.2, 1, 5.2);
    seg.rotation.y = Math.atan2(u.z - v.z, v.x - u.x);
    seg.receiveShadow = true;
    level.add(seg);
  }

  // 384 textured buildings (BC7 4:1 VRAM) with 2-tier HLOD (near/far) via streamPartition
  const buildings = mountDistrictBuildings(level, buildingsData);

  // 400 vehicles + 1,600 walkers = 2,000 active agents bound directly to Rust Render World
  const vehicleMesh = level.own(
    new T.InstancedMesh(
      level.own(new T.BoxGeometry(1.1, 0.9, 2.2)),
      level.own(new T.MeshStandardMaterial({ color: 0xe6843c, roughness: 0.48, metalness: 0.35 })),
      VEHICLE_COUNT,
    ),
  );
  vehicleMesh.castShadow = true;
  vehicles.bind(vehicleMesh);

  const walkerMesh = level.own(
    new T.InstancedMesh(
      level.own(new T.BoxGeometry(0.42, 1.35, 0.42)),
      level.own(new T.MeshStandardMaterial({ color: 0x74c6e8, roughness: 0.72, metalness: 0.05 })),
      WALKER_COUNT,
    ),
  );
  walkers.bind(walkerMesh);

  // Highlight beacon above tracked oil freighter (`freight-0`)
  const beacon = new T.Mesh(
    level.own(new T.ConeGeometry(0.65, 1.4, 5)),
    level.own(new T.MeshBasicMaterial({ color: 0xffdf5e })),
  );
  beacon.rotation.x = Math.PI;
  level.add(vehicleMesh, walkerMesh, beacon);

  const hud = new GamePanel(340, 56);
  level.mount(hud, { anchor: 'top-left', width: 340 / 640, margin: 0.03 });
  let hudText = '';

  const focusPos = (): [number, number] => {
    if (s.tracking) {
      const f = vehicles.get('freight-0');
      if (f) return [f.x, f.z];
    }
    return [s.x / 10, s.z / 10];
  };

  function countNearby(fx: number, fz: number) {
    let visible = 0;
    const interactive: string[] = [];
    for (const a of vehicles.agents) {
      const d = Math.hypot(a.x - fx, a.z - fz);
      if (d <= 68) visible++;
      if (d <= 26 && a.key) interactive.push(a.key);
    }
    for (const a of walkers.agents) {
      const d = Math.hypot(a.x - fx, a.z - fz);
      if (d <= 68) visible++;
      if (d <= 26 && a.key) interactive.push(a.key);
    }
    return { visible, interactive };
  }

  function present() {
    const [fx, fz] = focusPos();
    buildings.grid.update([fx, fz]);
    camera.position.set(fx, 28, fz + 42);
    camera.lookAt(fx, 2.5, fz - 6);
    const freight = vehicles.get('freight-0');
    if (freight) {
      beacon.position.set(freight.x, 3.2 + 0.35 * Math.sin(vehicles.stats.tick / 10), freight.z);
    }
    const b = buildings.inspect();
    const line1 = `BLDG ${b.residentBuildings}/${b.totalBuildings}  AGENTS ${TOTAL_AGENTS}`;
    const line2 = `STOCK ${cargo.stock('east')}  INT ${s.interventions}  CELLS N${b.nearCells} F${b.farCells}`;
    if (hudText !== line1 + line2) {
      hudText = line1 + line2;
      hud.clear().rect(0, 0, 340, 56, 0x101c2a).rect(0, 0, 4, 56, 0xffc456);
      hud.text(line1, 12, 8, { color: 0xf4f7fb, scale: 2 });
      hud.text(line2, 12, 34, { color: 0xffc456, scale: 1 });
    }
  }

  level.inspect('district', () => {
    const [fx, fz] = focusPos();
    const near = countNearby(fx, fz);
    return {
      tick: vehicles.stats.tick,
      focus: [fx, fz],
      state: { ...s },
      totalAgents: TOTAL_AGENTS,
      visibleNearby: near.visible,
      interactiveCount: near.interactive.length,
      interactiveSample: near.interactive.slice(0, 24),
      freight: vehicles.get('freight-0'),
      arrival: cargo.arrival('district-oil') ?? null,
      stock: cargo.stock('east'),
      vehicleStats: vehicles.stats,
      walkerStats: walkers.stats,
      buildings: buildings.inspect(),
    };
  });

  level.onTick(() => {
    if (input.pressed('restart')) {
      game.restart(null);
      game.levels.go('district');
      return;
    }
    if (input.pressed('closeMain')) s.closeMain = !s.closeMain;
    if (input.pressed('closeEast')) s.closeEast = !s.closeEast;
    if (input.pressed('track')) s.tracking = !s.tracking;

    const [ax, az] = input.axis();
    s.x = T.MathUtils.clamp(s.x + Math.round(ax * 12), -960, 960);
    s.z = T.MathUtils.clamp(s.z + Math.round(az * 12), -960, 960);

    const [fx, fz] = focusPos();
    const blocked: number[] = [];
    if (s.closeMain) blocked.push(18); // Central avenue edge
    if (s.closeEast) blocked.push(35); // East approach edge
    const closedArg = blocked.length === 0 ? -1 : blocked.length === 1 ? blocked[0] : blocked;

    const { tick } = vehicles.step(
      closedArg,
      { minX: fx - 40, maxX: fx + 40, minZ: fz - 40, maxZ: fz + 40 },
      null,
    );
    walkers.step(
      -1,
      { minX: fx - 36, maxX: fx + 36, minZ: fz - 36, maxZ: fz + 36 },
      null,
    );
    const freight = vehicles.get('freight-0');
    if (freight) cargo.observe(tick, 'district-oil', 'freight-0', freight);

    if (input.pressed('intervene')) {
      const { interactive } = countNearby(fx, fz);
      if (interactive.length > 0) {
        s.interventions++;
        s.lastIntervened = interactive[0];
      }
    }
    if (input.pressed('save')) game.save();
    present();
  });

  present();
});

game.load();
game.levels.go('district');
game.start();
