import * as T from '@tide3d/three';
import { assets } from '../harbor-kit';
import { harborWater } from '../harbor-kit/architecture';
import { BEACONS, BUOYS, MARKERS, buoyX } from './flight';

// Shared unit primitives keep the custom night set cheap on every host.
const UNIT_BOX = new T.BoxGeometry(1, 1, 1);
const UNIT_SPHERE = new T.SphereGeometry(1, 18, 12);
const UNIT_PLANE = new T.PlaneGeometry(1, 1).rotateX(-Math.PI / 2);

interface GlowStrip {
  mat: T.MeshBasicMaterial;
  base: number;
  phase: number;
  speed: number;
}

interface BeaconVisual {
  group: T.Group;
  spin: T.Group;
  baseY: number;
  phase: number;
  haloMat: T.SpriteMaterial;
  halo: T.Sprite;
  beamMat: T.MeshBasicMaterial;
  streak: T.Mesh;
}

export interface AircraftVisual {
  root: T.Group;
  body: T.Group;
  light: T.PointLight;
  update(time: number, boostBlend: number, yawRate: number, climbVel: number, blink: boolean): void;
}

export interface HarborVisual {
  root: T.Group;
  skyGroup: T.Group;
  aircraft: AircraftVisual;
  update(time: number, target: number, won: boolean): void;
  collectBeacon(index: number): void;
  resetBeacons(): void;
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function glowTexture(): T.DataTexture {
  const n = 64;
  const data = new Uint8Array(n * n * 4);
  for (let y = 0; y < n; y++)
    for (let x = 0; x < n; x++) {
      const u = ((x + 0.5) / n) * 2 - 1;
      const v = ((y + 0.5) / n) * 2 - 1;
      const r = Math.min(1, Math.sqrt(u * u + v * v));
      const a = Math.pow(1 - r, 2.4);
      const k = (y * n + x) * 4;
      data[k] = 255;
      data[k + 1] = 255;
      data[k + 2] = 255;
      data[k + 3] = Math.round(a * 255);
    }
  const tex = new T.DataTexture(data, n, n);
  tex.minFilter = tex.magFilter = T.LinearFilter;
  tex.generateMipmaps = false;
  tex.needsUpdate = true;
  return tex;
}

function moonTexture(): T.DataTexture {
  const n = 96;
  const data = new Uint8Array(n * n * 4);
  for (let y = 0; y < n; y++)
    for (let x = 0; x < n; x++) {
      const u = ((x + 0.5) / n) * 2 - 1;
      const v = ((y + 0.5) / n) * 2 - 1;
      const r = Math.sqrt(u * u + v * v);
      const edge = clamp((0.31 - r) / 0.025, 0, 1);
      const halo = Math.pow(Math.max(0, 1 - r), 3.2) * 0.42;
      const shade = 0.9 + 0.1 * Math.sin(u * 19 + v * 7) * Math.sin(v * 23 - u * 5);
      const a = clamp(edge + halo * (1 - edge), 0, 1);
      const k = (y * n + x) * 4;
      data[k] = Math.round(255 * shade);
      data[k + 1] = Math.round(233 * shade);
      data[k + 2] = Math.round(198 * shade);
      data[k + 3] = Math.round(a * 255);
    }
  const tex = new T.DataTexture(data, n, n);
  tex.colorSpace = T.SRGBColorSpace;
  tex.minFilter = tex.magFilter = T.LinearFilter;
  tex.generateMipmaps = false;
  tex.needsUpdate = true;
  return tex;
}

function put(
  parent: T.Object3D,
  geo: T.BufferGeometry,
  mat: T.Material,
  x: number,
  y: number,
  z: number,
  sx = 1,
  sy = 1,
  sz = 1,
  rx = 0,
  ry = 0,
  rz = 0,
  shadows = false,
): T.Mesh {
  const mesh = new T.Mesh(geo, mat);
  mesh.position.set(x, y, z);
  mesh.scale.set(sx, sy, sz);
  mesh.rotation.set(rx, ry, rz);
  if (shadows) {
    mesh.castShadow = true;
    mesh.receiveShadow = true;
  }
  parent.add(mesh);
  return mesh;
}

function placeAsset(parent: T.Object3D, model: { root: T.Object3D }, x: number, y: number, z: number, ry = 0): T.Object3D {
  model.root.position.set(x, y, z);
  model.root.rotation.y = ry;
  parent.add(model.root);
  return model.root;
}

export function buildAircraft(glowTex: T.Texture): AircraftVisual {
  const root = new T.Group();
  root.name = 'night-heron-07';
  const body = new T.Group();
  root.add(body);

  const ivory = new T.MeshStandardMaterial({ color: 0xf1e4ca, metalness: 0.34, roughness: 0.31 });
  const coral = new T.MeshStandardMaterial({ color: 0xff6438, metalness: 0.31, roughness: 0.33 });
  const navy = new T.MeshStandardMaterial({ color: 0x10283a, metalness: 0.58, roughness: 0.36 });
  const trim = new T.MeshStandardMaterial({ color: 0x203341, metalness: 0.64, roughness: 0.38 });
  const glass = new T.MeshStandardMaterial({
    color: 0x0b2638,
    metalness: 0.86,
    roughness: 0.08,
    emissive: 0x15465c,
    emissiveIntensity: 1.0,
  });
  const jade = new T.MeshStandardMaterial({
    color: 0x03120f,
    emissive: 0x5bffe4,
    emissiveIntensity: 3.1,
    roughness: 0.32,
    metalness: 0.05,
  });
  const amber = new T.MeshStandardMaterial({
    color: 0x160d03,
    emissive: 0xffb350,
    emissiveIntensity: 3.3,
    roughness: 0.32,
    metalness: 0.05,
  });
  const red = new T.MeshStandardMaterial({
    color: 0x170207,
    emissive: 0xff2f4e,
    emissiveIntensity: 3.4,
    roughness: 0.32,
    metalness: 0.05,
  });

  const glowMat = (color: number, opacity: number) =>
    new T.SpriteMaterial({
      map: glowTex,
      color,
      transparent: true,
      opacity,
      blending: T.AdditiveBlending,
      depthWrite: false,
      toneMapped: false,
    });
  const halo = (color: number, opacity: number, x: number, y: number, z: number, scale: number): T.Sprite => {
    const sp = new T.Sprite(glowMat(color, opacity));
    sp.position.set(x, y, z);
    sp.scale.set(scale, scale, 1);
    body.add(sp);
    return sp;
  };

  // Fuselage: a round ivory skiff with a coral prow and a dark belly.
  put(body, UNIT_SPHERE, ivory, 0, -0.02, -0.08, 0.5, 0.42, 1.55, 0, 0, 0, true);
  put(body, UNIT_SPHERE, navy, 0, -0.25, -0.02, 0.46, 0.31, 1.4, 0, 0, 0, true);
  put(body, new T.ConeGeometry(0.34, 1.08, 16), coral, 0, -0.03, -1.66, 1, 1, 1, -Math.PI / 2, 0, 0, true);
  put(body, UNIT_BOX, coral, 0, 0.4, 0.28, 0.13, 0.05, 1.12, 0, 0, 0);
  put(body, UNIT_BOX, trim, 0, 0.2, -0.42, 0.62, 0.05, 0.86, 0, 0, 0);

  // Bubble canopy. The frame strip below gives it a readable silhouette at distance.
  put(body, UNIT_SPHERE, glass, 0, 0.27, -0.43, 0.35, 0.28, 0.63, 0, 0, 0);
  put(body, UNIT_SPHERE, ivory, 0, 0.34, -0.92, 0.11, 0.06, 0.24, 0.32, 0, 0);

  // Swept hi-vis wings, trailing edge light strips, and coral tip pods.
  for (const s of [-1, 1]) {
    put(body, UNIT_BOX, ivory, s * 1.03, 0.1, 0.04, 1.42, 0.075, 0.58, 0, -s * 0.16, s * 0.14, true);
    put(body, UNIT_BOX, jade, s * 1.04, 0.072, 0.34, 0.95, 0.04, 0.075, 0, -s * 0.16, s * 0.14);
    put(body, UNIT_SPHERE, coral, s * 1.82, 0.22, 0.15, 0.21, 0.18, 0.72, 0, -s * 0.08, 0, true);
    put(body, UNIT_SPHERE, ivory, s * 1.86, 0.24, 0.7, 0.16, 0.15, 0.22, 0, 0, 0);
    // Twin outrigger floats make the craft unmistakably a harbor machine.
    put(body, UNIT_SPHERE, coral, s * 1.25, -0.62, 0.05, 0.21, 0.18, 1.18, 0, 0, 0, true);
    put(body, UNIT_BOX, ivory, s * 1.25, -0.48, 0.05, 0.17, 0.05, 1.35, 0, 0, 0);
    put(body, UNIT_BOX, trim, s * 1.25, -0.31, -0.32, 0.07, 0.48, 0.08, 0, 0, 0);
    put(body, UNIT_BOX, trim, s * 1.25, -0.31, 0.42, 0.07, 0.48, 0.08, 0, 0, 0);
    // Navigation light: red to port, jade to starboard.
    put(body, UNIT_SPHERE, s < 0 ? red : jade, s * 1.99, 0.27, 0.22, 0.085, 0.085, 0.085);
    const nav = halo(s < 0 ? 0xff3758 : 0x66ffe6, 0.78, s * 1.99, 0.27, 0.22, 1.8);
    nav.name = s < 0 ? 'port-light' : 'starboard-light';
  }

  // Twin ducted fans on short pylons.
  const props: T.Group[] = [];
  const engineGlows: T.Sprite[] = [];
  const pulseGlow = halo(0x62eaff, 0.42, 0, 0.05, 1.94, 2.0);
  pulseGlow.name = 'engine-halo-centre';
  for (const s of [-1, 1]) {
    const ex = s * 1.08;
    put(body, UNIT_BOX, trim, s * 0.72, 0.04, 0.5, 0.62, 0.085, 0.18, 0, s * 0.08, 0);
    const ring = put(
      body,
      new T.TorusGeometry(0.36, 0.09, 8, 22),
      navy,
      ex,
      0.04,
      0.7,
      1,
      1,
      1,
      0,
      0,
      0,
      true,
    );
    ring.name = 'fan-shroud';
    put(body, new T.TorusGeometry(0.43, 0.034, 6, 24), coral, ex, 0.04, 0.7);
    put(body, new T.SphereGeometry(0.11, 10, 8), coral, ex, 0.04, 0.56, 0.9, 0.9, 1.8);
    const prop = new T.Group();
    prop.position.set(ex, 0.04, 0.7);
    for (let k = 0; k < 3; k++) {
      const blade = put(prop, UNIT_BOX, trim, 0, 0, 0, 0.075, 0.58, 0.035, 0, 0, (k * Math.PI * 2) / 3);
      blade.name = 'fan-blade';
    }
    put(prop, UNIT_SPHERE, ivory, 0, 0, -0.03, 0.075, 0.075, 0.075);
    body.add(prop);
    props.push(prop);
    const glow = halo(0x65eaff, 0.5, ex, 0.04, 1.05, 1.8);
    engineGlows.push(glow);
  }

  // Twin V-tail and stabilizer.
  put(body, new T.ConeGeometry(0.27, 1.25, 12), ivory, 0, 0.02, 1.45, 1, 1, 1, Math.PI / 2, 0, 0, true);
  put(body, UNIT_SPHERE, coral, 0, 0.02, 2.08, 0.12, 0.12, 0.14);
  put(body, UNIT_BOX, ivory, 0, 0.1, 1.48, 1.16, 0.065, 0.38, 0, 0, 0, true);
  put(body, UNIT_BOX, coral, -0.52, 0.1, 1.48, 0.28, 0.075, 0.34, 0, 0, 0);
  put(body, UNIT_BOX, coral, 0.52, 0.1, 1.48, 0.28, 0.075, 0.34, 0, 0, 0);
  for (const s of [-1, 1]) {
    put(body, UNIT_BOX, coral, s * 0.38, 0.36, 1.53, 0.065, 0.64, 0.44, 0, 0, -s * 0.38, true);
    put(body, UNIT_BOX, amber, s * 0.38 + s * 0.11, 0.66, 1.57, 0.055, 0.07, 0.18, 0, 0, -s * 0.38);
  }

  // Keel glow, nose lamp and blinking mast light.
  put(body, UNIT_BOX, jade, 0, -0.42, 0.08, 0.16, 0.04, 1.65);
  put(body, UNIT_SPHERE, amber, 0, -0.02, -2.18, 0.1, 0.1, 0.1);
  halo(0xffe3b4, 0.74, 0, -0.02, -2.26, 2.8);
  put(body, UNIT_SPHERE, red, 0, 0.49, 0.92, 0.07, 0.07, 0.07);
  const mastGlow = halo(0xff3a52, 0.5, 0, 0.49, 0.92, 1.1);
  mastGlow.name = 'mast-beacon';

  const light = new T.PointLight(0x76eeff, 7, 16, 1.6);
  light.position.set(0, 0.15, 0.7);
  root.add(light);

  return {
    root,
    body,
    light,
    update(time, boostBlend, yawRate, climbVel, blink) {
      body.visible = blink;
      if (!blink) return;
      body.position.y = Math.sin(time * 2.7) * 0.045;
      body.rotation.z = clamp(yawRate * 0.38, -0.56, 0.56) + Math.sin(time * 1.3) * 0.022;
      body.rotation.x = clamp(climbVel * 0.046, -0.28, 0.28) + boostBlend * 0.035 + Math.sin(time * 1.9) * 0.01;
      for (let i = 0; i < props.length; i++) {
        props[i].rotation.z = time * (i === 0 ? 22 : -22) * (1 + boostBlend * 0.7);
      }
      const engineScale = 1.65 + boostBlend * 2.35 + Math.sin(time * 31) * 0.07 * boostBlend;
      for (const g of engineGlows) {
        g.scale.set(engineScale, engineScale, 1);
        (g.material as T.SpriteMaterial).opacity = 0.42 + boostBlend * 0.46;
      }
      pulseGlow.scale.set(1.8 + boostBlend * 3.0, 1.8 + boostBlend * 3.0, 1);
      (pulseGlow.material as T.SpriteMaterial).opacity = 0.32 + boostBlend * 0.5;
      const blinkPulse = 0.5 + 0.5 * Math.sin(time * 5.4);
      mastGlow.scale.set(0.7 + blinkPulse * 0.9, 0.7 + blinkPulse * 0.9, 1);
      (mastGlow.material as T.SpriteMaterial).opacity = 0.15 + blinkPulse * 0.65;
    },
  };
}

export function buildHarbor(): HarborVisual {
  const root = new T.Group();
  root.name = 'south-harbor';
  const glowTex = glowTexture();

  // Dusk/night palette. Emissive Standard materials feed the HDR bloom pass.
  const matQuay = new T.MeshStandardMaterial({ color: 0x2a3545, roughness: 0.86, metalness: 0.12 });
  const matDeck = new T.MeshStandardMaterial({ color: 0x3b4758, roughness: 0.8, metalness: 0.16 });
  const matRoad = new T.MeshStandardMaterial({ color: 0x121d2a, roughness: 0.64, metalness: 0.24 });
  const matCity = new T.MeshStandardMaterial({ color: 0x0b1520, roughness: 0.9, metalness: 0.08 });
  const matNavy = new T.MeshStandardMaterial({ color: 0x15293a, roughness: 0.55, metalness: 0.45 });
  const matSteel = new T.MeshStandardMaterial({ color: 0x364a5a, roughness: 0.5, metalness: 0.55 });
  const matStone = new T.MeshStandardMaterial({ color: 0x3f4a55, roughness: 0.9, metalness: 0.06 });
  const matIvory = new T.MeshStandardMaterial({ color: 0xd9cdb8, roughness: 0.6, metalness: 0.15 });
  const matCoral = new T.MeshStandardMaterial({ color: 0xc94f32, roughness: 0.55, metalness: 0.2 });
  const matAmberEdge = new T.MeshStandardMaterial({
    color: 0x1b1205,
    emissive: 0xffb04e,
    emissiveIntensity: 1.8,
    roughness: 0.45,
    metalness: 0.1,
  });
  const glowJade = new T.MeshStandardMaterial({
    color: 0x03120f,
    emissive: 0x5bffe4,
    emissiveIntensity: 2.7,
    roughness: 0.35,
    metalness: 0.05,
  });
  const glowAmber = new T.MeshStandardMaterial({
    color: 0x160d03,
    emissive: 0xffb350,
    emissiveIntensity: 2.8,
    roughness: 0.35,
    metalness: 0.05,
  });
  const glowWarm = new T.MeshStandardMaterial({
    color: 0x120c05,
    emissive: 0xffd49a,
    emissiveIntensity: 1.8,
    roughness: 0.4,
    metalness: 0.05,
  });
  const glowRed = new T.MeshStandardMaterial({
    color: 0x160206,
    emissive: 0xff344c,
    emissiveIntensity: 3.0,
    roughness: 0.35,
    metalness: 0.05,
  });
  const beaconCore = new T.MeshStandardMaterial({
    color: 0x1b1303,
    emissive: 0xffc252,
    emissiveIntensity: 3.6,
    roughness: 0.28,
    metalness: 0.25,
  });
  const gateGlow = new T.MeshStandardMaterial({
    color: 0x160d03,
    emissive: 0xffb350,
    emissiveIntensity: 3.2,
    roughness: 0.35,
    metalness: 0.05,
  });
  const gateHaloMat = new T.SpriteMaterial({
    map: glowTex,
    color: 0xffbf72,
    transparent: true,
    opacity: 0.54,
    blending: T.AdditiveBlending,
    depthWrite: false,
    toneMapped: false,
  });
  const amberHaloMat = new T.SpriteMaterial({
    map: glowTex,
    color: 0xffbd70,
    transparent: true,
    opacity: 0.52,
    blending: T.AdditiveBlending,
    depthWrite: false,
    toneMapped: false,
  });
  const jadeHaloMat = new T.SpriteMaterial({
    map: glowTex,
    color: 0x70ffe4,
    transparent: true,
    opacity: 0.44,
    blending: T.AdditiveBlending,
    depthWrite: false,
    toneMapped: false,
  });

  // Sky layer: the moon and stars follow the camera in XZ so the horizon stays put.
  const skyGroup = new T.Group();
  skyGroup.name = 'sky-objects';
  root.add(skyGroup);
  const starCount = 180;
  const starPositions = new Float32Array(starCount * 3);
  let seed = 987654321;
  const rnd = (): number => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 4294967296;
  };
  for (let i = 0; i < starCount; i++) {
    const az = rnd() * Math.PI * 2;
    const el = 0.08 + rnd() * 1.25;
    const radius = 246 + rnd() * 10;
    starPositions[i * 3] = Math.cos(el) * Math.cos(az) * radius;
    starPositions[i * 3 + 1] = Math.sin(el) * radius;
    starPositions[i * 3 + 2] = Math.cos(el) * Math.sin(az) * radius;
  }
  const starGeo = new T.BufferGeometry();
  starGeo.setAttribute('position', new T.BufferAttribute(starPositions, 3));
  const stars = new T.Points(
    starGeo,
    new T.PointsMaterial({
      color: 0xcfe2ff,
      size: 1.5,
      sizeAttenuation: true,
      transparent: true,
      opacity: 0.85,
      depthWrite: false,
      fog: false,
      toneMapped: false,
    }),
  );
  stars.frustumCulled = false;
  skyGroup.add(stars);
  const moon = new T.Sprite(
    new T.SpriteMaterial({
      map: moonTexture(),
      transparent: true,
      depthWrite: false,
      fog: false,
      toneMapped: false,
      opacity: 0.95,
    }),
  );
  moon.position.set(-78, 78, -218);
  moon.scale.set(30, 30, 1);
  skyGroup.add(moon);

