// L3 P3 Architecture, Urban Infrastructure & Waterfront District Assets:
// Wet Asphalt Roads, Streetlights, Multi-Story Buildings, and Procedural Harbor Districts.
import {
  ClampToEdgeWrapping,
  Color,
  DataTexture,
  Group,
  InstancedMesh,
  LinearFilter,
  LinearMipmapLinearFilter,
  Matrix4,
  Mesh,
  MeshBasicMaterial,
  MeshStandardMaterial,
  SRGBColorSpace,
} from '@tide3d/three';
import { defaultForgeCache } from './cache.js';
import { Geometry } from './geometry.js';
import { Materials } from './materials.js';
import { createGrove, createOcean, createRock } from './nature.js';
import { createCrane, createFreighter, createWarehouse } from './harbor.js';
import { createContainerYard } from './assets.js';
import { clamp01, createRng, normalizeSeed } from './seed.js';

function trackDisposers() {
  const list = [];
  return {
    geo(g) {
      list.push(() => Geometry.release(g));
      return g;
    },
    mat(m) {
      list.push(() => Materials.release(m));
      return m;
    },
    custom(fn) {
      list.push(fn);
    },
    disposeAll() {
      for (let i = list.length - 1; i >= 0; i--) {
        try {
          list[i]();
        } catch {
          // Continue cleanup
        }
      }
      list.length = 0;
    },
  };
}

