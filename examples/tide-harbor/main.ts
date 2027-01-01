// Tide3D Beta-2 Flagship: 《最后一车灯油 · 万人港城》 (Last Oil: 10,000-Agent Harbor City)
// One zero-platform-branch TypeScript entry uniting:
//   - 10,000 active persistent agents (480 articulated trucks + 9,520 pedestrians) on a 5x5 harbor grid
//   - Real 3D Raycaster picking of ANY of the 480 vehicles (inspect driver, cargo, order, destination)
//   - Central drawbridge closure detour (Space) & full harbor blockade (KeyX)
//   - Real external versioned GLB landmarks (west-refinery.glb + east-lighthouse.glb sharing harbor-granite.png)
//     streamed strictly on demand via openAssetPack() + streamPartition
//   - 384 BC7-textured Forge buildings + 2-tier HLOD (StaticCluster) + dusk harbor freighter, cranes & streetlights
//   - Complete lamp-oil delivery contract + raider defense (KeyF) + East Lighthouse ignition strictly gated on arrival
//   - Cross-process save/reload persistence (KeyK)
import * as T from '@tide3d/three';
import {
  type AssetPackModelHandle,
  Game,
  GamePanel,
  Models,
  levels,
  openAssetPack,
  streamPartition,
  ui,
} from '@tide3d/engine';
import {
  ALL_EASTBOUND_BRIDGES,
  HERO_TANKER_KEY,
  MAIN_BRIDGE_EDGE,
  TOTAL_AGENTS,
  VEHICLE_COUNT,
  WALKER_COUNT,
  buildHarborCityBuildings,
  buildHarborRoads,
  buildTruckGeometry,
  buildWalkerGeometry,
  createHarborVehicles,
  createHarborWalkers,
  createLampOilDelivery,
  encodeIdColor,
  manifestForVehicle,
  mountHarborCity,
  mountHarborWaterfront,
} from './world';

const idPass = Boolean((globalThis as unknown as { __tideIdPass?: boolean }).__tideIdPass);
const camera = new T.PerspectiveCamera(48, 1.6, 0.3, 420);

const game = new Game({
  scene: new T.Scene(),
  camera,
  systems: [levels, ui],
  panelInput: true,
  saveKey: 'tide-harbor.v1',
  keys: {
    KeyW: 'up',
    ArrowUp: 'up',
    KeyS: 'down',
    ArrowDown: 'down',
    KeyA: 'left',
    ArrowLeft: 'left',
    KeyD: 'right',
    ArrowRight: 'right',
    Space: 'bridge',
    KeyX: 'blockAll',
    KeyP: 'pick',
    KeyV: 'track',
    KeyF: 'strike',
    KeyE: 'ignite',
    KeyK: 'save',
    KeyR: 'restart',
  },
});

const { input } = game;
const cityBuildings = buildHarborCityBuildings();

// Deterministic manifest lookup by vehicle key
const manifestByKey = new Map(
  Array.from({ length: VEHICLE_COUNT }, (_, i) => {
    const m = manifestForVehicle(i);
    return [m.key, m] as const;
  }),
);

interface LandmarkDef {
  id: string;
  assetId: 'west-refinery' | 'east-lighthouse';
  privateTexPath: string;
  privateTexId: string;
  x: number;
  z: number;
}

const LANDMARKS: LandmarkDef[] = [
  {
    id: 'west-pier-refinery',
    assetId: 'west-refinery',
    privateTexPath: 'refinery',
    privateTexId: 'refinery-steel',
    x: -128,
    z: -12,
  },
  {
    id: 'east-pier-lighthouse',
    assetId: 'east-lighthouse',
    privateTexPath: 'lighthouse',
    privateTexId: 'lighthouse-plaster',
    x: 128,
    z: -12,
  },
];