  // Water: the harbor kit relief gives the surface a wet, broken reflection field.
  const water = harborWater(260, 380);
  water.position.set(0, 0, -10);
  root.add(water);

  // Quays, city plinths and edge lighting.
  for (const s of [-1, 1]) {
    put(root, UNIT_BOX, matQuay, s * 33, 0.2, -6, 24, 2.4, 200, 0, 0, 0, true).receiveShadow = true;
    put(root, UNIT_BOX, matDeck, s * 33, 1.42, -6, 23.6, 0.04, 199.4, 0, 0, 0, true).receiveShadow = true;
    put(root, UNIT_BOX, matRoad, s * 36, 1.455, -6, 12.4, 0.025, 198.4);
    put(root, UNIT_BOX, matCity, s * 55, 0.2, -10, 20, 2.4, 220);
    put(root, UNIT_BOX, glowWarm, s * 21.05, 1.18, -6, 0.075, 0.13, 196);
    put(root, UNIT_BOX, glowAmber, s * 22.05, 1.47, -6, 0.11, 0.045, 196);
  }
  const bollardGeo = new T.CylinderGeometry(0.15, 0.22, 0.58, 8);
  for (let z = -96; z <= 90; z += 14)
    for (const s of [-1, 1]) put(root, bollardGeo, matNavy, s * 22.55, 1.74, z, 1, 1, 1, 0, 0, 0, true);