// Pure-pixel procedural architectural window facade texture (lit + unlit rooms, mullions, zero Canvas2D).
function buildBuildingFacadeTexture({
  floors = 6,
  bays = 6,
  wallColor = '#5b6672',
  litRatio = 0.52,
  powered = true,
  seed = 5101,
}) {
  const w = 256;
  const h = 256;
  const data = new Uint8Array(w * h * 4);
  const rng = createRng(seed);
  const c = new Color(wallColor);
  const toByte = (v) => Math.round(clamp01(v <= 0.0031308 ? v * 12.92 : 1.055 * Math.pow(v, 1 / 2.4) - 0.055) * 255);
  const wr = toByte(c.r),
    wg = toByte(c.g),
    wb = toByte(c.b);

  const fCount = Math.max(2, Math.min(16, Math.round(floors)));
  const bCount = Math.max(2, Math.min(12, Math.round(bays)));
  const roomState = [];
  for (let f = 0; f < fCount; f++) {
    for (let b = 0; b < bCount; b++) {
      const lit = powered && rng() < litRatio;
      const warm = rng() < 0.72;
      const shade = 0.75 + rng() * 0.28;
      roomState.push({ lit, warm, shade });
    }
  }

  for (let y = 0; y < h; y++) {
    const v = y / h;
    const f = Math.min(fCount - 1, Math.floor(v * fCount));
    const fy = v * fCount - f;
    for (let x = 0; x < w; x++) {
      const u = x / w;
      const b = Math.min(bCount - 1, Math.floor(u * bCount));
      const fx = u * bCount - b;
      const o = (y * w + x) * 4;
      const inWin = fx > 0.14 && fx < 0.86 && fy > 0.22 && fy < 0.82;
      const mullion = Math.abs(fx - 0.5) < 0.032;
      if (inWin && !mullion) {
        const room = roomState[f * bCount + b];
        if (room.lit) {
          const grad = 0.82 + 0.22 * (1 - fy);
          data[o] = Math.min(255, Math.round((room.warm ? 248 : 196) * room.shade * grad));
          data[o + 1] = Math.min(255, Math.round((room.warm ? 210 : 226) * room.shade * grad));
          data[o + 2] = Math.min(255, Math.round((room.warm ? 142 : 248) * room.shade * grad));
        } else {
          data[o] = Math.round(28 * room.shade);
          data[o + 1] = Math.round(42 * room.shade);
          data[o + 2] = Math.round(56 * room.shade);
        }
      } else {
        const seam = fy < 0.06 ? 0.78 : 1.0;
        data[o] = Math.round(wr * seam);
        data[o + 1] = Math.round(wg * seam);
        data[o + 2] = Math.round(wb * seam);
      }
      data[o + 3] = 255;
    }
  }
  const tex = new DataTexture(data, w, h);
  tex.colorSpace = SRGBColorSpace;
  tex.wrapS = ClampToEdgeWrapping;
  tex.wrapT = ClampToEdgeWrapping;
  tex.generateMipmaps = true;
  tex.minFilter = LinearMipmapLinearFilter;
  tex.magFilter = LinearFilter;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Weathered asphalt road segment with raised concrete curbs/sidewalks, lane markings & crosswalks.
 * Runs along X (`-length/2 .. +length/2`), width along Z, top asphalt at y = 0.03.
 */
export function createRoad(options = {}) {
  const {
    length = 80,
    width = 10,
    sidewalkWidth = 2.2,
    crosswalks = true,
    wetness = 0.65,
    wear = 0.45,
    resolution = 256,
    seed = 5101,
    cache = defaultForgeCache,
  } = options;

  const s = normalizeSeed(seed);
  const owned = trackDisposers();
  const root = new Group();
  root.name = `road:${s}`;

  const asphaltMat = owned.mat(
    Materials.asphalt({
      color: '#2c3036',
      wear,
      cracks: 0.32,
      wetness,
      resolution,
      repeat: [Math.max(2, Math.round(length / 8)), 1],
      seed: s,
      cache,
    }),
  );
  const curbMat = owned.mat(
    Materials.weatheredConcrete({
      color: '#797f85',
      cracks: 0.2,
      grime: 0.35,
      wetness: wetness * 0.8,
      resolution: Math.min(resolution, 128),
      repeat: [Math.max(2, Math.round(length / 6)), 1],
      seed: s + 17,
      cache,
    }),
  );
  const stripeMat = new MeshStandardMaterial({ color: 0xe6c860, roughness: 0.62, metalness: 0.04 });
  const whitePaintMat = new MeshStandardMaterial({ color: 0xe8edf2, roughness: 0.65, metalness: 0.04 });
  owned.custom(() => {
    stripeMat.dispose();
    whitePaintMat.dispose();
  });

  // Asphalt deck
  const deckGeo = owned.geo(Geometry.box(length, 0.06, width).translate(0, 0.03, 0).build({ cache }));
  const deck = new Mesh(deckGeo, asphaltMat);
  deck.receiveShadow = true;
  root.add(deck);

  // Raised sidewalks & beveled curbs on ±Z sides
  if (sidewalkWidth > 0) {
    const swGeo = owned.geo(
      Geometry.box(length, 0.2, sidewalkWidth)
        .bevel(0.025)
        .translate(0, 0.1, width / 2 + sidewalkWidth / 2)
        .merge(
          Geometry.box(length, 0.2, sidewalkWidth)
            .bevel(0.025)
            .translate(0, 0.1, -(width / 2 + sidewalkWidth / 2)),
        )
        .boxProjectUV(3)
        .build({ cache }),
    );
    const sw = new Mesh(swGeo, curbMat);
    sw.receiveShadow = true;
    root.add(sw);
  }

  // Dashed yellow centerline
  const dashes = [];
  for (let x = -length / 2 + 4; x < length / 2 - 4; x += 5.5) {
    dashes.push(Geometry.box(2.6, 0.014, 0.18).translate(x, 0.067, 0));
  }
  if (dashes.length) {
    let db = dashes[0];
    for (let i = 1; i < dashes.length; i++) db = db.merge(dashes[i]);
    const dashGeo = owned.geo(db.build({ cache }));
    root.add(new Mesh(dashGeo, stripeMat));
  }

  // White edge lines + optional zebra crosswalks near road ends
  const whites = [
    Geometry.box(length, 0.012, 0.14).translate(0, 0.066, width / 2 - 0.35),
    Geometry.box(length, 0.012, 0.14).translate(0, 0.066, -(width / 2 - 0.35)),
  ];
  if (crosswalks && length >= 16) {
    for (const cx of [-length / 2 + 3.2, length / 2 - 3.2]) {
      for (let z = -width / 2 + 1.1; z <= width / 2 - 1.1; z += 1.1) {
        whites.push(Geometry.box(2.4, 0.014, 0.52).translate(cx, 0.067, z));
      }
    }
  }
  let wb = whites[0];
  for (let i = 1; i < whites.length; i++) wb = wb.merge(whites[i]);
  const whiteGeo = owned.geo(wb.build({ cache }));
  root.add(new Mesh(whiteGeo, whitePaintMat));

  let disposed = false;
  return {
    root,
    kind: 'road',
    dimensions: Object.freeze({ length, width, sidewalkWidth }),
    get disposed() {
      return disposed;
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      root.removeFromParent();
      owned.disposeAll();
    },
  };
}

/**
 * Industrial port streetlamp / floodlight pole with switchable luminaire power (`setPower`).
 */
export function createStreetLight(options = {}) {
  const {
    height = 9.5,
    armLength = 2.4,
    doubleArm = false,
    powered = true,
    wetness = 0.4,
    seed = 5201,
    cache = defaultForgeCache,
  } = options;

  const s = normalizeSeed(seed);
  const owned = trackDisposers();
  const root = new Group();
  root.name = `streetlight:${s}`;

  const poleMat = owned.mat(
    Materials.galvanizedSteel({ color: '#7a848e', wear: 0.4, rust: 0.18, wetness, resolution: 128, seed: s, cache }),
  );
  const lampMat = new MeshBasicMaterial({ color: powered ? 0xffe2a8 : 0x262c34 });
  owned.custom(() => lampMat.dispose());

  let poleBuilder = Geometry.box(0.55, 0.55, 0.55)
    .bevel(0.04)
    .translate(0, 0.275, 0)
    .merge(Geometry.cylinder(0.09, 0.16, height, 8).translate(0, height / 2, 0))
    .merge(
      Geometry.cylinder(0.055, 0.065, armLength, 6)
        .rotateX(Math.PI / 2)
        .translate(0, height - 0.18, armLength / 2),
    )
    .merge(Geometry.box(0.46, 0.14, 0.72).bevel(0.02).translate(0, height - 0.2, armLength));
  if (doubleArm) {
    poleBuilder = poleBuilder
      .merge(
        Geometry.cylinder(0.055, 0.065, armLength, 6)
          .rotateX(Math.PI / 2)
          .translate(0, height - 0.18, -armLength / 2),
      )
      .merge(Geometry.box(0.46, 0.14, 0.72).bevel(0.02).translate(0, height - 0.2, -armLength));
  }
  const poleGeo = owned.geo(poleBuilder.build({ cache }));
  const poleMesh = new Mesh(poleGeo, poleMat);
  poleMesh.castShadow = true;
  root.add(poleMesh);

  let emitterBuilder = Geometry.box(0.36, 0.06, 0.58).translate(0, height - 0.28, armLength);
  if (doubleArm) {
    emitterBuilder = emitterBuilder.merge(
      Geometry.box(0.36, 0.06, 0.58).translate(0, height - 0.28, -armLength),
    );
  }
  const emitterGeo = owned.geo(emitterBuilder.build({ cache }));
  root.add(new Mesh(emitterGeo, lampMat));

  let isPowered = Boolean(powered);
  let disposed = false;
  return {
    root,
    kind: 'streetLight',
    get powered() {
      return isPowered;
    },
    get disposed() {
      return disposed;
    },
    setPower(on) {
      isPowered = Boolean(on);
      lampMat.color.setHex(isPowered ? 0xffe2a8 : 0x262c34);
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      root.removeFromParent();
      owned.disposeAll();
    },
  };
}

/**
 * Procedural multi-story architectural building (`office` | `residential` | `port-hq`)
 * with podium, procedural window facade, parapet roof, rooftop HVAC, and switchable power.
 */
export function createBuilding(options = {}) {
  const {
    width = 18,
    depth = 14,
    floors = 6,
    floorHeight = 3.4,
    style = 'office', // 'office' | 'residential' | 'port-hq'
    color = style === 'port-hq' ? '#4a5d70' : style === 'residential' ? '#7a685b' : '#586470',
    accentColor = style === 'port-hq' ? '#d48d28' : '#3a4a58',
    litRatio = 0.55,
    wetness = 0.45,
    resolution = 128,
    seed = 5301,
    cache = defaultForgeCache,
  } = options;

  const s = normalizeSeed(seed);
  const owned = trackDisposers();
  const root = new Group();
  root.name = `building:${style}:${s}`;

  const totalH = Math.max(2, Math.round(floors)) * floorHeight;
  const podiumH = floorHeight * 1.15;
  const towerH = Math.max(floorHeight, totalH - podiumH);

  const podiumMat = owned.mat(
    Materials.weatheredConcrete({ color: '#6b7076', cracks: 0.2, grime: 0.32, wetness, resolution, seed: s, cache }),
  );
  const roofMat = owned.mat(
    Materials.galvanizedSteel({ color: '#5c646d', wear: 0.5, rust: 0.22, wetness, resolution, seed: s + 19, cache }),
  );
  const accentMat = new MeshStandardMaterial({ color: new Color(accentColor), roughness: 0.48, metalness: 0.3 });

  const litTex = buildBuildingFacadeTexture({
    floors: Math.max(2, Math.round(floors) - 1),
    bays: Math.max(3, Math.round(width / 3)),
    wallColor: color,
    litRatio,
    powered: true,
    seed: s + 31,
  });
  const darkTex = buildBuildingFacadeTexture({
    floors: Math.max(2, Math.round(floors) - 1),
    bays: Math.max(3, Math.round(width / 3)),
    wallColor: color,
    litRatio: 0,
    powered: false,
    seed: s + 31,
  });
  const facadeMat = new MeshStandardMaterial({
    color: 0xffffff,
    map: litTex,
    roughness: 0.42,
    metalness: 0.22,
  });
  const lobbyLightMat = new MeshBasicMaterial({ color: 0xffe2a8 });
  owned.custom(() => {
    accentMat.dispose();
    litTex.dispose();
    darkTex.dispose();
    facadeMat.dispose();
    lobbyLightMat.dispose();
  });

  // Ground-floor concrete podium & entrance awning
  const podiumGeo = owned.geo(
    Geometry.box(width + 0.6, podiumH, depth + 0.6)
      .bevel(0.06)
      .translate(0, podiumH / 2, 0)
      .boxProjectUV(3)
      .build({ cache }),
  );
  const podium = new Mesh(podiumGeo, podiumMat);
  podium.castShadow = podium.receiveShadow = true;
  root.add(podium);

  // Illuminated lobby glass band
  const lobbyGeo = owned.geo(
    Geometry.box(width * 0.68, podiumH * 0.56, depth + 0.68).translate(0, podiumH * 0.42, 0).build({ cache }),
  );
  root.add(new Mesh(lobbyGeo, lobbyLightMat));

  // Main upper tower facade
  const towerGeo = owned.geo(
    Geometry.box(width, towerH, depth).bevel(0.08).translate(0, podiumH + towerH / 2, 0).build({ cache }),
  );
  const tower = new Mesh(towerGeo, facadeMat);
  tower.castShadow = tower.receiveShadow = true;
  root.add(tower);

  // Roof parapet, cornice accent band & rooftop HVAC penthouse
  const crownGeo = owned.geo(
    Geometry.box(width + 0.45, 0.55, depth + 0.45)
      .bevel(0.05)
      .translate(0, totalH + 0.28, 0)
      .build({ cache }),
  );
  root.add(new Mesh(crownGeo, accentMat));

  const hvacGeo = owned.geo(
    Geometry.box(width * 0.36, 2.2, depth * 0.34)
      .bevel(0.08)
      .translate(-width * 0.14, totalH + 1.1, -depth * 0.1)
      .merge(Geometry.box(2.4, 1.4, 1.8).bevel(0.06).translate(width * 0.22, totalH + 0.7, depth * 0.15))
      .boxProjectUV(2.5)
      .build({ cache }),
  );
  const hvac = new Mesh(hvacGeo, roofMat);
  hvac.castShadow = true;
  root.add(hvac);

  let isPowered = true;
  let disposed = false;
  let attachedBody = null;

  const asset = {
    root,
    kind: 'building',
    style,
    dimensions: Object.freeze({ width, depth, height: totalH }),
    get powered() {
      return isPowered;
    },
    get disposed() {
      return disposed;
    },
    setPower(on) {
      isPowered = Boolean(on);
      facadeMat.map = isPowered ? litTex : darkTex;
      facadeMat.needsUpdate = true;
      lobbyLightMat.color.setHex(isPowered ? 0xffe2a8 : 0x1b232c);
      return asset;
    },
    attachPhysics(owner, physicsOptions = {}) {
      const physics = owner?.physics ?? owner;
      if (typeof physics?.attach !== 'function')
        throw TypeError('Expected a Game/Level with physics or a GamePhysics service');
      const proxy = new Group();
      proxy.position.set(0, totalH / 2, 0);
      root.add(proxy);
      root.updateMatrixWorld(true);
      attachedBody = physics.attach(proxy, {
        type: 'static',
        collider: 'box',
        size: [width, totalH, depth],
        ...physicsOptions,
      });
      return attachedBody;
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      attachedBody?.destroy?.();
      attachedBody = null;
      root.removeFromParent();
      owned.disposeAll();
    },
  };
  return asset;
}

/**
 * Integrated Waterfront Harbor City District combining P0-P4:
 * Animated Ocean + Coastal Rocks + Quay Cranes + Freighter + Container Yard +
 * Wet Asphalt Boulevard + Streetlights + Multi-Story Architecture + Coastal Grove.
 */
export function createDistrict(options = {}) {
  const {
    seed = 2026,
    containers = 240,
    cranes = 2,
    warehouses = 2,
    buildings = 5,
    trees = 42,
    rocks = 14,
    weathering = 0.45,
    wetness = 0.68,
    resolution = 256,
    cache = defaultForgeCache,
  } = options;

  const s = normalizeSeed(seed);
  const rng = createRng(s);
  const owned = trackDisposers();
  const root = new Group();
  root.name = `district:${s}`;

  // --- Concrete Waterfront Landmass (z <= 0) & Animated Coastal Ocean (z > 0) ---
  const groundMat = owned.mat(
    Materials.weatheredConcrete({
      color: '#636970',
      cracks: 0.28,
      grime: 0.38,
      wetness,
      resolution,
      repeat: [46, 32],
      seed: s + 7,
      cache,
    }),
  );
  const deckGeo = owned.geo(
    Geometry.box(280, 2.4, 200).bevel(0.1).translate(0, -1.2, -100).build({ cache }),
  );
  const deck = new Mesh(deckGeo, groundMat);
  deck.receiveShadow = true;
  root.add(deck);

  const ocean = createOcean({ width: 700, depth: 360, waveHeight: 0.24, seed: s + 13 });
  ocean.root.position.set(0, -1.45, 180);
  root.add(ocean.root);

  // --- Harbor Waterfront Strip: Cranes + Freighter ---
  const craneList = [];
  for (let i = 0; i < Math.max(0, Math.min(6, cranes)); i++) {
    const x = cranes === 1 ? -18 : -44 + i * 34;
    const crane = createCrane({
      height: 23,
      span: 14,
      boomLength: 30,
      backreach: 11,
      color: i % 2 === 0 ? '#c95c22' : '#25618c',
      rust: weathering * 0.65,
      wear: weathering,
      wetness,
      resolution,
      seed: s + 100 + i * 17,
      cache,
    });
    crane.root.position.set(x, 0, -11);
    crane.setTrolley(0.65 + (i % 2) * 0.15, { immediate: true });
    crane.setHoist(0.35 + (i % 2) * 0.2, { immediate: true });
    root.add(crane.root);
    craneList.push(crane);
  }

  const freighter = createFreighter({
    length: 64,
    beam: 14,
    rust: weathering * 0.75,
    wear: weathering,
    wetness,
    resolution,
    seed: s + 200,
    cache,
  });
  freighter.root.position.set(-28, -0.35, 10.5);
  root.add(freighter.root);

  // --- West Industrial Terminal: Container Yard & Warehouses ---
  const yard =
    containers > 0
      ? createContainerYard({
          count: containers,
          seed: s + 300,
          maxStack: 3,
          rowsPerBay: 4,
          rust: weathering * 0.75,
          wear: weathering * 1.1,
          wetness,
          resolution,
          decals: true,
          interactiveCount: Math.min(1, containers),
          cache,
        })
      : null;
  if (yard) {
    yard.root.position.set(-46, 0, -56);
    root.add(yard.root);
  }

  const warehouseList = [];
  for (let i = 0; i < Math.max(0, Math.min(4, warehouses)); i++) {
    const wh = createWarehouse({
      width: 26,
      depth: 15,
      height: 8.2,
      bays: 3,
      label: `PIER 0${i + 1} DEPOT`,
      code: `WH-0${i + 1}`,
      rust: weathering * 0.65,
      wear: weathering,
      wetness,
      resolution,
      seed: s + 400 + i * 19,
      cache,
    });
    wh.root.position.set(-64 + i * 34, 0, -112);
    wh.setBayOpen(i === 0 ? 0.7 : 0);
    root.add(wh.root);
    warehouseList.push(wh);
  }

  // --- P3 Urban Waterfront Boulevard, Streetlights & Multi-Story Port City Block ---
  const mainRoad = createRoad({
    length: 220,
    width: 11,
    sidewalkWidth: 2.4,
    crosswalks: true,
    wetness,
    resolution,
    seed: s + 500,
    cache,
  });
  mainRoad.root.position.set(0, 0, -26);
  root.add(mainRoad.root);

  const crossRoad = createRoad({
    length: 115,
    width: 9.5,
    sidewalkWidth: 2.0,
    crosswalks: true,
    wetness,
    resolution,
    seed: s + 509,
    cache,
  });
  crossRoad.root.rotation.y = Math.PI / 2;
  crossRoad.root.position.set(16, 0.005, -84);
  root.add(crossRoad.root);

  const lamps = [];
  for (let x = -80; x <= 90; x += 24) {
    const lamp = createStreetLight({
      height: 9.2,
      armLength: 2.2,
      doubleArm: false,
      powered: true,
      wetness,
      seed: s + 550 + x,
      cache,
    });
    lamp.root.position.set(x, 0, -33.5);
    root.add(lamp.root);
    lamps.push(lamp);
  }

  const buildingList = [];
  const styles = ['port-hq', 'office', 'residential', 'office', 'residential'];
  const bCoords = [
    [40, -52, 22, 16, 9],
    [68, -50, 18, 15, 7],
    [94, -52, 16, 14, 5],
    [42, -84, 20, 15, 11],
    [72, -84, 18, 16, 6],
    [96, -84, 16, 14, 8],
  ];
  for (let i = 0; i < Math.min(bCoords.length, Math.max(1, buildings)); i++) {
    const [bx, bz, bw, bd, fl] = bCoords[i];
    const b = createBuilding({
      width: bw,
      depth: bd,
      floors: fl,
      style: styles[i % styles.length],
      wetness,
      resolution: Math.min(resolution, 128),
      seed: s + 600 + i * 29,
      cache,
    });
    b.root.position.set(bx, 0, bz);
    root.add(b.root);
    buildingList.push(b);
  }

  // --- P4 Coastal Promenade Grove & Shoreline Boulders (East Waterfront) ---
  const grove = createGrove({
    count: trees,
    style: 'pine',
    area: [78, 14],
    height: 7.4,
    wetness,
    seed: s + 700,
    cache,
  });
  grove.root.position.set(58, 0, -10);
  root.add(grove.root);

  const rockList = [];
  for (let i = 0; i < Math.max(0, Math.min(30, rocks)); i++) {
    const rock = createRock({
      radius: 1.3 + rng() * 1.4,
      squashY: 0.55 + rng() * 0.25,
      moss: 0.28,
      wetness: 0.72,
      resolution: 128,
      seed: s + 800 + i * 11,
      cache,
    });
    rock.root.position.set(24 + i * 6.5 + (rng() - 0.5) * 3, -1.35, 1.5 + rng() * 4.5);
    rock.root.rotation.y = rng() * Math.PI * 2;
    root.add(rock.root);
    rockList.push(rock);
  }

  let disposed = false;
  return {
    root,
    kind: 'district',
    ocean,
    cranes: craneList,
    freighter,
    yard,
    warehouses: warehouseList,
    roads: [mainRoad, crossRoad],
    streetLights: lamps,
    buildings: buildingList,
    grove,
    rocks: rockList,
    get disposed() {
      return disposed;
    },
    setPower(on) {
      for (const b of buildingList) b.setPower(on);
      for (const l of lamps) l.setPower(on);
      for (const w of warehouseList) w.setPower(on);
      for (const c of craneList) c.setPower(on);
      freighter.setPower(on);
    },
    update(dt = 1 / 60, timeSeconds = 0) {
      if (disposed) return;
      ocean.update(timeSeconds);
      freighter.update(timeSeconds);
      for (const c of craneList) c.update(dt);
      for (const w of warehouseList) w.update(dt);
      yard?.update(dt);
    },
    stats: Object.freeze({
      cranes: craneList.length,
      warehouses: warehouseList.length,
      buildings: buildingList.length,
      streetLights: lamps.length,
      containers: yard?.count ?? 0,
      trees: grove.count,
      rocks: rockList.length,
    }),
    dispose() {
      if (disposed) return;
      disposed = true;
      root.removeFromParent();
      ocean.dispose();
      freighter.dispose();
      yard?.dispose();
      mainRoad.dispose();
      crossRoad.dispose();
      grove.dispose();
      for (const c of craneList) c.dispose();
      for (const w of warehouseList) w.dispose();
      for (const l of lamps) l.dispose();
      for (const b of buildingList) b.dispose();
      for (const r of rockList) r.dispose();
      owned.disposeAll();
    },
  };
}
