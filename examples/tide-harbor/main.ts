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
  BLOCK_SIZE,
  HARBOR_SITES,
  HERO_TANKER_KEY,
  LIGHTHOUSE,
  MAIN_BRIDGE_EDGE,
  TOTAL_AGENTS,
  VEHICLE_COUNT,
  WALKER_COUNT,
  buildHarborCityBuildings,
  buildHarborRoads,
  buildTruckGeometry,
  buildWalkerGeometry,
  buildVehiclePlans,
  createHarborDelivery,
  createHarborVehicles,
  createHarborWalkers,
  encodeIdColor,
  liveRoute,
  manifestForVehicle,
  maskMeshes,
  mountHarborCity,
  mountHarborWaterfront,
} from './world';

import { cooldown, defend, initialWatch, raidAt, result, validWatch } from './watch';

const idPass = Boolean((globalThis as unknown as { __tideIdPass?: boolean }).__tideIdPass);
const camera = new T.PerspectiveCamera(48, 1.6, 0.3, 420);

const game = new Game({
  scene: new T.Scene(),
  camera,
  systems: [levels, ui],
  panelInput: true,
  saveKey: 'tide-harbor.v3',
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
    KeyB: 'divert',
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

function walkable(x: number, z: number) {
  const block = BLOCK_SIZE * 10;
  const alongRoad = (v: number) => Math.abs(v - Math.round(v / block) * block) <= 64;
  return Math.max(Math.abs(x), Math.abs(z)) >= 2 * block || alongRoad(x) || alongRoad(z);
}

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
  const plans = buildVehiclePlans(roads);
  const byKey = new Map(plans.map((plan) => [plan.key, plan]));
  const oilOrder = plans[0].orderId;
  const {
    state: s,
    systems: { vehicles, walkers, cargo },
  } = level.world('tideHarbor', {
    version: 3,
    state: {
      x: -1280, // world X * 10 (starts at West Refinery Pier x = -128)
      z: 0, // world Z * 10
      bridgeClosed: false,
      allBlocked: false,
      diversionEdge: -1,
      tracking: false,
      selectedKey: HERO_TANKER_KEY,
      pickCount: 0,
      ...initialWatch,
    },
    systems: {
      vehicles: (saved) => createHarborVehicles(roads, plans, saved),
      walkers: (saved) => createHarborWalkers(roads, saved),
      cargo: (saved) => createHarborDelivery(roads, plans, saved),
    },
    validate({ state, systems }) {
      const tick = systems.vehicles.stats.tick;
      systems.cargo.assertAt(tick);
      const arrival = systems.cargo.arrival(oilOrder);
      return (
        systems.walkers.stats.tick === tick &&
        typeof state.bridgeClosed === 'boolean' &&
        typeof state.allBlocked === 'boolean' &&
        typeof state.tracking === 'boolean' &&
        typeof state.selectedKey === 'string' &&
        byKey.has(state.selectedKey) &&
        Number.isInteger(state.diversionEdge) &&
        state.diversionEdge >= -1 &&
        state.diversionEdge < roads.edges.length &&
        [state.x, state.z, state.pickCount].every(Number.isSafeInteger) &&
        state.pickCount >= 0 &&
        Math.abs(state.x) <= 1400 &&
        Math.abs(state.z) <= 1400 &&
        walkable(state.x, state.z) &&
        validWatch(state, tick, arrival)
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

  const black = level.own(new T.MeshBasicMaterial({ color: 0x000000 }));
  const waterfront = mountHarborWaterfront(level, roads, idPass);
  function closures() {
    const edges: number[] = s.allBlocked
      ? [...ALL_EASTBOUND_BRIDGES]
      : s.bridgeClosed
        ? [MAIN_BRIDGE_EDGE]
        : [];
    if (s.diversionEdge >= 0 && !edges.includes(s.diversionEdge)) edges.push(s.diversionEdge);
    return edges.sort((a, b) => a - b);
  }
  let closed = closures();

  function selection() {
    const plan = byKey.get(s.selectedKey)!;
    const pose = vehicles.get(plan.key)!;
    return {
      manifest: manifestForVehicle(plan),
      selectedPose: pose,
      liveRoute: liveRoute(roads, pose, plan.speed, closed),
      orderStatus: {
        arrivedTick: cargo.arrival(plan.orderId) ?? null,
        destinationStock: cargo.stock(plan.destinationSite.id),
      },
    };
  }

  const city = mountHarborCity(level, cityBuildings, idPass);

  // External Versioned GLB Landmarks (West Oil Refinery + East Lighthouse sharing harbor-granite.png)
  // Streamed strictly on demand via openAssetPack() + streamPartition so leaving West Pier unloads west-refinery.glb!
  const pack = openAssetPack();
  const mountedLandmarks = new Map<string, AssetPackModelHandle>();
  let landmarkStream: ReturnType<typeof streamPartition> | null = null;
  let lastLandmarkError: string | null = null;

  if (pack) {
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
          if (idPass) maskMeshes(handle.scene, black);
          handle.scene.position.set(item.x, 0, item.z);
          level.root.add(handle.scene);
          mountedLandmarks.set(item.id, handle);
          return {
            dispose() {
              mountedLandmarks.delete(item.id);
              level.root.remove(handle.scene);
            },
          };
        },
      }),
    );
  }

  // Instance IDs follow the stable network slots in the full draw window.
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
  const keeper = new T.Mesh(keeperGeo, idPass ? black : keeperMat);
  keeper.scale.setScalar(1.35);
  const markerMat = level.own(new T.MeshBasicMaterial({ color: 0x75ffe5 }));
  const marker = new T.Mesh(
    level.own(new T.RingGeometry(1.4, 1.85, 40)),
    idPass ? black : markerMat,
  );
  const swing = new T.Mesh(level.own(new T.RingGeometry(0.96, 1, 64)), idPass ? black : markerMat);
  marker.rotation.x = swing.rotation.x = -Math.PI / 2;
  swing.visible = false;
  let swingStart = -24;

  const beaconGeo = level.own(new T.ConeGeometry(0.95, 2.2, 6));
  const beaconMat = level.own(new T.MeshBasicMaterial({ color: 0xffe970 }));
  const beacon = new T.Mesh(beaconGeo, idPass ? black : beaconMat);
  beacon.rotation.x = Math.PI;

  const raiderGeo = level.own(new T.OctahedronGeometry(1.8));
  const raiderMat = level.own(
    new T.MeshStandardMaterial({ color: 0xd9253b, emissive: 0x991224, emissiveIntensity: 1.5 }),
  );
  const raider = new T.Mesh(raiderGeo, idPass ? black : raiderMat);
  raider.visible = false;

  level.add(keeper, marker, swing, beacon, raider);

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

  function pickVehicleByRay(
    targetNdcX: number,
    targetNdcY: number,
    list = syncPickProxy(),
  ): string | null {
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
  let pendingPick: string | null = null;
  const onPointer = (e: PointerEvent) => {
    if (result(s) !== 'guard') return;
    const rect = game.renderer?.domElement.getBoundingClientRect();
    if (!rect?.width || !rect.height || e.button > 0) return;
    const u = (e.clientX - rect.left) / rect.width;
    const v = (e.clientY - rect.top) / rect.height;
    if (game.ui.hit(u, v)) return;
    pendingPick = pickVehicleByRay(u * 2 - 1, 1 - v * 2);
  };
  globalThis.addEventListener?.('pointerdown', onPointer);
  level.onLeave(() => globalThis.removeEventListener?.('pointerdown', onPointer));

  const hud = new GamePanel(320, 90);
  if (!idPass) {
    level.mount(hud, { anchor: 'top-left', width: hud.width / 640, margin: 0.025 });
  }
  let hudKey = '';

  function focusPos(): [number, number] {
    if (s.tracking) {
      const target = vehicles.get(s.selectedKey) ?? vehicles.get(HERO_TANKER_KEY);
      if (target) return [target.x, target.z];
    }
    return [s.x / 10, s.z / 10];
  }

  const lighthouse = roads.nodes[LIGHTHOUSE.node];
  const distanceToLight = () => Math.hypot(s.x / 10 - lighthouse.x, s.z / 10 - lighthouse.z);
  let savedAt = -120;
  function currentRaid(tick: number) {
    // The final tick has already resolved its attack in defend().
    const raid = raidAt(s, tick);
    return raid?.remaining === 1 ? null : raid;
  }

  function present() {
    const tick = vehicles.stats.tick;
    const [fx, fz] = focusPos();
    city.grid.update([fx, fz]);
    landmarkStream?.update([fx, fz]);
    waterfront.setClosures(closed);
    waterfront.setLighthouseLit(s.ignited > 0 && s.hp > 0, tick / 60);

    camera.position.set(fx, 55, fz + 16);
    camera.lookAt(fx, 1, fz - 10);

    keeper.position.set(s.x / 10, 0, s.z / 10);
    marker.position.set(keeper.position.x, 2.25, keeper.position.z);
    swing.visible = tick - swingStart < 24 && result(s) === 'guard';
    if (swing.visible) swing.scale.setScalar(2 + 16 * ((tick - swingStart) / 23));
    const tracked = vehicles.get(s.selectedKey);
    if (tracked) {
      beacon.visible = true;
      beacon.position.set(tracked.x, 3.6 + 0.35 * Math.sin(tick / 10), tracked.z);
    } else {
      beacon.visible = false;
    }

    const raid = currentRaid(tick);
    raider.visible = raid !== null;
    if (raid) {
      raider.position.set(raid.x, 3.6 - raid.progress * 1.8, raid.z);
      raider.rotation.y = tick * 0.05;
    }

    if (idPass) {
      // The unbound color pass consumes the same full Rust transforms as bind().
      vehicles.sync(vehicleMesh);
      walkers.sync(walkerMesh);
      return;
    }
    const { manifest: m, liveRoute: route, orderStatus: order } = selection();
    const outcome = result(s);
    const lit = cargo.stock(LIGHTHOUSE.id) > 0;
    const status =
      outcome === 'won' ? 'WON' : outcome === 'lost' ? 'LOST' : lit ? 'OIL IN' : 'GUARD';
    const warning =
      outcome !== 'guard'
        ? 'R RESTART'
        : raid
          ? `RAID ${raid.wave}  ${raid.direction} ${Math.ceil(raid.distance)}M  ${Math.ceil(raid.remaining / 60)}S  ${cooldown(s, tick) ? 'COOLING' : raid.inRange ? 'F STRIKE' : 'MOVE CLOSER'}`
          : tick - savedAt < 120
            ? 'SAVED'
            : lit
              ? distanceToLight() <= 22
                ? 'E LIGHT THE BEACON'
                : `GO EAST  LIGHTHOUSE ${Math.ceil(distanceToLight())}M`
              : 'GUARD OIL  F STRIKE  E LIGHT AT EAST PIER';
    const eta = route.blocked
      ? 'BLOCKED'
      : `${Math.ceil(route.remainingMeters!)}M  ETA ${Math.ceil(route.etaSec!)}S`;
    const receipt = order.arrivedTick === null ? 'IN TRANSIT' : `SIGNED T${order.arrivedTick}`;
    const routeLabel = tracked?.trips && tracked.trips % 2 ? 'RETURN' : 'VIA';
    const action = s.diversionEdge >= 0 ? 'B OPEN' : route.nextClosure !== null ? 'B CLOSE' : '';
    const lines = [
      `HARBOR  HP${s.hp}  ${status}`,
      `${m.key.toUpperCase()}  ${m.driver}  ${m.cargo}  ${m.orderId}`,
      `${m.origin} ${m.originNode} > ${m.destination} ${m.destinationNode}`,
      `${receipt}  STOCK ${order.destinationStock}  ${s.tracking ? 'TRACK' : 'FREE'}`,
      `${eta}  ${routeLabel} ${route.routeNodes.join('-')}  ${action}`,
      warning,
    ];
    const nextKey = lines.join('|');
    if (hudKey !== nextKey) {
      hudKey = nextKey;
      hud.clear().rect(0, 0, hud.width, hud.height, 0x101929).rect(0, 0, 4, hud.height, 0xf28d35);
      hud.text(lines[0], 10, 6, { color: 0xfff5e0, scale: 2 });
      lines.slice(1).forEach((line, i) =>
        hud.text(line, 10, 26 + i * 12, {
          color: i === 4 ? (raid ? 0xff7763 : 0x83eed8) : i === 0 ? 0xffc864 : 0xa9d9ed,
          scale: 1,
        }),
      );
    }
  }

  level.inspect('harbor', () => {
    const [fx, fz] = focusPos();
    const selected = selection();
    const stocks = Object.fromEntries(HARBOR_SITES.map(({ id }) => [id, cargo.stock(id)]));
    return {
      tick: vehicles.stats.tick,
      totalAgents: TOTAL_AGENTS,
      focus: [fx, fz],
      state: { ...s },
      result: result(s),
      raid: currentRaid(vehicles.stats.tick),
      strikeCooldown: cooldown(s, vehicles.stats.tick),
      distanceToLight: distanceToLight(),
      ...selected,
      selectedManifest: selected.manifest,
      closed,
      visibleGates: waterfront.visibleGates(),
      selectedCell: city.grid.cellAt(selected.selectedPose),
      stocks,
      ...(vehicles.stats.tick <= 1 && {
        fleet: plans.map((plan) => ({
          manifest: manifestForVehicle(plan),
          goal: vehicles.get(plan.key)!.goal,
          arrivedTick: cargo.arrival(plan.orderId) ?? null,
        })),
      }),
      heroTanker: vehicles.get(HERO_TANKER_KEY) ?? null,
      arrival: cargo.arrival(oilOrder) ?? null,
      stock: cargo.stock(LIGHTHOUSE.id),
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
    if (result(s) !== 'guard') return;
    if (input.pressed('bridge')) s.bridgeClosed = !s.bridgeClosed;
    if (input.pressed('blockAll')) s.allBlocked = !s.allBlocked;
    if (input.pressed('track')) s.tracking = !s.tracking;

    const [ax, az] = input.axis();
    if (ax !== 0 || az !== 0) {
      // Slide along the quays and avenues instead of walking through warehouses.
      const x = T.MathUtils.clamp(s.x + Math.round(ax * 14), -1400, 1400);
      const z = T.MathUtils.clamp(s.z + Math.round(az * 14), -1400, 1400);
      if (walkable(x, s.z)) s.x = x;
      if (walkable(s.x, z)) s.z = z;
    }

    const [fx, fz] = focusPos();
    closed = closures();
    if (input.pressed('divert')) {
      s.diversionEdge = s.diversionEdge >= 0 ? -1 : (selection().liveRoute.nextClosure ?? -1);
      closed = closures();
    }
    const obsSpanV = 64;
    const obsSpanW = 54;
    const { tick } = vehicles.step(
      closed,
      { minX: fx - obsSpanV, maxX: fx + obsSpanV, minZ: fz - obsSpanV, maxZ: fz + obsSpanV },
      null,
    );
    walkers.step(
      -1,
      { minX: fx - obsSpanW, maxX: fx + obsSpanW, minZ: fz - obsSpanW, maxZ: fz + obsSpanW },
      null,
    );

    cargo.observeNetwork(vehicles);

    const hit = pendingPick ?? (input.pressed('pick') ? pickNearestVisibleVehicleByRay() : null);
    pendingPick = null;
    if (hit) {
      s.selectedKey = hit;
      s.pickCount++;
    }

    defend(s, tick, input.pressed('strike'));
    if (s.lastStrikeTick === tick) {
      swingStart = tick;
      swing.position.set(s.x / 10, 1.85, s.z / 10);
    }
    if (
      input.pressed('ignite') &&
      result(s) === 'guard' &&
      distanceToLight() <= 22 &&
      cargo.stock(LIGHTHOUSE.id) > 0 &&
      cargo.arrival(oilOrder) !== undefined
    ) {
      s.ignited = tick;
    }
    if (input.pressed('save') && result(s) === 'guard') {
      game.save();
      savedAt = tick;
    }
    present();
  });

  present();
});

game.load();
game.levels.go('harbor');
game.start();