  // Existing harbor-kit models: freighter, cranes, bridge, arcades, towers, lamps, containers.
  placeAsset(root, assets.bridge(), 0, 0, -111, Math.PI / 2);
  placeAsset(root, assets.ship(), 12.6, 0, 20, 0);
  placeAsset(root, assets.crane(), -36, 0.35, 28, 0);
  placeAsset(root, assets.crane(), 36, 0.35, -38, Math.PI);

  placeAsset(root, assets.arcade(0), 31.2, 1.45, 46, 0);
  placeAsset(root, assets.arcade(1), 31.2, 1.45, 8, 0);
  placeAsset(root, assets.arcade(2), 31.2, 1.45, -68, 0);
  placeAsset(root, assets.arcade(3), -31.2, 1.45, 46, Math.PI);
  placeAsset(root, assets.arcade(4), -31.2, 1.45, 4, Math.PI);
  placeAsset(root, assets.arcade(5), -31.2, 1.45, -42, Math.PI);

  const towerRows: [number, number, number, number][] = [
    [-63, 72, 66, 21],
    [-66, 20, 72, 22],
    [-43, 66, 36, 14],
    [-48, 42, 54, 18],
    [-47, 10, 42, 14],
    [-54, -24, 60, 19],
    [-49, -56, 44, 15],
    [-63, -88, 68, 22],
    [44, 70, 40, 14],
    [55, 36, 56, 18],
    [47, 2, 42, 15],
    [53, -32, 62, 20],
    [48, -66, 46, 16],
    [64, -96, 70, 22],
    [65, 54, 64, 21],
    [46, -92, 36, 13],
  ];
  for (const [x, z, h, w] of towerRows) placeAsset(root, assets.tower(h, w), x, 1.4, z, 0);

