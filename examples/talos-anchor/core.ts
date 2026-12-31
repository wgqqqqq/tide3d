import * as T from '@tide3d/three';
import { UNIT_BOX, UNIT_CYL8, UNIT_CYL16 } from './batch';
import type { Palette } from './materials';

export interface CoreAnimation {
  update(time: number): void;
}

function box(
  parent: T.Object3D,
  w: number,
  h: number,
  d: number,
  mat: T.Material,
  x = 0,
  y = 0,
  z = 0,
  cast = true,
) {
  const m = new T.Mesh(UNIT_BOX, mat);
  m.position.set(x, y, z);
  m.scale.set(w, h, d);
  m.castShadow = cast;
  m.receiveShadow = true;
  parent.add(m);
  return m;
}

function cyl(
  parent: T.Object3D,
  rt: number,
  rb: number,
  h: number,
  segs: number,
  mat: T.Material,
  x = 0,
  y = 0,
  z = 0,
  cast = true,
) {
  const geo =
    rt === rb && segs <= 10
      ? UNIT_CYL8
      : rt === rb && segs === 16
        ? UNIT_CYL16
        : new T.CylinderGeometry(rt, rb, h, segs);
  const m = new T.Mesh(geo, mat);
  m.position.set(x, y, z);
  if (geo === UNIT_CYL8 || geo === UNIT_CYL16) m.scale.set(rt, h, rt);
  m.castShadow = cast;
  m.receiveShadow = true;
  parent.add(m);
  return m;
}

// Painted bay number and safety marks. Keep the artwork in one mipmapped
// texture so it remains legible at the base of each fin without a font or DOM.
function servicePlate() {
  const data = new Uint8Array(160 * 80 * 4);
  for (let y = 0; y < 80; y++)
    for (let x = 0; x < 160; x++) {
      const dx = Math.abs(x - 30),
        dy = Math.abs(y - 40);
      const zero =
        Math.max(dx - 19, dy - 29, dx + dy - 41) <= 0 &&
        Math.max(dx - 8, dy - 18, dx + dy - 23) > 0;
      const seven =
        (x >= 57 && x < 98 && y >= 11 && y < 22) ||
        (y >= 22 && y < 70 && Math.abs(x - 103 + y * 0.48) < 5.8);
      const stripes = x >= 109 && x < 150 && y >= 11 && y < 37 && (x + (y >> 1)) % 14 < 8;
      const fine = x >= 109 && x < 150 && (y === 46 || (y > 51 && y < 69 && (x * 7) % 13 < 6));
      const rgb = zero || seven || fine ? 0xf5f1dc : stripes ? 0xffc21a : 0x1b252f;
      data.set([rgb >> 16, (rgb >> 8) & 255, rgb & 255, 255], 4 * ((79 - y) * 160 + x));
    }
  const map = new T.DataTexture(data, 160, 80);
  map.colorSpace = T.SRGBColorSpace;
  map.generateMipmaps = true;
  map.minFilter = T.LinearMipmapLinearFilter;
  map.magFilter = T.LinearFilter;
  map.needsUpdate = true;
  return new T.MeshStandardMaterial({ map, roughness: 0.52, metalness: 0.12 });
}

// Extrude one punched panel profile for all four containment frames.
function armorSkin() {
  const shape = new T.Shape();
  shape.moveTo(-0.62, -0.39);
  for (const [x, y] of [
    [-0.42, -0.5],
    [0.51, -0.5],
    [0.62, -0.44],
    [0.62, 0.09],
    [0.48, 0.16],
    [0.48, 0.44],
    [0.36, 0.5],
    [-0.45, 0.5],
    [-0.62, 0.42],
  ])
    shape.lineTo(x, y);
  shape.closePath();
  return new T.ExtrudeGeometry(shape, {
    depth: 0.12,
    bevelThickness: 0.035,
    bevelSize: 0.025,
    bevelSegments: 1,
  });
}