game.levels.add('harbor', (level) => {
  const roads = level.own(buildHarborRoads());
  const {
    state: s,
    systems: { vehicles, walkers, cargo },
  } = level.world('tideHarbor', {
    version: 1,
    state: {
      x: -1280, // world X * 10 (starts at West Refinery Pier x = -128)
      z: 0, // world Z * 10
      bridgeClosed: false,
      allBlocked: false,
      tracking: false,
      selectedKey: HERO_TANKER_KEY,
      pickCount: 0,
      repelled: 0,
      hp: 3,
      ignited: 0,
    },
    systems: {
      vehicles: (saved) => createHarborVehicles(roads, saved),
      walkers: (saved) => createHarborWalkers(roads, saved),
      cargo: (saved) => createLampOilDelivery(roads, saved),
    },
    validate({ state, systems }) {
      const tick = systems.vehicles.stats.tick;
      systems.cargo.assertAt(tick);
      const arrival = systems.cargo.arrival('lamp-oil');
      return (
        systems.walkers.stats.tick === tick &&
        typeof state.bridgeClosed === 'boolean' &&
        typeof state.allBlocked === 'boolean' &&
        typeof state.tracking === 'boolean' &&
        typeof state.selectedKey === 'string' &&
        manifestByKey.has(state.selectedKey) &&
        [state.x, state.z, state.pickCount, state.repelled, state.hp, state.ignited].every(
          Number.isSafeInteger,
        ) &&
        Math.abs(state.x) <= 1500 &&
        Math.abs(state.z) <= 1500 &&
        state.hp >= 0 &&
        state.hp <= 3 &&
        (!state.ignited ||
          (arrival !== undefined && state.ignited >= arrival && state.ignited <= tick))
      );
    },
  });

  // Dusk Harbor Sky, Lighting & Fog (pure black unlit background in occlusion ID-map inspection mode)
  if (idPass) {
    game.scene.background = new T.Color(0x000000);
    game.scene.fog = null;
  } else {
    game.scene.background = new T.Color(0x1b2438);
    game.scene.fog = new T.Fog(0x1e283d, 95, 290);
    const duskHemi = new T.HemisphereLight(0xf6b98b, 0x1d2c42, 1.15);
    const sunset = new T.DirectionalLight(0xffbe7d, 2.65);
    sunset.position.set(-85, 68, 52);
    sunset.castShadow = true;
    sunset.shadow.mapSize.set(1024, 1024);
    Object.assign(sunset.shadow.camera, {
      left: -110,
      right: 110,
      top: 110,
      bottom: -110,
      near: 10,
      far: 290,
    });
    level.add(duskHemi, sunset, sunset.target);
  }

  const waterfront = mountHarborWaterfront(level, idPass);
  const city = mountHarborCity(level, cityBuildings, idPass);

  // External Versioned GLB Landmarks (West Oil Refinery + East Lighthouse sharing harbor-granite.png)
  // Streamed strictly on demand via openAssetPack() + streamPartition so leaving West Pier unloads west-refinery.glb!
  const pack = openAssetPack();
  const mountedLandmarks = new Map<string, AssetPackModelHandle>();
  let landmarkStream: ReturnType<typeof streamPartition> | null = null;
  let lastLandmarkError: string | null = null;

  if (pack && !idPass) {
    const models = level.own(new Models());
    level.own(pack);
    landmarkStream = level.own(
      streamPartition<LandmarkDef, AssetPackModelHandle>({
        cellSize: 128,
        origin: [-192, -64],
        near: 1,
        far: 1,
        concurrency: 2,
        items: LANDMARKS,
        load: async (cell, request) => {
          const item = cell.items[0];
          try {
            const handle = await pack.loadModel(models, item.assetId, {
              sharedTextures: { granite: 'harbor-granite' },
              privateTextures: { [item.privateTexPath]: item.privateTexId },
              request,
            });
            lastLandmarkError = null;
            return handle;
          } catch (err) {
            lastLandmarkError = String(err);
            throw err;
          }
        },
        mount(cell, handle) {
          const item = cell.items[0];
          handle.scene.position.set(item.x, 0, item.z);
          level.root.add(handle.scene);
          mountedLandmarks.set(item.id, handle);
          return {
            dispose() {
              mountedLandmarks.delete(item.id);
              level.root.remove(handle.scene);
              handle.dispose();
            },
          };
        },
      }),
    );
  }

  // Multi-part articulated 2,000 Vehicles & 8,000 Pedestrians bound directly to Rust NetworkFlow
  const truckGeo = level.own(buildTruckGeometry());
  const walkerGeo = level.own(buildWalkerGeometry());
  const truckMat = level.own(
    idPass
      ? new T.MeshBasicMaterial({ color: 0xffffff })
      : new T.MeshStandardMaterial({ color: 0xe68a35, roughness: 0.44, metalness: 0.36 }),
  );
  const walkerMat = level.own(
    idPass
      ? new T.MeshBasicMaterial({ color: 0xffffff })
      : new T.MeshStandardMaterial({ color: 0x56c5e5, roughness: 0.72, metalness: 0.08 }),
  );

  const vehicleMesh = level.own(new T.InstancedMesh(truckGeo, truckMat, VEHICLE_COUNT));
  const walkerMesh = level.own(new T.InstancedMesh(walkerGeo, walkerMat, WALKER_COUNT));
  vehicleMesh.castShadow = !idPass;
  vehicleMesh.receiveShadow = !idPass;
  const idDummy = new T.Object3D();

  if (idPass) {
    // Dedicated occlusion ID-buffer pass: encode exact 1-based 24-bit RGB IDs (1..10,000)
    const colorTmp = new T.Color();
    for (let i = 0; i < VEHICLE_COUNT; i++) {
      vehicleMesh.setColorAt(i, encodeIdColor(i + 1, colorTmp));
    }
    for (let i = 0; i < WALKER_COUNT; i++) {
      walkerMesh.setColorAt(i, encodeIdColor(VEHICLE_COUNT + i + 1, colorTmp));
    }
    if (vehicleMesh.instanceColor) vehicleMesh.instanceColor.needsUpdate = true;
    if (walkerMesh.instanceColor) walkerMesh.instanceColor.needsUpdate = true;
    vehicleMesh.frustumCulled = false;
    walkerMesh.frustumCulled = false;
  } else {
    // Production mode: zero-copy Rust NetworkFlow pose binding
    vehicles.bind(vehicleMesh);
    walkers.bind(walkerMesh);
  }
  level.add(vehicleMesh, walkerMesh);

  // Player Keeper & Selection Tracking Beacon + Raider Threat
  const keeperGeo = level.own(buildWalkerGeometry());
  const keeperMat = level.own(
    new T.MeshStandardMaterial({ color: 0xffe48c, emissive: 0x704810, roughness: 0.4 }),
  );
  const keeper = new T.Mesh(keeperGeo, keeperMat);
  keeper.scale.setScalar(1.35);
  keeper.visible = !idPass;

  const beaconGeo = level.own(new T.ConeGeometry(0.95, 2.2, 6));
  const beaconMat = level.own(new T.MeshBasicMaterial({ color: 0xffe970 }));
  const beacon = new T.Mesh(beaconGeo, beaconMat);
  beacon.rotation.x = Math.PI;
  beacon.visible = !idPass;

  const raiderGeo = level.own(new T.OctahedronGeometry(1.8));
  const raiderMat = level.own(
    new T.MeshStandardMaterial({ color: 0xd9253b, emissive: 0x991224, emissiveIntensity: 1.5 }),
  );
  const raider = new T.Mesh(raiderGeo, raiderMat);
  raider.visible = false;

  level.add(keeper, beacon, raider);

  // Unmounted raycast proxy for real 3D Three.js Raycaster picking against live Rust poses
  // while keeping zero-copy Rust `vehicles.bind(vehicleMesh)` active for rendering!
  const pickProxy = level.own(new T.InstancedMesh(truckGeo, truckMat, VEHICLE_COUNT));
  const raycaster = new T.Raycaster();
  const ndc = new T.Vector2();
  const pickPos = new T.Vector3();

  function syncPickProxy() {
    const list = vehicles.agents;
    pickProxy.count = list.length;
    for (let i = 0; i < list.length; i++) {
      const a = list[i];
      idDummy.position.set(a.x, 0, a.z);
      idDummy.rotation.set(0, a.yaw, 0);
      idDummy.scale.set(1, 1, 1);
      idDummy.updateMatrix();
      pickProxy.setMatrixAt(i, idDummy.matrix);
    }
    pickProxy.instanceMatrix.needsUpdate = true;
    pickProxy.boundingBox = pickProxy.boundingSphere = null;
    pickProxy.updateWorldMatrix(true, false);
    return list;
  }

  function pickVehicleByRay(targetNdcX: number, targetNdcY: number, list = syncPickProxy()): string | null {
    camera.updateMatrixWorld(true);
    ndc.set(targetNdcX, targetNdcY);
    raycaster.setFromCamera(ndc, camera);
    const hits = raycaster.intersectObject(pickProxy, false);
    if (!hits.length || hits[0].instanceId === undefined) return null;
    return list[hits[0].instanceId]?.key ?? null;
  }

  // Keyboard scan (`KeyP`) casts a real 3D ray through the most central visible vehicle on screen
  // (preferring a different vehicle from the currently selected one so repeated presses cycle real picks!)
  function pickNearestVisibleVehicleByRay(): string | null {
    camera.updateMatrixWorld(true);
    const list = syncPickProxy();
    const [fx, fz] = focusPos();
    const candidates: { key: string; screenDist: number; x: number; y: number }[] = [];
    for (const a of list) {
      if (!a.key || Math.hypot(a.x - fx, a.z - fz) > 64) continue;
      pickPos.set(a.x, 1.0, a.z).project(camera);
      if (Math.abs(pickPos.x) > 0.9 || Math.abs(pickPos.y) > 0.9 || pickPos.z < -1 || pickPos.z > 1)
        continue;
      candidates.push({
        key: a.key,
        screenDist: Math.hypot(pickPos.x, pickPos.y),
        x: pickPos.x,
        y: pickPos.y,
      });
    }
    candidates.sort((a, b) => a.screenDist - b.screenDist);
    // Try picking a non-selected candidate first via actual 3D raycast
    for (const pass of [0, 1]) {
      for (const c of candidates) {
        if (pass === 0 && c.key === s.selectedKey) continue;
        const hitKey = pickVehicleByRay(c.x, c.y, list);
        if (hitKey && (pass === 1 || hitKey !== s.selectedKey)) return hitKey;
      }
    }
    return null;
  }

  // Pointer click picking on Web / desktop / mobile touch
  const onPointer = (e: PointerEvent) => {
    const rect = game.renderer?.domElement.getBoundingClientRect();
    if (!rect?.width || !rect.height || e.button > 0) return;
    const u = (e.clientX - rect.left) / rect.width;
    const v = (e.clientY - rect.top) / rect.height;
    if (game.ui.hit(u, v)) return;
    const hitKey = pickVehicleByRay(u * 2 - 1, 1 - v * 2);
    if (hitKey) {
      s.selectedKey = hitKey;
      s.pickCount++;
    }
  };
  globalThis.addEventListener?.('pointerdown', onPointer);
  level.onLeave(() => globalThis.removeEventListener?.('pointerdown', onPointer));

  const hud = new GamePanel(356, 58);
  if (!idPass) {
    level.mount(hud, { anchor: 'top-left', width: 356 / 640, margin: 0.025 });
  }
  let hudKey = '';

  function focusPos(): [number, number] {
    if (s.tracking) {
      const target = vehicles.get(s.selectedKey) ?? vehicles.get(HERO_TANKER_KEY);
      if (target) return [target.x, target.z];
    }
    return [s.x / 10, s.z / 10];
  }

  // Periodic harbor raider every 600 ticks (10s) along central boulevard
  function activeRaiderX(tick: number): number | null {
    const wave = Math.floor(tick / 600);
    if (wave === 0 || s.repelled >= wave) return null;
    return -48 + ((wave * 32) % 96);
  }

  function present() {
    const tick = vehicles.stats.tick;
    const [fx, fz] = focusPos();
    city.grid.update([fx, fz]);
    landmarkStream?.update([fx, fz]);
    waterfront.setBridgeClosed(s.bridgeClosed);
    waterfront.setAllBlocked(s.allBlocked);
    waterfront.setLighthouseLit(s.ignited > 0 && s.hp > 0, tick / 60);

    camera.position.set(fx, 26, fz + 42);
    camera.lookAt(fx, 2.5, fz - 10);

    keeper.position.set(s.x / 10, 0, s.z / 10 + 6);
    const tracked = vehicles.get(s.selectedKey);
    if (tracked && !idPass) {
      beacon.visible = true;
      beacon.position.set(tracked.x, 3.6 + 0.35 * Math.sin(tick / 10), tracked.z);
    } else {
      beacon.visible = false;
    }

    const rx = activeRaiderX(tick);
    raider.visible = !idPass && rx !== null && s.hp > 0;
    if (raider.visible && rx !== null) {
      raider.position.set(rx, 2.6 + 0.5 * Math.sin(tick / 8), 8);
      raider.rotation.y = tick * 0.05;
    }

    if (idPass) {
      // Populate exact current-frame matrices for occlusion ID-buffer counting (only observed near agents!)
      const vList = vehicles.agents;
      vehicleMesh.count = vList.length;
      for (let i = 0; i < vList.length; i++) {
        const a = vList[i];
        idDummy.position.set(a.x, 0, a.z);
        idDummy.rotation.set(0, a.yaw, 0);
        idDummy.scale.set(1, 1, 1);
        idDummy.updateMatrix();
        vehicleMesh.setMatrixAt(i, idDummy.matrix);
      }
      vehicleMesh.instanceMatrix.needsUpdate = true;
      const wList = walkers.agents;
      walkerMesh.count = wList.length;
      for (let i = 0; i < wList.length; i++) {
        const a = wList[i];
        idDummy.position.set(a.x, 0, a.z);
        idDummy.rotation.set(0, a.yaw, 0);
        idDummy.scale.set(1, 1, 1);
        idDummy.updateMatrix();
        walkerMesh.setMatrixAt(i, idDummy.matrix);
      }
      walkerMesh.instanceMatrix.needsUpdate = true;
      return;
    }
    const manifest = manifestByKey.get(s.selectedKey) ?? manifestForVehicle(0);
    const stock = cargo.stock('lighthouse');
    const status = s.ignited > 0 ? 'LIT' : stock > 0 ? 'ARRIVED' : s.allBlocked ? 'BLOCKED' : s.bridgeClosed ? 'DETOUR' : 'TRANSIT';
    const l1 = `TIDE HARBOR 10K ${status} OIL ${stock}`;
    const l2 = `${manifest.key.toUpperCase()} ${manifest.driver} ${manifest.cargo} TO ${manifest.destination}`;
    const l3 = `PICK ${s.pickCount}  HP ${s.hp}  REROUTE ${vehicles.stats.rerouted}  GLB ${mountedLandmarks.size}`;
    const nextKey = l1 + l2 + l3;
    if (hudKey !== nextKey) {
      hudKey = nextKey;
      hud.clear().rect(0, 0, 356, 58, 0x101929).rect(0, 0, 4, 58, s.ignited ? 0xffdf6e : 0xf28d35);
      hud.text(l1, 10, 6, { color: 0xfff5e0, scale: 2 });
      hud.text(l2, 10, 27, { color: 0xffc864, scale: 1 });
      hud.text(l3, 10, 41, { color: 0x89c4e8, scale: 1 });
    }
  }

  level.inspect('harbor', () => {
    const [fx, fz] = focusPos();
    const manifest = manifestByKey.get(s.selectedKey) ?? manifestForVehicle(0);
    return {
      tick: vehicles.stats.tick,
      totalAgents: TOTAL_AGENTS,
      focus: [fx, fz],
      state: { ...s },
      selectedManifest: manifest,
      selectedPose: vehicles.get(s.selectedKey) ?? null,
      heroTanker: vehicles.get(HERO_TANKER_KEY) ?? null,
      arrival: cargo.arrival('lamp-oil') ?? null,
      stock: cargo.stock('lighthouse'),
      violations: vehicles.stats.violations + walkers.stats.violations,
      rerouted: vehicles.stats.rerouted,
      city: city.inspect(),
      bc7ArchiveBytes: city.bc7ArchiveBytes,
      landmarks: pack
        ? {
            resident: [...mountedLandmarks.keys()].sort(),
            error: lastLandmarkError,
            pack: pack.stats(),
            stream: landmarkStream?.stats ?? null,
          }
        : null,
    };
  });

  level.onTick(() => {
    if (input.pressed('restart')) {
      game.restart(null);
      game.levels.go('harbor');
      return;
    }
    if (input.pressed('bridge')) s.bridgeClosed = !s.bridgeClosed;
    if (input.pressed('blockAll')) s.allBlocked = !s.allBlocked;
    if (input.pressed('track')) s.tracking = !s.tracking;

    const [ax, az] = input.axis();
    if (ax !== 0 || az !== 0) {
      s.x = T.MathUtils.clamp(s.x + Math.round(ax * 14), -1400, 1400);
      s.z = T.MathUtils.clamp(s.z + Math.round(az * 14), -1400, 1400);
    }

    const [fx, fz] = focusPos();
    const closures: number | number[] = s.allBlocked
      ? [...ALL_EASTBOUND_BRIDGES]
      : s.bridgeClosed
        ? MAIN_BRIDGE_EDGE
        : -1;

    const obsSpanV = idPass ? 115 : 64;
    const obsSpanW = idPass ? 115 : 54;
    const { tick } = vehicles.step(
      closures,
      { minX: fx - obsSpanV, maxX: fx + obsSpanV, minZ: fz - obsSpanV, maxZ: fz + obsSpanV },
      null,
    );
    walkers.step(
      -1,
      { minX: fx - obsSpanW, maxX: fx + obsSpanW, minZ: fz - obsSpanW, maxZ: fz + obsSpanW },
      null,
    );

    const tanker = vehicles.get(HERO_TANKER_KEY);
    if (tanker) cargo.observe(tick, 'lamp-oil', HERO_TANKER_KEY, tanker);

    // Real 3D Raycaster vehicle selection
    if (input.pressed('pick')) {
      const hit = pickNearestVisibleVehicleByRay();
      if (hit) {
        s.selectedKey = hit;
        s.pickCount++;
      }
    }

    // Raider defense
    if (input.pressed('strike') && activeRaiderX(tick) !== null) {
      s.repelled = Math.floor(tick / 600);
    }

    // East Lighthouse ignition — STRICTLY gated on real lamp-oil delivery arrival!
    if (input.pressed('ignite') && cargo.stock('lighthouse') > 0 && s.ignited === 0 && s.hp > 0) {
      s.ignited = tick;
    }

    if (input.pressed('save')) game.save();
    present();
  });

  present();
});

game.load();
game.levels.go('harbor');
game.start();