  const lampZ = [64, 36, 8, -20, -48, -74];
  const lampSprites: T.Sprite[] = [];
  for (const z of lampZ) {
    placeAsset(root, assets.lamp(), 24.8, 1.45, z, 0);
    placeAsset(root, assets.lamp(), -24.8, 1.45, z, Math.PI);
    for (const s of [-1, 1]) {
      const sp = new T.Sprite(new T.SpriteMaterial({
        map: glowTex,
        color: 0xffc27a,
        transparent: true,
        opacity: 0.55,
        blending: T.AdditiveBlending,
        depthWrite: false,
        toneMapped: false,
      }));
      sp.position.set(s * 23.5, 10.28, z);
      sp.scale.set(4.2, 4.2, 1);
      root.add(sp);
      lampSprites.push(sp);
    }
  }

  // Container stacks and parked vehicles dress the quay without competing with the fairway.
  // Entries are [x, z, elevation, palette variant].
  const stacks: [number, number, number, number][] = [
    [-39.2, 60, 1.45, 0],
    [-36.4, 60, 1.45, 2],
    [-39.2, 60, 3.97, 4],
    [-39.0, -22, 1.45, 1],
    [-36.2, -22, 1.45, 5],
    [-39.0, -10, 1.45, 3],
    [39.6, 60, 1.45, 5],
    [36.8, 60, 1.45, 3],
    [39.6, 60, 3.97, 0],
    [39.6, 27, 1.45, 2],
    [36.8, 27, 1.45, 4],
    [39.6, 27, 3.97, 1],
  ];
  for (const [x, z, elevation, variant] of stacks) {
    placeAsset(root, assets.container(variant), x, elevation, z, 0);
  }
  placeAsset(root, assets.truck(0x1b5d6e), -29.6, 1.46, 72, Math.PI);
  placeAsset(root, assets.truck(0xb04a28), 30.0, 1.46, -52, 0);
  placeAsset(root, assets.sedan(0x8fb6c1), 29.6, 1.46, 27, 0);