// Protocol Anchor Core (协议核心): heavy octagonal landing plinth, four
// hydraulic stabilizer legs, split off-white armor fins, recessed cyan reactor
// core, three counter-rotating gyroscopic protocol rings, and upper comms mast.
export function buildProtocolCore(scene: T.Scene, staticStage: T.Group, p: Palette): CoreAnimation {
  const staticRoot = new T.Group();
  staticRoot.position.set(-1.5, 0, -2.0);
  staticStage.add(staticRoot);

  const root = new T.Group();
  root.position.set(-1.5, 0, -2.0);
  scene.add(root);

  // Octagonal tiered landing foundation with recessed cyan perimeter strips.
  cyl(staticRoot, 6.2, 6.7, 0.34, 8, p.gunmetal, 0, 0.17, 0);
  cyl(staticRoot, 5.1, 5.45, 0.32, 8, p.armorSlate, 0, 0.5, 0);
  cyl(staticRoot, 3.6, 3.85, 0.42, 8, p.darkSteel, 0, 0.87, 0);
  cyl(staticRoot, 2.35, 2.55, 0.28, 8, p.armorWhite, 0, 1.22, 0);

  // Recessed glowing cyan ring around the core pedestal.
  const deckRing = new T.Mesh(new T.TorusGeometry(4.35, 0.06, 8, 8), p.protocolCyan);
  deckRing.rotation.x = Math.PI / 2;
  deckRing.rotation.z = Math.PI / 8;
  deckRing.position.y = 0.67;
  staticRoot.add(deckRing);

  // Four angled heavy stabilizer legs with yellow hydraulic joints & hazard cuffs.
  for (let i = 0; i < 4; i++) {
    const leg = new T.Group();
    leg.rotation.y = (i * Math.PI) / 2 + Math.PI / 4;
    staticRoot.add(leg);

    // Anchor foot pad.
    box(leg, 1.9, 0.45, 2.2, p.gunmetal, 0, 0.22, 5.8);
    box(leg, 1.96, 0.18, 0.45, p.hazard, 0, 0.36, 6.85);
    box(leg, 0.22, 0.28, 0.65, p.yellow, -0.78, 0.56, 5.9);
    box(leg, 0.22, 0.28, 0.65, p.yellow, 0.78, 0.56, 5.9);

    // Paired exposed rams share the angle of the load-bearing spine.
    const ram = new T.Group();
    ram.position.set(0, 2.75, 3.9);
    ram.rotation.x = -0.52;
    leg.add(ram);
    box(ram, 0.98, 5.4, 0.72, p.gunmetal);
    box(ram, 0.82, 3.02, 0.2, p.armorWhite, 0, -0.65, 0.36);
    box(ram, 0.98, 1.18, 0.24, p.armorWhite, 0, 2, 0.35);
    box(ram, 1.36, 0.55, 1.04, p.yellow, 0, 1.13, 0);
    box(ram, 0.22, 1.92, 0.09, p.darkSteel, 0, -0.4, 0.48);
    box(ram, 0.085, 1.56, 0.045, p.protocolCyan, 0, -0.33, 0.54, false);
    for (const side of [-1, 1]) {
      cyl(ram, 0.1, 0.1, 1.75, 8, p.copper, side * 0.56, 0.22, 0.1);
      cyl(ram, 0.145, 0.145, 1.69, 8, p.armorSlate, side * 0.56, -1.42, 0.1);
      for (const y of [-2.27, 1.13]) {
        cyl(ram, 0.235, 0.235, 0.27, 8, p.darkSteel, side * 0.63, y, 0).rotation.z = Math.PI / 2;
        cyl(ram, 0.14, 0.14, 0.08, 8, p.armorSlate, side * 0.77, y, 0).rotation.z = Math.PI / 2;
      }
    }
    box(ram, 1.15, 0.4, 0.97, p.armorSlate, 0, -2.33, 0);
    for (const x of [-0.34, -0.1, 0.14])
      box(ram, 0.11, 0.45, 0.025, p.darkSteel, x, 1.13, 0.53).rotation.z = -0.43;
  }

  // Central dark steel structural spine & armored core ribs.
  cyl(staticRoot, 1.28, 1.48, 3.2, 8, p.gunmetal, 0, 2.9, 0);
  cyl(staticRoot, 1.55, 1.55, 0.5, 8, p.armorSlate, 0, 4.6, 0);
  for (const y of [1.63, 3.92]) {
    cyl(staticRoot, 1.68, 1.68, 0.22, 8, p.armorSlate, 0, y, 0);
    cyl(staticRoot, 1.61, 1.61, 0.055, 8, p.protocolCyan, 0, y + 0.15, 0, false);
  }
  for (let i = 0; i < 8; i++) {
    const a = (i * Math.PI) / 4;
    cyl(staticRoot, 0.095, 0.095, 2.26, 8, p.copper, 1.48 * Math.sin(a), 2.77, 1.48 * Math.cos(a));
  }

  // Glowing Protocol Reactor Core Chamber (y = 4.85 .. 11.4).
  const coreColumn = cyl(root, 0.66, 0.66, 6.4, 16, p.protocolCyan, 0, 8.1, 0, false);
  const shroud = cyl(staticRoot, 0.98, 0.98, 6.1, 16, p.protocolField, 0, 8.1, 0, false);
  shroud.receiveShadow = false;
  // Vertical armored containment cages framing the glowing cyan core.
  const skin = armorSkin(),
    plate = servicePlate(),
    sign = new T.PlaneGeometry(0.99, 0.5);
  for (let i = 0; i < 4; i++) {
    const a = (i * Math.PI) / 2;
    const bay = new T.Group();
    bay.rotation.y = Math.PI / 2 - a;
    staticRoot.add(bay);
    const tall = i % 2 === 0,
      top = tall ? 14.4 : 11.98;
    box(bay, 0.68, 7.6, 0.42, p.gunmetal, 0, 8.4, 1.42);
    box(bay, 1.32, top - 5, 0.38, p.darkSteel, 0, (top + 5) / 2, 1.83);
    for (const side of [-1, 1]) {
      box(bay, 0.09, top - 5, 0.2, p.armorSlate, 0.68 * side, (top + 5) / 2, 2.01);
      cyl(bay, 0.068, 0.068, top - 5.1, 8, p.copper, 0.73 * side, (top + 5) / 2, 1.69);
      for (const y of [5.45, 7.24, 9.52, 11.43]) {
        box(bay, 0.22, 0.17, 0.65, p.gunmetal, 0.69 * side, y, 1.87);
        cyl(bay, 0.058, 0.058, 0.04, 8, p.armorWhite, 0.69 * side, y, 2.203).rotation.x =
          Math.PI / 2;
      }
    }
    for (const [y, h] of [
      [6.15, 1.94],
      [8.36, 1.92],
      [10.72, 2.04],
    ]) {
      const panel = new T.Mesh(skin, p.armorWhite);
      panel.position.set(0, y, 2.02);
      panel.scale.y = h;
      panel.castShadow = panel.receiveShadow = true;
      bay.add(panel);
      box(bay, 0.075, 0.53, 0.08, p.yellow, 0.57, y + 0.63, 2.095);
    }
    const label = new T.Mesh(sign, plate);
    label.position.set(0, 6.04, 2.19);
    label.receiveShadow = true;
    bay.add(label);
    box(bay, 0.8, 0.095, 0.08, p.protocolCyan, 0, 7.24, 2.05, false);
    box(bay, 0.86, 0.83, 0.06, p.darkSteel, 0, 10.62, 2.16);
    for (let j = 0; j < 6; j++)
      box(bay, 0.79, 0.064, 0.14, p.armorSlate, 0, 10.31 + j * 0.12, 2.22).rotation.x = 0.37;
    if (!tall) {
      box(bay, 1.45, 0.23, 1, p.armorSlate, 0, 12.03, 1.68);
      box(bay, 0.82, 0.45, 0.81, p.gunmetal, 0, 12.27, 1.42);
      box(bay, 1.04, 0.072, 0.1, p.yellow, 0, 12.02, 2.2);
      continue;
    }
    box(bay, 1.3, 1.13, 0.36, p.armorWhite, 0, 12.47, 1.98);
    box(bay, 1.58, 1.15, 0.48, p.yellow, 0, 13.7, 2.02);
    box(bay, 1.27, 0.22, 0.11, p.darkSteel, 0, 13.7, 2.29);
    box(bay, 0.64, 0.075, 0.08, p.beaconAmber, 0, 13.7, 2.36, false);
  }

  // Mid-height service gantry ring & hazard walkway around y = 5.1.
  cyl(staticRoot, 2.75, 2.65, 0.28, 12, p.armorSlate, 0, 4.95, 0);
  const hazardCollar = cyl(staticRoot, 2.82, 2.82, 0.22, 12, p.hazard, 0, 4.85, 0);
  hazardCollar.receiveShadow = true;

  // Upper Crown Assembly & Asymmetric Comms / Cantilever Mast (y = 11.6 .. 18.2).
  cyl(staticRoot, 1.65, 1.85, 1.0, 8, p.gunmetal, 0, 12.1, 0);
  box(staticRoot, 3.2, 1.35, 2.4, p.armorWhite, 0.35, 13.3, 0);
  box(staticRoot, 2.8, 0.36, 2.52, p.hazard, 0.35, 12.6, 0);
  box(staticRoot, 3.38, 0.16, 2.64, p.gunmetal, 0.35, 14, 0);
  for (const side of [-1, 1]) {
    box(staticRoot, 2.55, 0.38, 0.09, p.gunmetal, 0.35, 13.44, side * 1.21);
    for (const x of [-0.46, 0.35, 1.16])
      box(staticRoot, 0.71, 0.11, 0.1, p.protocolCyan, x, 13.44, side * 1.24, false);
    for (const x of [-1.08, 1.78])
      box(staticRoot, 0.11, 1.13, 0.16, p.armorSlate, x, 13.34, side * 1.24);
  }
  // Cantilevered industrial gantry boom sticking to the right (+X).
  box(staticRoot, 4.6, 0.55, 0.9, p.gunmetal, 2.7, 13.75, 0);
  box(staticRoot, 1.8, 0.68, 1.06, p.yellow, 4.4, 13.75, 0);
  box(staticRoot, 3.34, 0.12, 0.75, p.armorSlate, 3.36, 13.12, 0);
  for (const x of [2.5, 3.6, 4.84]) box(staticRoot, 0.17, 0.43, 0.58, p.gunmetal, x, 13.32, 0);
  for (const side of [-1, 1]) {
    box(staticRoot, 2.23, 0.13, 0.14, p.armorSlate, 3.03, 14.46, side * 0.32).rotation.z = -0.48;
    box(staticRoot, 1.24, 0.48, 0.09, p.darkSteel, 4.4, 13.73, side * 0.51);
    for (let i = 0; i < 5; i++)
      box(staticRoot, 0.105, 0.41, 0.09, p.yellow, 3.96 + 0.22 * i, 13.73, side * 0.57).rotation.z =
        -0.41;
  }
  // Upper comms tower & vertical antenna blades.
  box(staticRoot, 0.72, 4.2, 1.15, p.armorWhite, -0.35, 15.9, -0.2);
  box(staticRoot, 0.26, 3.6, 0.16, p.darkSteel, -0.9, 16.5, 0.35);
  box(staticRoot, 0.14, 4.4, 0.14, p.darkSteel, 0.4, 16.9, -0.45);
  for (const y of [14.83, 17.51]) {
    box(staticRoot, 1.5, 0.17, 1.29, p.armorSlate, -0.26, y, -0.2);
    box(staticRoot, 1.22, 0.15, 1.24, p.yellow, -0.36, y + 0.16, -0.2);
  }
  // The antenna pedestal carries the dish and the two tie rods to the boom.
  box(staticRoot, 0.35, 1.22, 0.49, p.gunmetal, 1.11, 14.62, 0.47);
  box(staticRoot, 1.32, 0.28, 1.18, p.armorSlate, 1.49, 15.08, 0.12);
  const dish = new T.Group();
  dish.position.set(0.95, 15.1, 0.95);
  dish.rotation.set(1.27, 0, 0.33);
  staticRoot.add(dish);
  cyl(dish, 0.89, 0.46, 0.3, 24, p.armorSlate);
  cyl(dish, 0.82, 0.82, 0.055, 16, p.armorWhite, 0, 0.16, 0);
  cyl(dish, 0.085, 0.16, 0.52, 8, p.darkSteel, 0, 0.39, 0);
  cyl(dish, 0.145, 0.145, 0.18, 8, p.yellow, 0, 0.7, 0);

  // Pulsing aviation warning beacons on the crown and gantry tip (single InstancedMesh).
  const beaconMat = p.beaconAmber.clone();
  const beaconCoords: [number, number, number][] = [
    [-0.35, 18.15, -0.2],
    [5.15, 14.18, 0],
    [0.4, 19.2, -0.45],
  ];
  const beaconMesh = new T.InstancedMesh(
    new T.SphereGeometry(0.14, 10, 8),
    beaconMat,
    beaconCoords.length,
  );
  beaconMesh.frustumCulled = false;
  root.add(beaconMesh);
  const tmp = new T.Object3D();

  // Three counter-rotating gyroscopic Protocol Rings around the reactor core.
  const ringPivot = new T.Group();
  ringPivot.position.y = 8.2;
  root.add(ringPivot);

  function makeGyroRing(
    radius: number,
    tube: number,
    tiltX: number,
    tiltZ: number,
    yellowClamps: number,
  ) {
    const g = new T.Group();
    g.rotation.set(tiltX, 0, tiltZ);
    const outer = new T.Mesh(new T.TorusGeometry(radius, tube, 10, 48), p.gunmetal);
    outer.castShadow = true;
    outer.receiveShadow = true;
    g.add(outer);

    const inner = new T.Mesh(
      new T.TorusGeometry(radius - tube * 1.45, tube * 0.42, 8, 48),
      p.protocolCyan,
    );
    g.add(inner);

    const clamps = new T.InstancedMesh(UNIT_BOX, p.yellow, yellowClamps);
    clamps.castShadow = true;
    clamps.frustumCulled = false;
    for (let i = 0; i < yellowClamps; i++) {
      const a = (i * Math.PI * 2) / yellowClamps;
      tmp.position.set(Math.cos(a) * radius, Math.sin(a) * radius, 0);
      tmp.rotation.set(0, 0, a);
      tmp.scale.set(tube * 2.4, tube * 3.1, tube * 3.2);
      tmp.updateMatrix();
      clamps.setMatrixAt(i, tmp.matrix);
    }
    clamps.instanceMatrix.needsUpdate = true;
    g.add(clamps);
    ringPivot.add(g);
    return g;
  }

  const ringA = makeGyroRing(3.45, 0.14, Math.PI / 2 - 0.18, 0.14, 4);
  const ringB = makeGyroRing(2.85, 0.11, Math.PI / 2 + 0.28, -0.22, 3);
  const ringC = makeGyroRing(4.15, 0.08, Math.PI / 2, 0, 6);

  // Translucent skyward protocol conduit beam & volumetric core halos.
  const skyBeam = new T.Mesh(new T.CylinderGeometry(0.42, 0.82, 46, 16, 1, true), p.protocolField);
  skyBeam.position.y = 31;
  staticRoot.add(skyBeam);

  // Crossed additive glow planes at the reactor heart (single InstancedMesh).
  const haloMesh = new T.InstancedMesh(new T.PlaneGeometry(7.2, 7.2), p.cyanHalo, 3);
  haloMesh.position.y = 8.2;
  haloMesh.frustumCulled = false;
  for (let i = 0; i < 3; i++) {
    tmp.position.set(0, 0, 0);
    tmp.rotation.set(0, (i * Math.PI) / 3, 0);
    tmp.scale.set(1, 1, 1);
    tmp.updateMatrix();
    haloMesh.setMatrixAt(i, tmp.matrix);
  }
  haloMesh.instanceMatrix.needsUpdate = true;
  root.add(haloMesh);

  // Expanding horizontal tactical scan pulse ring rising gently along the core.
  const scanRing = new T.Mesh(new T.TorusGeometry(4.6, 0.04, 6, 48), p.scanRingMat);
  scanRing.rotation.x = Math.PI / 2;
  root.add(scanRing);

  let lastBeaconScale = -1;

  return {
    update(time: number) {
      ringA.rotation.z = time * 0.42;
      ringB.rotation.z = -time * 0.68;
      ringC.rotation.z = time * 0.18;
      const pulse = 0.5 + 0.5 * Math.sin(time * 2.6);
      coreColumn.scale.x = coreColumn.scale.z = 0.66 * (0.96 + 0.06 * pulse);
      haloMesh.rotation.y = time * 0.25;
      haloMesh.scale.setScalar(0.95 + 0.1 * pulse);
      // Aviation beacon blink.
      const blink = Math.sin(time * 4.5) > 0.35 ? 3.8 : 0.35;
      beaconMat.emissiveIntensity = blink;
      const bScale = blink > 1 ? 1.15 : 0.85;
      if (bScale !== lastBeaconScale) {
        lastBeaconScale = bScale;
        tmp.rotation.set(0, 0, 0);
        tmp.scale.setScalar(bScale);
        for (let i = 0; i < beaconCoords.length; i++) {
          tmp.position.set(...beaconCoords[i]);
          tmp.updateMatrix();
          beaconMesh.setMatrixAt(i, tmp.matrix);
        }
        beaconMesh.instanceMatrix.needsUpdate = true;
      }
      // Tactical scan ring rising from base to crown.
      const cycle = (time * 0.22) % 1;
      scanRing.position.y = 1.4 + cycle * 11.2;
      const s = 1 + cycle * 0.35;
      scanRing.scale.set(s, s, 1);
    },
  };
}
