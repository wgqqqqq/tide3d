import * as T from '@tide3d/three';
import { Game, GamePanel, levels, ui } from '@tide3d/engine';
import {
  buildHarbor10kBuildings,
  buildHarbor10kRoads,
  createScaleDelivery,
  createScaleVehicles,
  createScaleWalkers,
  mountHarbor10kBuildings,
  resolveScaleTier,
} from './world';

const tier = resolveScaleTier(
  (globalThis as unknown as { __tideScaleTier?: number }).__tideScaleTier,
);

const camera = new T.PerspectiveCamera(48, 1.6, 0.2, 360);
const game = new Game({
  scene: new T.Scene(),
  camera,
  systems: [levels, ui],
  saveKey: `harbor-10k-${tier.totalAgents}.v1`,
  keys: {
    KeyW: 'up',
    KeyS: 'down',
    KeyA: 'left',
    KeyD: 'right',
    Space: 'closeMain',
    KeyF: 'intervene',
    KeyV: 'track',
    KeyK: 'save',
    KeyR: 'restart',
  },
});

const { input } = game;
const buildingsData = buildHarbor10kBuildings();

game.levels.add('port', (level) => {
  const roads = level.own(buildHarbor10kRoads());
  const {
    state: s,
    systems: { vehicles, walkers, cargo },
  } = level.world('port10k', {
    version: 1,
    state: {
      x: 0,
      z: 0,
      closeMain: false,
      tracking: false,
      interventions: 0,
      lastIntervened: '',
    },
    systems: {
      vehicles: (saved) => createScaleVehicles(roads, tier.vehicles, saved),
      walkers: (saved) => createScaleWalkers(roads, tier.walkers, saved),
      cargo: (saved) => createScaleDelivery(roads, saved),
    },
    validate({ state, systems }) {
      const tick = systems.vehicles.stats.tick;
      systems.cargo.assertAt(tick);
      return (
        systems.walkers.stats.tick === tick &&
        typeof state.closeMain === 'boolean' &&
        typeof state.tracking === 'boolean' &&
        Number.isSafeInteger(state.x) &&
        Number.isSafeInteger(state.z) &&
        Math.abs(state.x) <= 1440 &&
        Math.abs(state.z) <= 1440 &&
        Number.isSafeInteger(state.interventions) &&
        state.interventions >= 0 &&
        typeof state.lastIntervened === 'string'
      );
    },
  });

  game.scene.background = new T.Color(0x132030);
  const sun = new T.DirectionalLight(0xffdfb8, 2.7);
  sun.position.set(55, 82, 48);
  sun.castShadow = true;
  sun.shadow.mapSize.set(1024, 1024);
  Object.assign(sun.shadow.camera, {
    left: -100,
    right: 100,
    bottom: -100,
    top: 100,
    near: 1,
    far: 260,
  });
  level.add(new T.HemisphereLight(0xcfe4ff, 0x3b4858, 1.35), sun);

  const ground = new T.Mesh(
    level.own(new T.PlaneGeometry(360, 360)),
    level.own(new T.MeshStandardMaterial({ color: 0x26303c, roughness: 0.9, metalness: 0.05 })),
  );
  ground.rotation.x = -Math.PI / 2;
  ground.receiveShadow = true;
  level.add(ground);

  const roadMat = level.own(
    new T.MeshStandardMaterial({ color: 0x1b212a, roughness: 0.85, metalness: 0.08 }),
  );
  const roadGeom = level.own(new T.BoxGeometry(1, 0.08, 1));
  const roadInst = level.own(new T.InstancedMesh(roadGeom, roadMat, roads.edges.length));
  const dummy = new T.Object3D();
  for (let i = 0; i < roads.edges.length; i++) {
    const [a, b] = roads.edges[i];
    const u = roads.nodes[a];
    const v = roads.nodes[b];
    const span = Math.hypot(v.x - u.x, v.z - u.z);
    dummy.position.set((u.x + v.x) * 0.5, 0.04, (u.z + v.z) * 0.5);
    dummy.scale.set(span + 5.2, 1, 5.2);
    dummy.rotation.set(0, Math.atan2(u.z - v.z, v.x - u.x), 0);
    dummy.updateMatrix();
    roadInst.setMatrixAt(i, dummy.matrix);
  }
  roadInst.instanceMatrix.needsUpdate = true;
  roadInst.receiveShadow = true;
  level.add(roadInst);

  const buildings = mountHarbor10kBuildings(level, buildingsData);

  const vehicleMesh = level.own(
    new T.InstancedMesh(
      level.own(new T.BoxGeometry(1.1, 0.9, 2.2)),
      level.own(new T.MeshStandardMaterial({ color: 0xe6843c, roughness: 0.48, metalness: 0.35 })),
      tier.vehicles,
    ),
  );
  vehicles.bind(vehicleMesh);

  const walkerMesh = level.own(
    new T.InstancedMesh(
      level.own(new T.BoxGeometry(0.4, 1.35, 0.4)),
      level.own(new T.MeshStandardMaterial({ color: 0x74c6e8, roughness: 0.72, metalness: 0.05 })),
      tier.walkers,
    ),
  );
  walkers.bind(walkerMesh);

  const beacon = new T.Mesh(
    level.own(new T.ConeGeometry(0.65, 1.4, 5)),
    level.own(new T.MeshBasicMaterial({ color: 0xffdf5e })),
  );
  beacon.rotation.x = Math.PI;
  level.add(vehicleMesh, walkerMesh, beacon);

  const hud = new GamePanel(360, 56);
  level.mount(hud, { anchor: 'top-left', width: 360 / 640, margin: 0.03 });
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
    camera.position.set(fx, 30, fz + 46);
    camera.lookAt(fx, 2.5, fz - 8);
    const freight = vehicles.get('freight-0');
    if (freight) {
      beacon.position.set(freight.x, 3.2 + 0.35 * Math.sin(vehicles.stats.tick / 10), freight.z);
    }
    const b = buildings.inspect();
    const line1 = `P10K ${tier.totalAgents}  BLDG ${b.residentBuildings}/${b.totalBuildings}`;
    const line2 = `STOCK ${cargo.stock('east')}  INT ${s.interventions}  N${b.nearCells} F${b.farCells}`;
    if (hudText !== line1 + line2) {
      hudText = line1 + line2;
      hud.clear().rect(0, 0, 360, 56, 0x0e1a28).rect(0, 0, 4, 56, 0xffc456);
      hud.text(line1, 12, 8, { color: 0xf4f7fb, scale: 2 });
      hud.text(line2, 12, 34, { color: 0xffc456, scale: 1 });
    }
  }

  level.inspect('port', () => {
    const [fx, fz] = focusPos();
    const near = countNearby(fx, fz);
    return {
      tick: vehicles.stats.tick,
      tier,
      focus: [fx, fz],
      state: { ...s },
      totalAgents: tier.totalAgents,
      visibleNearby: near.visible,
      interactiveCount: near.interactive.length,
      freight: vehicles.get('freight-0'),
      arrival: cargo.arrival('port-oil') ?? null,
      stock: cargo.stock('east'),
      vehicleStats: vehicles.stats,
      walkerStats: walkers.stats,
      buildings: buildings.inspect(),
    };
  });

  level.onTick(() => {
    if (input.pressed('restart')) {
      game.restart(null);
      game.levels.go('port');
      return;
    }
    if (input.pressed('closeMain')) s.closeMain = !s.closeMain;
    if (input.pressed('track')) s.tracking = !s.tracking;
    const [ax, az] = input.axis();
    s.x = T.MathUtils.clamp(s.x + Math.round(ax * 12), -1440, 1440);
    s.z = T.MathUtils.clamp(s.z + Math.round(az * 12), -1440, 1440);

    const [fx, fz] = focusPos();
    const closedArg = s.closeMain ? 40 : -1;
    const { tick } = vehicles.step(
      closedArg,
      { minX: fx - 44, maxX: fx + 44, minZ: fz - 44, maxZ: fz + 44 },
      null,
    );
    walkers.step(
      -1,
      { minX: fx - 38, maxX: fx + 38, minZ: fz - 38, maxZ: fz + 38 },
      null,
    );
    const freight = vehicles.get('freight-0');
    if (freight) cargo.observe(tick, 'port-oil', 'freight-0', freight);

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
game.levels.go('port');
game.start();