  // Air / water marks: small built-in lights at the crane tips and on the bridge plaza.
  const beaconsPulse: { mat: T.SpriteMaterial; base: number; phase: number; speed: number }[] = [];
  for (const [x, y, z, color] of [
    [-14.6, 24.8, 28, 0xff3c54],
    [14.2, 24.8, -38, 0xff3c54],
    [0, 43.8, -111, 0xff3c54],
  ] as [number, number, number, number][]) {
    const mat = new T.SpriteMaterial({
      map: glowTex,
      color,
      transparent: true,
      opacity: 0.6,
      blending: T.AdditiveBlending,
      depthWrite: false,
      toneMapped: false,
    });
    const sp = new T.Sprite(mat);
    sp.position.set(x, y, z);
    sp.scale.set(2.4, 2.4, 1);
    root.add(sp);
    beaconsPulse.push({ mat, base: 0.6, phase: x * 0.07, speed: 2.2 });
  }

  // Floating service deck and the asset-library gantry form the mid-course gate.
  put(root, UNIT_BOX, matNavy, 1.0, 0.45, -5.0, 22.4, 0.9, 6.4, 0, 0, 0, true);
  put(root, UNIT_BOX, matSteel, 1.0, 0.92, -8.15, 22.4, 0.14, 0.16);
  put(root, UNIT_BOX, matSteel, 1.0, 0.92, -1.85, 22.4, 0.14, 0.16);
  put(root, UNIT_BOX, glowAmber, 1.0, 0.93, -8.2, 21.8, 0.035, 0.08);
  placeAsset(root, assets.gantry(true), 1.0, 0.9, -5.0, 0);

