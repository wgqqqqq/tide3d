// L3 P2 Industrial Machinery & Maritime Harbor Assets:
// Port Quay Crane, Industrial Warehouse, Container Freighter, and Parametric Harbor Composition.
// All built on Forge L1/L2 primitives + shared ForgeCache with standard @tide3d/three output.
import {
  Color,
  Group,
  InstancedBufferAttribute,
  InstancedMesh,
  Matrix4,
  Mesh,
  MeshBasicMaterial,
  MeshPhysicalMaterial,
  MeshStandardMaterial,
  PlaneGeometry,
} from '@tide3d/three';
import { createContainer, createContainerYard } from './assets.js';
import { defaultForgeCache } from './cache.js';
import { Decals } from './decals.js';
import { Geometry } from './geometry.js';
import { Materials } from './materials.js';
import { Parts } from './parts.js';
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
    part(p) {
      list.push(() => p.userData?.forgePart?.dispose?.());
      return p;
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

/**
 * Articulated Ship-to-Shore Quay Gantry Crane.
 * Rests on y = 0; boom extends along +Z (waterside) and -Z (landside backreach).
 * Supports crane slewing/heading (`rotateTo`), trolley travel (`setTrolley`),
 * and cable hoist spreader elevation (`setHoist`).
 */
export function createCrane(options = {}) {
  const {
    height = 24,
    span = 14,
    boomLength = 34,
    backreach = 12,
    color = '#c95c22',
    accentColor = '#e6b432',
    rust = 0.28,
    wear = 0.52,
    wetness = 0.55,
    resolution = 256,
    seed = 3101,
    cache = defaultForgeCache,
  } = options;

  const s = normalizeSeed(seed);
  const owned = trackDisposers();
  const root = new Group();
  root.name = `crane:${s}`;

  const paintMat = owned.mat(
    Materials.paintedSteel({
      color,
      paintThickness: 0.75,
      scratches: wear * 0.6,
      edgeWear: wear,
      rust,
      rustStreaks: rust * 1.1,
      dust: 0.14,
      wetness,
      resolution,
      seed: s,
      ribEdges: false,
      cache,
    }),
  );
  const accentMat = owned.mat(
    Materials.paintedSteel({
      color: accentColor,
      paintThickness: 0.75,
      scratches: wear * 0.5,
      edgeWear: wear * 0.8,
      rust: rust * 0.7,
      wetness,
      resolution: Math.min(resolution, 128),
      seed: s + 13,
      ribEdges: false,
      cache,
    }),
  );
  const steelMat = owned.mat(
    Materials.galvanizedSteel({
      color: '#5a646e',
      wear: 0.55,
      rust: rust * 0.7,
      wetness,
      resolution: Math.min(resolution, 128),
      seed: s + 29,
      cache,
    }),
  );
  const darkMat = owned.mat(
    Materials.rubber({ color: '#1a1e24', wear: 0.4, resolution: 64, seed: s + 41, cache }),
  );
  const glassMat = new MeshPhysicalMaterial({
    color: 0x2a4d66,
    roughness: 0.12,
    metalness: 0.15,
    clearcoat: 0.9,
  });
  const beaconMat = new MeshBasicMaterial({ color: 0xff3b2f });
  const floodMat = new MeshBasicMaterial({ color: 0xffe4a8 });
  owned.custom(() => {
    glassMat.dispose();
    beaconMat.dispose();
    floodMat.dispose();
  });

  // Slewing / turntable pivot (allows rotateTo(deg) cleanly)
  const rig = new Group();
  rig.name = 'crane-rig';
  root.add(rig);

  const halfSpanX = span / 2;
  const halfSpanZ = span * 0.46;
  const deckY = height * 0.64;
  const apexY = height;

  // --- Portal Base: 4 rail bogies, 4 heavy A-frame legs, portal crossbeams ---
  const frameParts = [];
  for (const sx of [-1, 1]) {
    for (const sz of [-1, 1]) {
      const bx = sx * halfSpanX;
      const bz = sz * halfSpanZ;
      // Rail bogie beam
      frameParts.push(Geometry.box(2.6, 0.9, 1.35).bevel(0.06).translate(bx, 0.45, bz));
      // Vertical / tapered heavy portal leg
      frameParts.push(Geometry.box(0.95, deckY - 0.9, 0.95).bevel(0.05).translate(bx, 0.9 + (deckY - 0.9) / 2, bz));
      // Upper A-frame mast rising to apex
      frameParts.push(
        Geometry.box(0.72, apexY - deckY, 0.72)
          .bevel(0.04)
          .translate(bx * 0.72, deckY + (apexY - deckY) / 2, bz * 0.42),
      );
    }
    // Lower sill tie-beam along Z
    frameParts.push(Geometry.box(0.85, 0.85, halfSpanZ * 2).bevel(0.05).translate(sx * halfSpanX, 1.3, 0));
    // Portal deck longitudinal girder along Z
    frameParts.push(Geometry.box(1.1, 1.4, halfSpanZ * 2 + 2.2).bevel(0.06).translate(sx * halfSpanX, deckY, 0));
    // Apex top crossbeam
    frameParts.push(Geometry.box(0.7, 0.7, halfSpanZ * 0.95).bevel(0.04).translate(sx * halfSpanX * 0.72, apexY, 0));
  }
  // Transverse portal cross-beams along X (high clearance for trucks & containers underneath!)
  for (const sz of [-1, 1]) {
    frameParts.push(Geometry.box(span + 1.2, 1.35, 1.05).bevel(0.06).translate(0, deckY, sz * halfSpanZ));
    frameParts.push(Geometry.box(span + 0.6, 0.75, 0.65).bevel(0.04).translate(0, deckY * 0.56, sz * halfSpanZ));
  }
  // Apex transverse tie beam
  frameParts.push(Geometry.box(span * 0.76, 0.75, 0.75).bevel(0.04).translate(0, apexY, 0));

  // Cantilevered twin main boom girders along Z (-backreach .. +boomLength)
  const totalBoom = boomLength + backreach;
  const boomCenterZ = (boomLength - backreach) / 2;
  const boomY = deckY + 1.3;
  for (const sx of [-1, 1]) {
    frameParts.push(
      Geometry.box(0.85, 1.35, totalBoom).bevel(0.05).translate(sx * 2.1, boomY, boomCenterZ),
    );
  }
  // Boom cross struts every 4.5m
  for (let z = -backreach + 1; z <= boomLength - 1; z += 4.5) {
    frameParts.push(Geometry.box(4.6, 0.42, 0.38).translate(0, boomY + 0.55, z));
  }

  // Machinery house mounted on portal deck
  frameParts.push(Geometry.box(span * 0.78, 3.2, 6.4).bevel(0.08).translate(0, deckY + 2.9, -2.5));

  let mergedFrame = frameParts[0];
  for (let i = 1; i < frameParts.length; i++) mergedFrame = mergedFrame.merge(frameParts[i]);
  const frameGeo = owned.geo(mergedFrame.boxProjectUV(3.5).build({ cache }));
  const frameMesh = new Mesh(frameGeo, paintMat);
  frameMesh.name = 'crane-structure';
  frameMesh.castShadow = frameMesh.receiveShadow = true;
  rig.add(frameMesh);

  // Diagonal forestay & backstay tension cables + machinery house catwalk rails
  const cableParts = [];
  const addBarBetween = (x1, y1, z1, x2, y2, z2, r = 0.085) => {
    const dx = x2 - x1,
      dy = y2 - y1,
      dz = z2 - z1;
    const len = Math.hypot(dx, dy, dz);
    if (len < 0.1) return;
    const pitch = Math.atan2(Math.hypot(dx, dz), dy);
    const yaw = Math.atan2(dx, dz);
    cableParts.push(
      Geometry.cylinder(r, r, len, 6)
        .rotateX(pitch)
        .rotateY(yaw)
        .translate((x1 + x2) / 2, (y1 + y2) / 2, (z1 + z2) / 2),
    );
  };
  for (const sx of [-1, 1]) {
    const ax = sx * halfSpanX * 0.72;
    const gx = sx * 2.1;
    addBarBetween(ax, apexY, 0, gx, boomY + 0.6, boomLength * 0.55, 0.09);
    addBarBetween(ax, apexY, 0, gx, boomY + 0.6, boomLength * 0.92, 0.09);
    addBarBetween(ax, apexY, 0, gx, boomY + 0.6, -backreach * 0.88, 0.09);
    // Diagonal leg braces
    addBarBetween(sx * halfSpanX, 1.3, -halfSpanZ, sx * halfSpanX, deckY, 0, 0.18);
    addBarBetween(sx * halfSpanX, 1.3, halfSpanZ, sx * halfSpanX, deckY, 0, 0.18);
  }
  let cableBuilder = cableParts[0];
  for (let i = 1; i < cableParts.length; i++) cableBuilder = cableBuilder.merge(cableParts[i]);
  const cableGeo = owned.geo(cableBuilder.build({ cache }));
  const cableMesh = new Mesh(cableGeo, steelMat);
  cableMesh.castShadow = true;
  rig.add(cableMesh);

  // Rail wheels under each bogie
  const wheelGeo = owned.geo(Geometry.cylinder(0.36, 0.36, 0.28, 12).rotateZ(Math.PI / 2).build({ cache }));
  for (const sx of [-1, 1]) {
    for (const sz of [-1, 1]) {
      for (const ox of [-0.75, 0.75]) {
        const w = new Mesh(wheelGeo, darkMat);
        w.position.set(sx * halfSpanX + ox, 0.36, sz * halfSpanZ);
        rig.add(w);
      }
    }
  }

  // Aviation beacons on apex + boom floodlights
  const beaconGeo = owned.geo(Geometry.box(0.35, 0.35, 0.35).build({ cache }));
  for (const sx of [-1, 1]) {
    const b = new Mesh(beaconGeo, beaconMat);
    b.position.set(sx * halfSpanX * 0.72, apexY + 0.55, 0);
    rig.add(b);
  }
  const lampGeo = owned.geo(Geometry.box(0.9, 0.22, 0.5).build({ cache }));
  for (const z of [boomLength * 0.35, boomLength * 0.75]) {
    const lamp = new Mesh(lampGeo, floodMat);
    lamp.position.set(0, boomY - 0.75, z);
    rig.add(lamp);
  }

  // --- Articulated Trolley + Operator Cab + Cable Hoist Spreader ---
  const trolley = new Group();
  trolley.name = 'crane-trolley';
  trolley.position.set(0, boomY - 0.7, boomLength * 0.45);
  rig.add(trolley);

  const trolleyFrameGeo = owned.geo(
    Geometry.box(4.6, 0.65, 3.2).bevel(0.04).boxProjectUV(2).build({ cache }),
  );
  const trolleyMesh = new Mesh(trolleyFrameGeo, accentMat);
  trolleyMesh.castShadow = true;
  trolley.add(trolleyMesh);

  // Suspended operator cab underneath trolley
  const cabGeo = owned.geo(Geometry.box(2.0, 1.85, 2.3).bevel(0.05).translate(0, -1.35, 0.2).build({ cache }));
  const cabMesh = new Mesh(cabGeo, paintMat);
  const cabWindowGeo = owned.geo(Geometry.box(1.85, 1.0, 2.36).translate(0, -1.35, 0.2).build({ cache }));
  const cabWindow = new Mesh(cabWindowGeo, glassMat);
  trolley.add(cabMesh, cabWindow);

  // Spreader beam (ISO 40ft container grabber) + 4 telescoping cable lines
  const spreader = new Group();
  spreader.name = 'crane-spreader';
  trolley.add(spreader);

  const spreaderGeo = owned.geo(
    Geometry.box(12.2, 0.48, 2.5)
      .bevel(0.04)
      .merge(Geometry.box(3.4, 0.55, 2.6).bevel(0.04).translate(0, 0.45, 0))
      .boxProjectUV(2.5)
      .build({ cache }),
  );
  const spreaderMesh = new Mesh(spreaderGeo, accentMat);
  spreaderMesh.castShadow = true;
  spreader.add(spreaderMesh);

  const hoistCableGeo = owned.geo(Geometry.cylinder(0.032, 0.032, 1, 6).build({ cache }));
  const hoistCables = [];
  for (const [cx, cz] of [
    [-1.4, -0.9],
    [1.4, -0.9],
    [-1.4, 0.9],
    [1.4, 0.9],
  ]) {
    const line = new Mesh(hoistCableGeo, steelMat);
    line.position.set(cx, -0.5, cz);
    trolley.add(line);
    hoistCables.push(line);
  }

  // --- Articulation state ---
  let yaw = 0;
  let targetYaw = 0;
  let trolleyNorm = 0.55; // 0 = backreach end, 1 = waterside tip
  let targetTrolley = 0.55;
  let hoistNorm = 0.42; // 0 = bottom near ground, 1 = tucked up under trolley
  let targetHoist = 0.42;
  let powered = true;

  const applyArticulation = () => {
    rig.rotation.y = yaw;
    const minZ = -backreach + 2.5;
    const maxZ = boomLength - 2.5;
    trolley.position.z = minZ + (maxZ - minZ) * trolleyNorm;
    const minDrop = 3.2;
    const maxDrop = boomY - 3.6;
    const drop = maxDrop - (maxDrop - minDrop) * hoistNorm;
    spreader.position.y = -drop;
    for (const line of hoistCables) {
      line.scale.y = drop;
      line.position.y = -drop / 2;
    }
  };
  applyArticulation();

  let disposed = false;
  let attachedBody = null;

  const asset = {
    root,
    kind: 'crane',
    parts: Object.freeze({ rig, trolley, spreader }),
    get angleDegrees() {
      return (yaw * 180) / Math.PI;
    },
    get trolley() {
      return trolleyNorm;
    },
    get hoist() {
      return hoistNorm;
    },
    get powered() {
      return powered;
    },
    get disposed() {
      return disposed;
    },
    rotateTo(degrees, { immediate = false } = {}) {
      targetYaw = (degrees * Math.PI) / 180;
      if (immediate) {
        yaw = targetYaw;
        applyArticulation();
      }
      return asset;
    },
    setTrolley(t, { immediate = false } = {}) {
      targetTrolley = clamp01(t);
      if (immediate) {
        trolleyNorm = targetTrolley;
        applyArticulation();
      }
      return asset;
    },
    setHoist(h, { immediate = false } = {}) {
      targetHoist = clamp01(h);
      if (immediate) {
        hoistNorm = targetHoist;
        applyArticulation();
      }
      return asset;
    },
    setPower(on) {
      powered = Boolean(on);
      beaconMat.color.setHex(powered ? 0xff3b2f : 0x331210);
      floodMat.color.setHex(powered ? 0xffe4a8 : 0x262a30);
      return asset;
    },
    update(dt = 1 / 60) {
      if (disposed) return false;
      const step = Math.max(0, Math.min(0.2, dt));
      const rate = 1 - Math.exp(-3.2 * step);
      let moved = false;
      if (Math.abs(targetYaw - yaw) > 1e-4) {
        yaw += (targetYaw - yaw) * rate;
        moved = true;
      }
      if (Math.abs(targetTrolley - trolleyNorm) > 1e-4) {
        trolleyNorm += (targetTrolley - trolleyNorm) * rate;
        moved = true;
      }
      if (Math.abs(targetHoist - hoistNorm) > 1e-4) {
        hoistNorm += (targetHoist - hoistNorm) * rate;
        moved = true;
      }
      if (moved) applyArticulation();
      return moved;
    },
    attachPhysics(owner, physicsOptions = {}) {
      const physics = owner?.physics ?? owner;
      if (typeof physics?.attach !== 'function')
        throw TypeError('Expected a Game/Level with physics or a GamePhysics service');
      const proxy = new Group();
      proxy.position.set(0, height / 2, 0);
      root.add(proxy);
      root.updateMatrixWorld(true);
      attachedBody = physics.attach(proxy, {
        type: 'static',
        collider: 'box',
        size: [span + 2, height, span + 2],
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
 * Industrial Port Warehouse with corrugated steel cladding, structural steel columns,
 * pitched roof + skylights, loading dock canopy, animated roll-up bay doors, and
 * switchable lighting power (`setPower(on)`).
 */
export function createWarehouse(options = {}) {
  const {
    width = 28,
    depth = 16,
    height = 8.5,
    bays = 3,
    color = '#4a5a6a',
    roofColor = '#343d47',
    accentColor = '#d48d28',
    label = 'BERTH 04 LOGISTICS',
    code = 'WH-04',
    rust = 0.28,
    wear = 0.48,
    wetness = 0.55,
    resolution = 256,
    seed = 3201,
    cache = defaultForgeCache,
  } = options;

  const s = normalizeSeed(seed);
  const owned = trackDisposers();
  const root = new Group();
  root.name = `warehouse:${code}`;

  const wallMat = owned.mat(
    Materials.paintedSteel({
      color,
      paintThickness: 0.74,
      scratches: wear * 0.55,
      edgeWear: wear,
      rust,
      rustStreaks: rust * 1.15,
      dust: 0.22,
      wetness,
      resolution,
      repeat: [Math.max(2, Math.round(width / 6)), 1],
      seed: s,
      cache,
    }),
  );
  const roofMat = owned.mat(
    Materials.paintedSteel({
      color: roofColor,
      paintThickness: 0.7,
      scratches: 0.3,
      edgeWear: wear * 0.9,
      rust: clamp01(rust * 1.2),
      dust: 0.35,
      wetness,
      resolution: Math.min(resolution, 256),
      repeat: [Math.max(2, Math.round(width / 6)), 2],
      seed: s + 19,
      cache,
    }),
  );
  const plinthMat = owned.mat(
    Materials.weatheredConcrete({
      color: '#6b7075',
      cracks: 0.28,
      grime: 0.42,
      wetness,
      resolution: Math.min(resolution, 128),
      repeat: [4, 2],
      seed: s + 37,
      cache,
    }),
  );
  const shutterMat = owned.mat(
    Materials.galvanizedSteel({
      color: '#8c96a0',
      wear: 0.45,
      rust: rust * 0.65,
      wetness,
      resolution: Math.min(resolution, 128),
      seed: s + 53,
      cache,
    }),
  );
  const interiorMat = owned.mat(
    Materials.rubber({ color: '#14171c', wear: 0.2, resolution: 64, seed: s + 67, cache }),
  );
  const lightMat = new MeshBasicMaterial({ color: 0xffe2a3 });
  const accentMat = new MeshStandardMaterial({ color: new Color(accentColor), roughness: 0.55, metalness: 0.25 });
  owned.custom(() => {
    lightMat.dispose();
    accentMat.dispose();
  });

  const plinthH = 0.75;
  const wallH = height - plinthH;
  const halfW = width / 2;
  const halfD = depth / 2;

  // Concrete foundation plinth
  const plinthGeo = owned.geo(
    Geometry.box(width + 0.8, plinthH, depth + 1.4)
      .bevel(0.05)
      .translate(0, plinthH / 2, 0.3)
      .boxProjectUV(3)
      .build({ cache }),
  );
  const plinthMesh = new Mesh(plinthGeo, plinthMat);
  plinthMesh.castShadow = plinthMesh.receiveShadow = true;
  root.add(plinthMesh);

  // Corrugated exterior hull walls (+Z front, -Z back, ±X sides)
  const backWallGeo = owned.geo(
    Geometry.panel(width, wallH, 0.16)
      .corrugate({ spacing: 0.45, depth: 0.05, margin: 0.25, bothSides: false })
      .rotateY(Math.PI)
      .translate(0, plinthH + wallH / 2, -halfD)
      .build({ cache }),
  );
  const frontWallGeo = owned.geo(
    Geometry.panel(width, wallH, 0.16)
      .corrugate({ spacing: 0.45, depth: 0.05, margin: 0.25, bothSides: false })
      .translate(0, plinthH + wallH / 2, halfD)
      .build({ cache }),
  );
  const sideWallGeo = owned.geo(
    Geometry.panel(depth, wallH, 0.16)
      .corrugate({ spacing: 0.45, depth: 0.05, margin: 0.25, bothSides: false })
      .rotateY(Math.PI / 2)
      .build({ cache }),
  );

  const backWall = new Mesh(backWallGeo, wallMat);
  const frontWall = new Mesh(frontWallGeo, wallMat);
  const rightWall = new Mesh(sideWallGeo, wallMat);
  rightWall.position.set(halfW, plinthH + wallH / 2, 0);
  const leftWall = new Mesh(sideWallGeo, wallMat);
  leftWall.rotation.y = Math.PI;
  leftWall.position.set(-halfW, plinthH + wallH / 2, 0);
  for (const m of [backWall, frontWall, rightWall, leftWall]) {
    m.castShadow = m.receiveShadow = true;
    root.add(m);
  }

  // Structural corner steel I-beam pilasters & fascia accent stripe
  for (const sx of [-1, 1]) {
    for (const sz of [-1, 1]) {
      const col = owned.part(
        Parts.steelBeam({
          length: wallH,
          width: 0.34,
          height: 0.36,
          profile: 'H',
          material: shutterMat,
          cache,
        }),
      );
      col.rotation.z = Math.PI / 2;
      col.position.set(sx * (halfW + 0.05), plinthH + wallH / 2, sz * (halfD + 0.05));
      root.add(col);
    }
  }
  const stripeGeo = owned.geo(
    Geometry.box(width + 0.32, 0.38, depth + 0.32).translate(0, height - 0.55, 0).build({ cache }),
  );
  root.add(new Mesh(stripeGeo, accentMat));

  // Pitched corrugated gable roof (two angled slopes + ridge cap)
  const slopeAngle = 0.18;
  const slopeWidth = (depth / 2 + 0.9) / Math.cos(slopeAngle);
  const ridgeRise = (depth / 2) * Math.tan(slopeAngle);
  const roofSlopeGeo = owned.geo(
    Geometry.panel(width + 1.2, slopeWidth, 0.14)
      .corrugate({ spacing: 0.5, depth: 0.045, margin: 0.2, bothSides: false })
      .rotateX(-Math.PI / 2)
      .build({ cache }),
  );
  const roofFront = new Mesh(roofSlopeGeo, roofMat);
  roofFront.position.set(0, height + ridgeRise * 0.5, depth * 0.25 + 0.2);
  roofFront.rotation.x = slopeAngle;
  const roofBack = new Mesh(roofSlopeGeo, roofMat);
  roofBack.position.set(0, height + ridgeRise * 0.5, -(depth * 0.25 + 0.2));
  roofBack.rotation.x = -slopeAngle;
  roofFront.castShadow = roofBack.castShadow = true;
  roofFront.receiveShadow = roofBack.receiveShadow = true;
  root.add(roofFront, roofBack);

  const ridgeGeo = owned.geo(
    Geometry.box(width + 1.3, 0.28, 0.55).bevel(0.05).translate(0, height + ridgeRise + 0.1, 0).build({ cache }),
  );
  root.add(new Mesh(ridgeGeo, roofMat));

  // Loading dock canopy along front (+Z)
  const canopyGeo = owned.geo(
    Geometry.box(width - 1.2, 0.22, 3.2)
      .bevel(0.04)
      .translate(0, plinthH + 4.9, halfD + 1.65)
      .build({ cache }),
  );
  const canopy = new Mesh(canopyGeo, roofMat);
  canopy.castShadow = canopy.receiveShadow = true;
  root.add(canopy);

  // Loading bay recesses, animated roll-up doors, overhead bay lights & safety bollards
  const bayCount = Math.max(1, Math.min(8, Math.round(bays)));
  const bayW = Math.min(4.2, (width - 3.6) / bayCount - 1.4);
  const bayH = Math.min(4.2, wallH - 2.6);
  const baySpan = width - 4.4;
  const recessGeo = owned.geo(Geometry.box(bayW, bayH, 0.18).build({ cache }));
  const shutterGeo = owned.geo(
    Geometry.panel(bayW - 0.12, bayH - 0.08, 0.08)
      .corrugate({ spacing: 0.24, depth: 0.024, margin: 0.05, bothSides: false })
      .build({ cache }),
  );
  const lampGeo = owned.geo(Geometry.box(bayW * 0.55, 0.18, 0.28).build({ cache }));
  const bollardGeo = owned.geo(Geometry.cylinder(0.11, 0.11, 1.05, 10).build({ cache }));

  const shutters = [];
  for (let i = 0; i < bayCount; i++) {
    const bx = bayCount === 1 ? 0 : -baySpan / 2 + (i / (bayCount - 1)) * baySpan;
    const recess = new Mesh(recessGeo, interiorMat);
    recess.position.set(bx, plinthH + bayH / 2, halfD + 0.08);
    root.add(recess);

    const shutter = new Mesh(shutterGeo, shutterMat);
    shutter.position.set(bx, plinthH + bayH / 2, halfD + 0.16);
    shutter.castShadow = true;
    root.add(shutter);
    shutters.push({ mesh: shutter, baseY: plinthH + bayH / 2, height: bayH });

    // Overhead loading bay floodlight
    const lamp = new Mesh(lampGeo, lightMat);
    lamp.position.set(bx, plinthH + bayH + 0.48, halfD + 0.32);
    root.add(lamp);

    // Safety bollards flanking each bay
    for (const side of [-1, 1]) {
      const b = new Mesh(bollardGeo, accentMat);
      b.position.set(bx + side * (bayW / 2 + 0.32), plinthH + 0.52, halfD + 0.55);
      b.castShadow = true;
      root.add(b);
    }
  }

  // Clerestory illuminated windows along upper front fascia
  const winGeo = owned.geo(Geometry.box(width * 0.78, 0.55, 0.12).build({ cache }));
  const clerestory = new Mesh(winGeo, lightMat);
  clerestory.position.set(0, height - 1.25, halfD + 0.12);
  root.add(clerestory);

  // Exterior weathered stencil sign
  if (label) {
    const signMat = owned.mat(
      Decals.sideStencil({
        logo: label,
        serial: code,
        isoCode: 'PORT',
        accentColor,
        wear: wear * 0.6,
        rust: rust * 0.4,
        seed: s + 91,
        cache,
      }),
    );
    const signGeo = owned.geo(new PlaneGeometry(Math.min(11, width * 0.45), Math.min(2.75, width * 0.112)));
    const sign = new Mesh(signGeo, signMat);
    sign.position.set(0, height - 1.4, -halfD - 0.16);
    sign.rotation.y = Math.PI;
    root.add(sign);
  }

  let bayOpen = 0;
  let targetBayOpen = 0;
  let powered = true;
  let disposed = false;
  let attachedBody = null;

  const applyShutters = () => {
    const scaleY = Math.max(0.12, 1 - bayOpen * 0.85);
    for (const sh of shutters) {
      sh.mesh.scale.y = scaleY;
      sh.mesh.position.y = sh.baseY + (sh.height * (1 - scaleY)) / 2;
    }
  };

  const asset = {
    root,
    kind: 'warehouse',
    dimensions: Object.freeze({ width, depth, height }),
    get powered() {
      return powered;
    },
    get bayOpen() {
      return bayOpen;
    },
    get disposed() {
      return disposed;
    },
    setPower(on) {
      powered = Boolean(on);
      lightMat.color.setHex(powered ? 0xffe2a3 : 0x1d232b);
      return asset;
    },
    openBays() {
      targetBayOpen = 1;
      return asset;
    },
    closeBays() {
      targetBayOpen = 0;
      return asset;
    },
    setBayOpen(ratio) {
      bayOpen = targetBayOpen = clamp01(ratio);
      applyShutters();
      return asset;
    },
    update(dt = 1 / 60) {
      if (disposed) return false;
      const diff = targetBayOpen - bayOpen;
      if (Math.abs(diff) < 1e-4) return false;
      bayOpen += diff * (1 - Math.exp(-4.5 * Math.min(0.2, dt)));
      applyShutters();
      return true;
    },
    attachPhysics(owner, physicsOptions = {}) {
      const physics = owner?.physics ?? owner;
      if (typeof physics?.attach !== 'function')
        throw TypeError('Expected a Game/Level with physics or a GamePhysics service');
      const proxy = new Group();
      proxy.position.set(0, height / 2, 0);
      root.add(proxy);
      root.updateMatrixWorld(true);
      attachedBody = physics.attach(proxy, {
        type: 'static',
        collider: 'box',
        size: [width, height, depth],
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
 * Procedural Maritime Container Freighter built with Forge L1 extruded hull,
 * weathered marine steel PBR materials, illuminated bridge superstructure,
 * radar mast, and multi-tier instanced deck cargo containers.
 */
export function createFreighter(options = {}) {
  const {
    length = 68,
    beam = 14,
    hullColor = '#1c324a',
    waterlineColor = '#8a2d22',
    bridgeColor = '#dce2e8',
    rust = 0.36,
    wear = 0.55,
    wetness = 0.72,
    cargoRows = 4,
    cargoBays = 4,
    cargoTiers = 3,
    resolution = 256,
    seed = 3301,
    cache = defaultForgeCache,
  } = options;

  const s = normalizeSeed(seed);
  const rng = createRng(s);
  const owned = trackDisposers();
  const root = new Group();
  root.name = `freighter:${s}`;

  const hullMat = owned.mat(
    Materials.paintedSteel({
      color: hullColor,
      paintThickness: 0.72,
      scratches: wear * 0.6,
      edgeWear: wear,
      rust,
      rustStreaks: clamp01(rust * 1.35),
      dust: 0.1,
      wetness,
      resolution,
      repeat: [4, 1],
      seed: s,
      ribEdges: false,
      cache,
    }),
  );
  const bootMat = owned.mat(
    Materials.paintedSteel({
      color: waterlineColor,
      paintThickness: 0.68,
      edgeWear: wear * 1.1,
      rust: clamp01(rust * 1.25),
      wetness: 0.9,
      resolution: Math.min(resolution, 128),
      repeat: [4, 1],
      seed: s + 17,
      ribEdges: false,
      cache,
    }),
  );
  const bridgeMat = owned.mat(
    Materials.paintedSteel({
      color: bridgeColor,
      paintThickness: 0.8,
      scratches: 0.2,
      edgeWear: wear * 0.5,
      rust: rust * 0.45,
      rustStreaks: rust * 0.6,
      wetness,
      resolution: Math.min(resolution, 128),
      seed: s + 31,
      ribEdges: false,
      cache,
    }),
  );
  const deckMat = owned.mat(
    Materials.galvanizedSteel({
      color: '#46525e',
      wear: 0.6,
      rust: rust * 0.7,
      wetness,
      resolution: Math.min(resolution, 128),
      seed: s + 47,
      cache,
    }),
  );
  const bridgeLightMat = new MeshBasicMaterial({ color: 0xffd788 });
  const portLightMat = new MeshBasicMaterial({ color: 0xff3038 });
  const stbdLightMat = new MeshBasicMaterial({ color: 0x1ee69a });
  owned.custom(() => {
    bridgeLightMat.dispose();
    portLightMat.dispose();
    stbdLightMat.dispose();
  });

  // Ship hull planform (pointed bow at +X, transom stern at -X)
  const hullPlan = (l, b) => [
    [-l * 0.5, -b * 0.44],
    [l * 0.24, -b * 0.5],
    [l * 0.42, -b * 0.3],
    [l * 0.5, 0],
    [l * 0.42, b * 0.3],
    [l * 0.24, b * 0.5],
    [-l * 0.5, b * 0.44],
  ];

  // Lower red waterline anti-fouling hull (y = -1.6 .. +1.4)
  const lowerHullGeo = owned.geo(
    Geometry.extrudeProfile(hullPlan(length * 0.96, beam * 0.94), 3.0)
      .rotateX(-Math.PI / 2)
      .translate(0, -0.1, 0)
      .boxProjectUV(5)
      .build({ cache }),
  );
  const lowerHull = new Mesh(lowerHullGeo, bootMat);
  lowerHull.castShadow = lowerHull.receiveShadow = true;

  // Main navy freeboard hull (y = 1.4 .. 5.2)
  const upperHullGeo = owned.geo(
    Geometry.extrudeProfile(hullPlan(length, beam), 3.8)
      .rotateX(-Math.PI / 2)
      .translate(0, 3.3, 0)
      .boxProjectUV(5)
      .build({ cache }),
  );
  const upperHull = new Mesh(upperHullGeo, hullMat);
  upperHull.castShadow = upperHull.receiveShadow = true;

  // Raised forecastle bow deck + cargo hatch coaming deck
  const deckGeo = owned.geo(
    Geometry.box(length * 0.62, 0.55, beam * 0.84)
      .bevel(0.06)
      .translate(length * 0.04, 5.48, 0)
      .merge(
        Geometry.box(length * 0.14, 1.25, beam * 0.72)
          .bevel(0.08)
          .translate(length * 0.34, 5.8, 0),
      )
      .boxProjectUV(4)
      .build({ cache }),
  );
  const deckMesh = new Mesh(deckGeo, deckMat);
  deckMesh.receiveShadow = true;

  // Aft superstructure bridge tower
  const aftX = -length * 0.34;
  const superGeo = owned.geo(
    Geometry.box(9.4, 7.2, beam * 0.82)
      .bevel(0.08)
      .translate(aftX, 8.8, 0)
      .merge(Geometry.box(6.4, 3.2, beam * 1.06).bevel(0.06).translate(aftX + 0.8, 13.8, 0))
      .merge(Geometry.box(6.8, 0.55, beam * 1.1).bevel(0.05).translate(aftX + 0.8, 15.65, 0))
      .boxProjectUV(3.5)
      .build({ cache }),
  );
  const superMesh = new Mesh(superGeo, bridgeMat);
  superMesh.castShadow = superMesh.receiveShadow = true;

  // Smokestack funnel
  const funnelGeo = owned.geo(
    Geometry.box(3.4, 5.2, 2.8)
      .bevel(0.1)
      .translate(aftX - 3.6, 11.4, 0)
      .build({ cache }),
  );
  const funnelMesh = new Mesh(funnelGeo, bootMat);
  funnelMesh.castShadow = true;

  // Illuminated bridge windows + radar mast + port/starboard navigation lights
  const windowGeo = owned.geo(
    Geometry.box(6.55, 1.05, beam * 1.07).translate(aftX + 0.8, 14.0, 0).build({ cache }),
  );
  const windowMesh = new Mesh(windowGeo, bridgeLightMat);
  const mastGeo = owned.geo(
    Geometry.cylinder(0.18, 0.28, 5.2, 8).translate(aftX + 0.8, 18.4, 0).build({ cache }),
  );
  const mastMesh = new Mesh(mastGeo, deckMat);
  const navGeo = owned.geo(Geometry.box(0.45, 0.45, 0.45).build({ cache }));
  const portNav = new Mesh(navGeo, portLightMat);
  portNav.position.set(aftX + 1.2, 15.7, -beam * 0.54);
  const stbdNav = new Mesh(navGeo, stbdLightMat);
  stbdNav.position.set(aftX + 1.2, 15.7, beam * 0.54);

  root.add(lowerHull, upperHull, deckMesh, superMesh, funnelMesh, windowMesh, mastMesh, portNav, stbdNav);

  // Deck cargo containers (instanced beveled boxes sharing 1 cached Forge paintedSteel material + instanceColor!)
  const cargoPalette = ['#245680', '#842d22', '#205c4d', '#ba7924', '#465666', '#a14620'];
  const cLen = 8.4;
  const cWid = 2.44;
  const cH = 2.59;
  const cargoGeo = owned.geo(
    Geometry.box(cLen, cH, cWid)
      .bevel(0.05)
      .translate(0, cH / 2, 0)
      .boxProjectUV(3)
      .build({ cache }),
  );
  const cargoMat = owned.mat(
    Materials.paintedSteel({
      color: '#cfd6dc',
      paintThickness: 0.72,
      scratches: 0.3,
      edgeWear: 0.5,
      rust: rust * 0.65,
      wetness,
      resolution: Math.min(resolution, 128),
      seed: s + 89,
      cache,
    }),
  );
  const totalSlots = cargoBays * cargoRows * cargoTiers;
  const matrices = [];
  const colors = [];
  const tmpM = new Matrix4();
  const tmpC = new Color();
  const startX = -length * 0.14;
  for (let bay = 0; bay < cargoBays; bay++) {
    for (let row = 0; row < cargoRows; row++) {
      const stackH = Math.max(1, cargoTiers - (rng.chance(0.25) ? 1 : 0));
      for (let tier = 0; tier < stackH; tier++) {
        const cx = startX + bay * (cLen + 0.55);
        const cz = (row - (cargoRows - 1) / 2) * (cWid + 0.25);
        const cy = 5.75 + tier * cH;
        tmpM.makeTranslation(cx, cy, cz);
        matrices.push(tmpM.elements.slice());
        tmpC.set(rng.pick(cargoPalette));
        colors.push(tmpC.r, tmpC.g, tmpC.b);
      }
    }
  }
  const cargoInst = new InstancedMesh(cargoGeo, cargoMat, Math.max(1, matrices.length));
  cargoInst.name = 'freighter-cargo';
  cargoInst.castShadow = cargoInst.receiveShadow = true;
  cargoInst.instanceColor = new InstancedBufferAttribute(new Float32Array(colors), 3);
  for (let i = 0; i < matrices.length; i++) {
    tmpM.fromArray(matrices[i]);
    cargoInst.setMatrixAt(i, tmpM);
  }
  cargoInst.instanceMatrix.needsUpdate = true;
  cargoInst.instanceColor.needsUpdate = true;
  root.add(cargoInst);
  owned.custom(() => cargoInst.dispose());

  let powered = true;
  let disposed = false;

  const asset = {
    root,
    kind: 'freighter',
    cargoCount: matrices.length,
    capacity: totalSlots,
    get powered() {
      return powered;
    },
    get disposed() {
      return disposed;
    },
    setPower(on) {
      powered = Boolean(on);
      bridgeLightMat.color.setHex(powered ? 0xffd788 : 0x1a222b);
      portLightMat.color.setHex(powered ? 0xff3038 : 0x261012);
      stbdLightMat.color.setHex(powered ? 0x1ee69a : 0x10261c);
      return asset;
    },
    update(timeSeconds = 0) {
      if (disposed) return;
      // Subtle maritime harbor swell heave & roll
      root.position.y = Math.sin(timeSeconds * 0.9 + s * 0.01) * 0.12;
      root.rotation.x = Math.sin(timeSeconds * 0.7 + s * 0.02) * 0.008;
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      root.removeFromParent();
      owned.disposeAll();
    },
  };
  return asset;
}

/**
 * High-Level Parametric Harbor Composition (`Assets.harbor`).
 * Generates a coherent maritime port with quay apron, deep harbor water,
 * quay gantry cranes, industrial warehouses, docked freighters, and an instanced container yard.
 */
export function createHarbor(options = {}) {
  const {
    seed = 2026,
    warehouses: warehouseCount = 2,
    cranes: craneCount = 3,
    containers: containerCount = 400,
    freighters: freighterCount = 2,
    weathering = 0.45,
    wetness = 0.68,
    resolution = 256,
    cache = defaultForgeCache,
  } = options;

  const s = normalizeSeed(seed);
  const owned = trackDisposers();
  const root = new Group();
  root.name = `harbor:${s}`;

  // --- Quay Concrete Apron (z <= 0) & Harbor Channel Water (z > 0) ---
  const apronMat = owned.mat(
    Materials.weatheredConcrete({
      color: '#666c72',
      cracks: clamp01(weathering * 0.75),
      grime: clamp01(weathering * 0.85),
      wetness,
      resolution,
      repeat: [42, 24],
      seed: s + 11,
      cache,
    }),
  );
  const quayDeckGeo = owned.geo(
    Geometry.box(320, 2.4, 175)
      .bevel(0.12)
      .translate(0, -1.2, -87.5)
      .build({ cache }),
  );
  const quayDeck = new Mesh(quayDeckGeo, apronMat);
  quayDeck.receiveShadow = true;
  root.add(quayDeck);

  // Quay edge steel coping beam & crane rail tracks along z = -4.5 and z = -18.5
  const railMat = owned.mat(
    Materials.galvanizedSteel({ color: '#4c5660', wear: 0.6, rust: weathering * 0.7, wetness, resolution: 128, seed: s + 23, cache }),
  );
  const copingGeo = owned.geo(
    Geometry.box(320, 0.35, 0.7).translate(0, 0.05, -0.35)
      .merge(Geometry.box(320, 0.14, 0.22).translate(0, 0.07, -4.5))
      .merge(Geometry.box(320, 0.14, 0.22).translate(0, 0.07, -18.5))
      .build({ cache }),
  );
  root.add(new Mesh(copingGeo, railMat));

  // Reflective dark harbor water channel extending cleanly to the horizon
  const waterMat = new MeshPhysicalMaterial({
    color: 0x0b2133,
    roughness: 0.16,
    metalness: 0.16,
    clearcoat: 0.9,
    clearcoatRoughness: 0.1,
  });
  const waterGeo = owned.geo(new PlaneGeometry(1200, 600));
  const waterMesh = new Mesh(waterGeo, waterMat);
  waterMesh.rotation.x = -Math.PI / 2;
  waterMesh.position.set(0, -1.6, 300);
  waterMesh.receiveShadow = true;
  root.add(waterMesh);
  owned.custom(() => waterMat.dispose());

  // --- Quay Gantry Cranes lined along the waterfront rail track ---
  const cranes = [];
  const cCount = Math.max(0, Math.min(12, Math.round(craneCount)));
  for (let i = 0; i < cCount; i++) {
    const x = cCount === 1 ? 0 : (i - (cCount - 1) / 2) * 34;
    const crane = createCrane({
      height: 24,
      span: 14,
      boomLength: 32,
      backreach: 12,
      color: i % 2 === 0 ? '#c95c22' : '#25618c',
      rust: weathering * 0.65,
      wear: weathering,
      wetness,
      resolution,
      seed: s + 100 + i * 17,
      cache,
    });
    crane.root.position.set(x, 0, -11.5);
    crane.setTrolley(0.45 + (i % 3) * 0.18, { immediate: true });
    crane.setHoist(0.35 + (i % 2) * 0.25, { immediate: true });
    root.add(crane.root);
    cranes.push(crane);
  }

  // --- Docked Container Freighters moored along the quay ---
  const freighters = [];
  const fCount = Math.max(0, Math.min(6, Math.round(freighterCount)));
  for (let i = 0; i < fCount; i++) {
    const x = fCount === 1 ? 0 : (i - (fCount - 1) / 2) * 82;
    const ship = createFreighter({
      length: 66,
      beam: 14,
      hullColor: i % 2 === 0 ? '#1c324a' : '#223b3b',
      rust: weathering * 0.8,
      wear: weathering,
      wetness,
      resolution,
      seed: s + 200 + i * 29,
      cache,
    });
    ship.root.position.set(x, -0.4, 10.5);
    if (i % 2 === 1) ship.root.rotation.y = Math.PI;
    root.add(ship.root);
    freighters.push(ship);
  }

  // --- Instanced Container Yard behind the quay crane tracks ---
  const yard =
    containerCount > 0
      ? createContainerYard({
          count: containerCount,
          seed: s + 300,
          maxStack: 4,
          rowsPerBay: 5,
          rust: weathering * 0.78,
          wear: clamp01(weathering * 1.15),
          wetness,
          resolution,
          decals: true,
          interactiveCount: Math.min(2, containerCount),
          cache,
        })
      : null;
  if (yard) {
    yard.root.position.set(0, 0, -54);
    root.add(yard.root);
  }

  // --- Industrial Warehouses along the rear logistics corridor ---
  const warehouses = [];
  const wCount = Math.max(0, Math.min(10, Math.round(warehouseCount)));
  for (let i = 0; i < wCount; i++) {
    const x = wCount === 1 ? 0 : (i - (wCount - 1) / 2) * 38;
    const wh = createWarehouse({
      width: 28,
      depth: 16,
      height: 8.5,
      bays: 3,
      label: `TERMINAL BAY 0${i + 1}`,
      code: `WH-0${i + 1}`,
      rust: weathering * 0.65,
      wear: weathering,
      wetness,
      resolution,
      seed: s + 400 + i * 23,
      cache,
    });
    wh.root.position.set(x, 0, -130);
    root.add(wh.root);
    warehouses.push(wh);
  }

  let disposed = false;

  return {
    root,
    kind: 'harbor',
    cranes,
    warehouses,
    freighters,
    yard,
    containers: yard ? yard.interactive : [],
    get disposed() {
      return disposed;
    },
    update(dt = 1 / 60, timeSeconds = 0) {
      if (disposed) return;
      for (const c of cranes) c.update(dt);
      for (const w of warehouses) w.update(dt);
      for (const f of freighters) f.update(timeSeconds);
      yard?.update(dt);
    },
    stats: Object.freeze({
      cranes: cranes.length,
      warehouses: warehouses.length,
      freighters: freighters.length,
      containers: yard?.count ?? 0,
      freighterCargo: freighters.reduce((acc, f) => acc + f.cargoCount, 0),
      yardTextureBytes: yard?.stats.totalTextureBytes ?? 0,
    }),
    dispose() {
      if (disposed) return;
      disposed = true;
      root.removeFromParent();
      for (const c of cranes) c.dispose();
      for (const w of warehouses) w.dispose();
      for (const f of freighters) f.dispose();
      yard?.dispose();
      owned.disposeAll();
    },
  };
}