  // Two container barges that make the channel feel lived-in and force a line choice.
  const buildBarge = (
    cx: number,
    cz: number,
    width: number,
    depth: number,
    boxes: [number, number, number, number][],
  ): void => {
    const g = new T.Group();
    g.position.set(cx, 0, cz);
    put(g, UNIT_BOX, matNavy, 0, 0.34, 0, width, 0.68, depth, 0, 0, 0, true);
    put(g, UNIT_BOX, matSteel, 0, 0.69, 0, width - 0.2, 0.06, depth - 0.2);
    for (const s of [-1, 1]) {
      put(g, UNIT_BOX, matAmberEdge, s * (width / 2 - 0.1), 0.74, 0, 0.12, 0.05, depth - 0.4);
      put(g, UNIT_BOX, matSteel, s * (width / 2 - 0.28), 0.94, 0, 0.12, 0.42, 0.5);
      put(g, UNIT_BOX, matSteel, s * (width / 2 - 0.28), 0.94, depth / 2 - 0.9, 0.12, 0.42, 0.5);
      put(g, UNIT_BOX, matSteel, s * (width / 2 - 0.28), 0.94, -depth / 2 + 0.9, 0.12, 0.42, 0.5);
    }
    for (const [dx, level, dz, variant] of boxes) {
      placeAsset(g, assets.container(variant), dx, 0.72 + level * 2.52, dz, 0);
    }
    root.add(g);
  };
  buildBarge(-1.5, 34, 10.8, 14.0, [
    [-1.4, 0, 0, 0],
    [1.4, 0, 0, 2],
    [-1.4, 1, 0, 4],
  ]);
  buildBarge(12.0, -30, 10.8, 14.6, [
    [-1.4, 0, 0, 1],
    [1.4, 0, 0, 3],
    [1.4, 1, 0, 5],
  ]);

  // Breakwater on the left, with a blinking end light beside beacon 07.
  put(root, UNIT_BOX, matStone, -15.6, 0.8, -56, 9.8, 1.6, 9.0, 0, 0, 0, true);
  put(root, UNIT_BOX, matStone, -15.8, 1.9, -56, 9.0, 0.8, 8.2, 0, 0, 0, true);
  put(root, UNIT_BOX, matDeck, -15.8, 2.34, -56, 8.7, 0.14, 7.9, 0, 0, 0, true);
  put(root, new T.CylinderGeometry(0.17, 0.22, 1.5, 8), matNavy, -11.6, 3.14, -52.6, 1, 1, 1, 0, 0, 0, true);
  put(root, UNIT_SPHERE, glowAmber, -11.6, 3.98, -52.6, 0.19, 0.19, 0.19);
  const pierHalo = new T.Sprite(amberHaloMat);
  pierHalo.position.set(-11.6, 3.98, -52.6);
  pierHalo.scale.set(3.2, 3.2, 1);
  root.add(pierHalo);

  // Channel markers: tall lit posts that read clearly against the water.
  const markerHalos: T.Sprite[] = [];
  const markerGeo = new T.CylinderGeometry(0.42, 0.52, 1, 10);
  for (const m of MARKERS) {
    const post = put(root, markerGeo, matNavy, m.x, m.height / 2, m.z, 1, m.height, 1, 0, 0, 0, true);
    post.name = 'channel-marker';
    put(root, new T.CylinderGeometry(0.46, 0.46, 0.34, 10), matCoral, m.x, m.height * 0.32, m.z);
    put(root, new T.CylinderGeometry(0.46, 0.46, 0.34, 10), matIvory, m.x, m.height * 0.62, m.z);
    put(root, UNIT_SPHERE, glowRed, m.x, m.height + 0.25, m.z, 0.25, 0.25, 0.25);
    const sp = new T.Sprite(new T.SpriteMaterial({
      map: glowTex,
      color: 0xff4058,
      transparent: true,
      opacity: 0.6,
      blending: T.AdditiveBlending,
      depthWrite: false,
      toneMapped: false,
    }));
    sp.position.set(m.x, m.height + 0.25, m.z);
    sp.scale.set(3.6, 3.6, 1);
    root.add(sp);
    markerHalos.push(sp);
  }

  // Finish gate. Its lamps switch from amber to jade on a completed run.
  const gateZ = -79;
  for (const s of [-1, 1]) {
    put(root, UNIT_BOX, matNavy, s * 15.5, 7, gateZ, 1.15, 14, 1.15, 0, 0, 0, true);
    for (let k = 0; k < 5; k++) {
      put(root, UNIT_BOX, matCoral, s * 15.5, 2.2 + k * 2.8, gateZ, 1.26, 0.52, 1.26);
    }
    put(root, UNIT_BOX, gateGlow, s * 15.5, 7, gateZ + 0.61, 0.12, 11.8, 0.08);
    put(root, UNIT_BOX, gateGlow, s * 14.85, 7, gateZ, 0.08, 11.8, 0.12);
    const halo = new T.Sprite(gateHaloMat);
    halo.position.set(s * 15.5, 14.5, gateZ + 0.8);
    halo.scale.set(7.5, 7.5, 1);
    root.add(halo);
  }
  put(root, UNIT_BOX, matNavy, 0, 14.2, gateZ, 33.2, 0.9, 1.15, 0, 0, 0, true);
  put(root, UNIT_BOX, gateGlow, 0, 14.2, gateZ + 0.62, 27.5, 0.2, 0.08);
  for (let k = -3; k <= 3; k++) put(root, UNIT_BOX, gateGlow, k * 3.85, 14.95, gateZ + 0.3, 0.3, 0.44, 0.3);
  for (const x of [-6, 0, 6]) {
    const halo = new T.Sprite(gateHaloMat);
    halo.position.set(x, 14.2, gateZ + 0.9);
    halo.scale.set(4.2, 4.2, 1);
    root.add(halo);
  }

  // Floating channel buoys: three.js meshes follow the same formula the collision uses.
  const buoyGroups: T.Group[] = [];
  const buoyHalos: T.Sprite[] = [];
  const buoyBase = new T.CylinderGeometry(0.95, 1.12, 0.62, 12);
  const buoyBand = new T.CylinderGeometry(0.52, 0.6, 0.3, 10);
  const buoyPost = new T.CylinderGeometry(0.16, 0.22, 2.6, 8);
  for (const b of BUOYS) {
    const g = new T.Group();
    put(g, buoyBase, matCoral, 0, 0.3, 0, 1, 1, 1, 0, 0, 0, true);
    put(g, buoyBand, matIvory, 0, 0.72, 0, 1, 1, 1);
    put(g, buoyPost, matNavy, 0, 1.8, 0, 1, 1, 1, 0, 0, 0, true);
    put(g, new T.CylinderGeometry(0.25, 0.25, 0.36, 8), glowAmber, 0, 2.55, 0);
    put(g, UNIT_SPHERE, glowAmber, 0, 3.2, 0, 0.27, 0.27, 0.27);
    const sp = new T.Sprite(new T.SpriteMaterial({
      map: glowTex,
      color: 0xffa64d,
      transparent: true,
      opacity: 0.62,
      blending: T.AdditiveBlending,
      depthWrite: false,
      toneMapped: false,
    }));
    sp.position.set(0, 3.2, 0);
    sp.scale.set(4.4, 4.4, 1);
    g.add(sp);
    buoyHalos.push(sp);
    root.add(g);
    buoyGroups.push(g);
  }

  // Glowing tidal beacons: octahedral core, twin rings, halo, and a tall sky beam.
  const beaconVisuals: BeaconVisual[] = [];
  const octa = new T.OctahedronGeometry(0.78, 0);
  const ringA = new T.TorusGeometry(1.25, 0.065, 8, 28);
  const ringB = new T.TorusGeometry(1.55, 0.03, 6, 32);
  const beamGeo = new T.CylinderGeometry(0.06, 0.32, 28, 6, 1, true);
  const glowStrips: GlowStrip[] = [];

  const addStreak = (
    x: number,
    z: number,
    width: number,
    length: number,
    color: number,
    opacity: number,
    phase: number,
    speed = 1.5,
  ): T.Mesh => {
    const mat = new T.MeshBasicMaterial({
      map: glowTex,
      color,
      transparent: true,
      opacity,
      blending: T.AdditiveBlending,
      depthWrite: false,
      toneMapped: false,
    });
    const mesh = put(root, UNIT_PLANE, mat, x, 0.055, z, width, 1, length);
    mesh.renderOrder = 2;
    glowStrips.push({ mat, base: opacity, phase, speed });
    return mesh;
  };

  for (let i = 0; i < BEACONS.length; i++) {
    const def = BEACONS[i];
    const group = new T.Group();
    group.position.set(def.x, def.y, def.z);
    group.name = `beacon-${i + 1}`;
    root.add(group);
    const beamMat = new T.MeshBasicMaterial({
      map: null,
      color: 0xffc66c,
      transparent: true,
      opacity: 0.1,
      blending: T.AdditiveBlending,
      depthWrite: false,
      side: T.DoubleSide,
      toneMapped: false,
    });
    const beam = put(group, beamGeo, beamMat, 0, 10.6, 0);
    beam.renderOrder = 1;
    const streak = addStreak(def.x, def.z + 2.4, 2.1, 7.4, 0xffc66c, 0.17, i * 0.77, 1.3);
    const haloMat = new T.SpriteMaterial({
      map: glowTex,
      color: 0xffcb74,
      transparent: true,
      opacity: 0.5,
      blending: T.AdditiveBlending,
      depthWrite: false,
      toneMapped: false,
    });
    const halo = new T.Sprite(haloMat);
    halo.scale.set(5.6, 5.6, 1);
    group.add(halo);
    const spin = new T.Group();
    group.add(spin);
    put(spin, octa, beaconCore, 0, 0, 0, 1, 1.25, 1);
    const r1 = put(spin, ringA, glowJade, 0, 0, 0, 1, 1, 1, Math.PI / 2, 0, 0);
    r1.name = 'beacon-ring-horizontal';
    const r2 = put(spin, ringB, glowAmber, 0, 0, 0, 1, 1, 1, Math.PI / 2, 0.55, 0);
    r2.name = 'beacon-ring-tilted';
    beaconVisuals.push({ group, spin, baseY: def.y, phase: i * 0.91, haloMat, halo, beamMat, streak });
  }

  // Water reflections: additive ribbons under lamps, neon fronts, ships and the gate.
  for (const z of lampZ)
    for (const s of [-1, 1]) {
      addStreak(s * 23.5, z + 2.6, 3.2, 11.5, s < 0 ? 0xffb56a : 0xffbd78, 0.3, z * 0.23 + s);
    }
  addStreak(22.7, 48, 5.6, 13, 0x66ffe2, 0.24, 0.4);
  addStreak(22.7, 10, 5.2, 12, 0xff5f70, 0.21, 1.7);
  addStreak(22.7, -66, 5.2, 12, 0xffb45c, 0.24, 2.6);
  addStreak(-22.7, 48, 5.6, 13, 0xff5f70, 0.22, 3.1);
  addStreak(-22.7, 6, 5.2, 12, 0x66ffe2, 0.23, 4.4);
  addStreak(-22.7, -40, 5.2, 12, 0xffb45c, 0.22, 5.2);
  addStreak(5.6, 38, 3.8, 20, 0xffb872, 0.25, 0.9, 1.15);
  addStreak(5.6, 14, 3.4, 16, 0xffd08a, 0.21, 2.1, 1.35);
  addStreak(-16.8, 30, 2.8, 15, 0xffb45c, 0.18, 1.3);
  addStreak(-15.5, -72.8, 3.0, 17, 0xffc070, 0.24, 0.6);
  addStreak(15.5, -72.8, 3.0, 17, 0xffc070, 0.24, 1.9);
  addStreak(0, -70.5, 8.5, 18, 0x66e0ff, 0.12, 2.8);

  // Lighting rig. One shadowed moon key, a warm fill and three local pools of light.
  const moonLight = new T.DirectionalLight(0x9dbcff, 2.05);
  moonLight.position.set(-42, 68, 32);
  moonLight.target.position.set(0, 0, -12);
  moonLight.castShadow = true;
  moonLight.shadow.mapSize.set(1024, 1024);
  moonLight.shadow.camera.left = -58;
  moonLight.shadow.camera.right = 58;
  moonLight.shadow.camera.top = 58;
  moonLight.shadow.camera.bottom = -58;
  moonLight.shadow.camera.near = 1;
  moonLight.shadow.camera.far = 190;
  moonLight.shadow.bias = -0.0004;
  moonLight.shadow.normalBias = 0.04;
  moonLight.shadow.camera.updateProjectionMatrix();
  root.add(moonLight, moonLight.target);
  const fill = new T.DirectionalLight(0xff9d68, 0.48);
  fill.position.set(36, 22, 42);
  root.add(fill);
  root.add(new T.HemisphereLight(0x5177c4, 0x1b1522, 1.18));
  const warmA = new T.PointLight(0xffb268, 34, 44, 1.7);
  warmA.position.set(-23.4, 8.6, 30);
  const warmB = new T.PointLight(0xffb268, 34, 44, 1.7);
  warmB.position.set(23.4, 8.6, 6);
  const coolC = new T.PointLight(0x63e6df, 28, 46, 1.7);
  coolC.position.set(0, 10.5, -62);
  root.add(warmA, warmB, coolC);

  const aircraft = buildAircraft(glowTex);
  let gateWon: boolean | null = null;

  return {
    root,
    skyGroup,
    aircraft,
    update(time, target, won) {
      if (gateWon !== won) {
        gateWon = won;
        gateGlow.emissive.setHex(won ? 0x5bffe4 : 0xffb350);
        gateHaloMat.color.setHex(won ? 0x6cffe5 : 0xffbf72);
      }
      for (let i = 0; i < beaconVisuals.length; i++) {
        const b = beaconVisuals[i];
        if (!b.group.visible) continue;
        const active = i === target;
        const pulse = 0.5 + 0.5 * Math.sin(time * 3.1 + b.phase);
        b.group.position.y = b.baseY + Math.sin(time * 1.9 + b.phase) * 0.2;
        b.spin.rotation.y = time * (active ? 1.65 : 0.9) + b.phase;
        b.spin.rotation.z = Math.sin(time * 0.9 + b.phase) * 0.24;
        const s = (active ? 1.03 : 0.9) + pulse * 0.09;
        b.spin.scale.set(s, s, s);
        const hs = active ? 6.4 + pulse * 1.3 : 4.5;
        b.halo.scale.set(hs, hs, 1);
        b.haloMat.opacity = active ? 0.62 + pulse * 0.22 : 0.34;
        b.beamMat.opacity = active ? 0.2 + pulse * 0.08 : 0.075;
        b.streak.scale.x = 2.1 * (active ? 1.12 + pulse * 0.16 : 0.9);
      }
      for (let i = 0; i < buoyGroups.length; i++) {
        const def = BUOYS[i];
        const g = buoyGroups[i];
        g.position.x = buoyX(def, time);
        g.position.y = Math.sin(time * 1.7 + def.phase) * 0.12;
        g.rotation.z = Math.sin(time * 1.25 + def.phase) * 0.055;
        g.rotation.x = Math.cos(time * 1.08 + def.phase) * 0.04;
        const sp = buoyHalos[i];
        const bl = 0.65 + 0.35 * Math.sin(time * 2.6 + def.phase);
        sp.scale.set(3.7 + bl * 1.0, 3.7 + bl * 1.0, 1);
        (sp.material as T.SpriteMaterial).opacity = 0.42 + bl * 0.3;
      }
      for (let i = 0; i < markerHalos.length; i++) {
        const sp = markerHalos[i];
        const bl = 0.5 + 0.5 * Math.sin(time * 2.1 + i * 1.9);
        sp.scale.set(2.9 + bl * 1.1, 2.9 + bl * 1.1, 1);
        (sp.material as T.SpriteMaterial).opacity = 0.3 + bl * 0.5;
      }
      for (let i = 0; i < lampSprites.length; i++) {
        const sp = lampSprites[i];
        const f = 0.88 + 0.12 * Math.sin(time * 1.8 + i * 0.73);
        sp.scale.set(4.2 * f, 4.2 * f, 1);
      }
      for (const p of beaconsPulse) {
        const f = 0.5 + 0.5 * Math.sin(time * p.speed + p.phase);
        p.mat.opacity = 0.16 + f * 0.6;
      }
      for (const s of glowStrips) {
        s.mat.opacity = s.base * (0.74 + 0.26 * Math.sin(time * s.speed + s.phase));
      }
    },
    collectBeacon(index) {
      const b = beaconVisuals[index];
      if (!b) return;
      b.group.visible = false;
      b.streak.visible = false;
    },
    resetBeacons() {
      for (const b of beaconVisuals) {
        b.group.visible = true;
        b.streak.visible = true;
      }
    },
  };
}
