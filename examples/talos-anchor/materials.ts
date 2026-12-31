import * as T from '@tide3d/three';

export function seeded(seed: number) {
  return () => (seed = (Math.imul(1664525, seed) + 1013904223) >>> 0) / 4294967296;
}

function texture(bytes: Uint8Array, w: number, h: number, srgb = true, repeatX = 1, repeatY = 1) {
  const t = new T.DataTexture(bytes, w, h);
  t.generateMipmaps = true;
  t.minFilter = T.LinearMipmapLinearFilter;
  t.magFilter = T.LinearFilter;
  t.anisotropy = 4;
  if (srgb) t.colorSpace = T.SRGBColorSpace;
  if (repeatX !== 1 || repeatY !== 1) {
    t.wrapS = t.wrapT = T.RepeatWrapping;
    t.repeat.set(repeatX, repeatY);
  } else {
    t.wrapS = t.wrapT = T.RepeatWrapping;
  }
  t.needsUpdate = true;
  return t;
}

function normalFromHeight(height: Float32Array, n: number, strength: number) {
  const out = new Uint8Array(n * n * 4);
  const at = (x: number, y: number) => height[((y + n) % n) * n + ((x + n) % n)];
  for (let y = 0; y < n; y++) {
    for (let x = 0; x < n; x++) {
      const dx = (at(x - 1, y) - at(x + 1, y)) * strength;
      const dy = (at(x, y - 1) - at(x, y + 1)) * strength;
      const s = 127 / Math.hypot(dx, dy, 1);
      out.set([128 + dx * s, 128 + dy * s, 128 + s, 255], (y * n + x) * 4);
    }
  }
  return out;
}

function clampByte(v: number) {
  return Math.max(0, Math.min(255, Math.round(v)));
}

// Weathered rain-dampened industrial concrete apron with expansion joints,
// tactical apron markings, and smooth puddle patches for planar reflections.
function wetConcrete() {
  const n = 256;
  const rnd = seeded(2049);
  const h = new Float32Array(n * n);
  const base = new Uint8Array(n * n * 4);
  const orm = new Uint8Array(n * n * 4);

  for (let y = 0; y < n; y++) {
    for (let x = 0; x < n; x++) {
      const i = y * n + x;
      const u = x / n;
      const v = y / n;
      const puddle =
        Math.sin(u * Math.PI * 4 + Math.sin(v * Math.PI * 6) * 0.9) +
        Math.cos(v * Math.PI * 4 + Math.sin(u * Math.PI * 4) * 0.8) +
        0.45 * Math.sin((u + v) * Math.PI * 10) +
        0.3 * (rnd() - 0.5);
      const wet = Math.max(0, Math.min(1, (puddle + 0.22) * 1.35));
      const seamX = x % 64 < 2 || x % 64 === 63;
      const seamY = y % 64 < 2 || y % 64 === 63;
      const seam = seamX || seamY;
      const bolt = (x % 64 === 6 || x % 64 === 58) && (y % 64 === 6 || y % 64 === 58);
      const grit = rnd();
      const tone = 57 - wet * 16 + grit * (18 - wet * 10) - (seam ? 18 : 0) - (bolt ? 12 : 0);
      // Slight cool blue-slate industrial concrete cast.
      base.set(
        [clampByte(tone * 0.94), clampByte(tone * 0.99), clampByte(tone * 1.08), 255],
        i * 4,
      );
      h[i] = grit * (0.3 - wet * 0.24) - (seam ? 0.45 : 0) - (bolt ? 0.25 : 0);
      const rough = 122 - 91 * wet + grit * (48 - 28 * wet);
      const metal = seam ? 90 : 22 + 24 * wet;
      orm.set([255, clampByte(rough), clampByte(metal), 255], i * 4);
    }
  }

  const map = texture(base, n, n, true, 7, 7);
  const roughnessMap = texture(orm, n, n, false, 7, 7);
  const normalMap = texture(normalFromHeight(h, n, 1.5), n, n, false, 7, 7);
  return new T.MeshStandardMaterial({
    map,
    normalMap,
    normalScale: new T.Vector2(0.55, 0.55),
    roughnessMap,
    metalnessMap: roughnessMap,
    roughness: 0.95,
    metalness: 0.65,
  });
}

// Matte architectural off-white armor plating with panel seams, rivets, and
// micro-brushed directional wear characteristic of Endfield industrial tech.
function armorPanel(
  tint: [number, number, number],
  roughnessBase: number,
  metalness: number,
  repeat = 2,
) {
  const n = 256;
  const rnd = seeded(tint[0] * 31 + tint[1] * 17 + 7);
  const h = new Float32Array(n * n);
  const base = new Uint8Array(n * n * 4);
  const orm = new Uint8Array(n * n * 4);

  for (let y = 0; y < n; y++) {
    for (let x = 0; x < n; x++) {
      const i = y * n + x;
      const seam = x % 128 < 2 || y % 64 < 2;
      const subSeam = x % 64 === 32 && y % 128 > 14 && y % 128 < 114;
      const vent = x > 152 && x < 236 && y > 16 && y < 48 && y % 6 < 2;
      const wear = Math.sin(x * 0.08 + y * 0.03) * 0.03 + (rnd() - 0.5) * 0.04;
      const shade = 1 + wear - (seam ? 0.28 : 0) - (subSeam ? 0.12 : 0) - (vent ? 0.42 : 0);
      base.set(
        [clampByte(tint[0] * shade), clampByte(tint[1] * shade), clampByte(tint[2] * shade), 255],
        i * 4,
      );
      h[i] = wear * 2 - (seam ? 0.5 : 0) - (subSeam ? 0.2 : 0) - (vent ? 0.6 : 0);
      const r = clampByte((roughnessBase + (seam ? 0.25 : 0) + (rnd() - 0.5) * 0.08) * 255);
      const m = clampByte((metalness + (seam ? -0.2 : 0)) * 255);
      orm.set([255, r, m, 255], i * 4);
    }
  }

  return new T.MeshStandardMaterial({
    map: texture(base, n, n, true, repeat, repeat),
    normalMap: texture(normalFromHeight(h, n, 1.3), n, n, false, repeat, repeat),
    normalScale: new T.Vector2(0.45, 0.45),
    roughnessMap: texture(orm, n, n, false, repeat, repeat),
    metalnessMap: texture(orm, n, n, false, repeat, repeat),
    roughness: 1,
    metalness: 1,
  });
}

// High-contrast Endfield industrial yellow/charcoal hazard stripes with wear.
function hazardStripe(repeatX = 4, repeatY = 1) {
  const n = 128;
  const rnd = seeded(9181);
  const h = new Float32Array(n * n);
  const base = new Uint8Array(n * n * 4);
  const orm = new Uint8Array(n * n * 4);

  for (let y = 0; y < n; y++) {
    for (let x = 0; x < n; x++) {
      const i = y * n + x;
      const band = ((x + y) & 31) < 16;
      const scratch = rnd() > 0.96 ? -0.22 : (rnd() - 0.5) * 0.07;
      const border = y < 5 || y > n - 6;
      if (border) {
        base.set([30, 35, 42, 255], i * 4);
        orm.set([255, 110, 150, 255], i * 4);
        h[i] = -0.25;
      } else if (band) {
        const k = 1 + scratch;
        base.set([clampByte(242 * k), clampByte(194 * k), clampByte(30 * k), 255], i * 4);
        orm.set([255, clampByte(96 + rnd() * 35), 40, 255], i * 4);
        h[i] = 0.1 + scratch;
      } else {
        const k = 1 + scratch;
        base.set([clampByte(28 * k), clampByte(33 * k), clampByte(40 * k), 255], i * 4);
        orm.set([255, clampByte(130 + rnd() * 35), 115, 255], i * 4);
        h[i] = scratch;
      }
    }
  }

  return new T.MeshStandardMaterial({
    map: texture(base, n, n, true, repeatX, repeatY),
    normalMap: texture(normalFromHeight(h, n, 1.1), n, n, false, repeatX, repeatY),
    normalScale: new T.Vector2(0.35, 0.35),
    roughnessMap: texture(orm, n, n, false, repeatX, repeatY),
    metalnessMap: texture(orm, n, n, false, repeatX, repeatY),
    roughness: 1,
    metalness: 1,
  });
}

// Stratified dark highland basalt rock for Talos-II cliffs and outcrops.
function basaltRock(cliff = false) {
  const n = 128;
  const rnd = seeded(4409);
  const h = new Float32Array(n * n);
  const base = new Uint8Array(n * n * 4);
  const orm = new Uint8Array(n * n * 4);

  for (let octave = 0; octave < 5; octave++) {
    const cols = 4 << octave;
    const rows = Math.max(2, cols >> 1);
    const grid = Float32Array.from({ length: cols * rows }, rnd);
    const at = (x: number, y: number) => grid[(y % rows) * cols + (x % cols)];
    for (let y = 0; y < n; y++) {
      for (let x = 0; x < n; x++) {
        const u = (cols * x) / n;
        const v = (rows * y) / n;
        const i0 = Math.floor(u);
        const j0 = Math.floor(v);
        const a = u - i0;
        const b = v - j0;
        const sample =
          (1 - b) * ((1 - a) * at(i0, j0) + a * at(i0 + 1, j0)) +
          b * ((1 - a) * at(i0, j0 + 1) + a * at(i0 + 1, j0 + 1));
        h[y * n + x] += (sample - 0.5) * Math.pow(0.62, octave);
      }
    }
  }

  for (let y = 0; y < n; y++) {
    for (let x = 0; x < n; x++) {
      const i = y * n + x;
      const strata = Math.sin((y / n) * Math.PI * 14 + h[i] * 3.5) * 0.1;
      const v = h[i] + strata;
      const lum = clampByte((cliff ? 220 : 34) + v * (cliff ? 65 : 34) + rnd() * 7);
      // Cool dark slate-basalt highland stone matching Talos-II misty palette.
      base.set([clampByte(lum * 0.88), clampByte(lum * 0.96), clampByte(lum * 1.12), 255], i * 4);
      orm.set([255, clampByte(216 + v * 28 + rnd() * 14), clampByte(20), 255], i * 4);
    }
  }

  return new T.MeshStandardMaterial({
    map: texture(base, n, n, true, 4, 4),
    normalMap: texture(normalFromHeight(h, n, 1.8), n, n, false, 4, 4),
    normalScale: new T.Vector2(0.7, 0.7),
    roughnessMap: texture(orm, n, n, false, 4, 4),
    roughness: 1,
    metalness: 0.14,
  });
}

// Vertical gradient alpha texture for volumetric scan cones & sky beams
// (bright near emitter, fading cleanly to zero at the far edge).
function beamGradient(color: number, opacity: number) {
  const w = 16;
  const h = 64;
  const rgba = new Uint8Array(w * h * 4);
  for (let y = 0; y < h; y++) {
    // v = 1 at top (emitter), 0 at bottom rim.
    const v = y / (h - 1);
    const fade = Math.pow(v, 1.9) * (1 - Math.pow(v, 10)) * opacity;
    const a = clampByte(fade * 255);
    for (let x = 0; x < w; x++) {
      rgba.set([255, 255, 255, a], (y * w + x) * 4);
    }
  }
  const map = texture(rgba, w, h, true);
  map.wrapS = T.RepeatWrapping;
  map.wrapT = T.ClampToEdgeWrapping;
  return new T.MeshBasicMaterial({
    color,
    map,
    transparent: true,
    blending: T.AdditiveBlending,
    depthWrite: false,
    side: T.FrontSide,
    toneMapped: false,
  });
}

// Soft radial additive glow halo for reactor core, beacons, and Originium hearts.
function glowMaterial(color: number, opacity = 0.85) {
  const n = 64;
  const rgba = new Uint8Array(n * n * 4);
  for (let y = 0; y < n; y++) {
    for (let x = 0; x < n; x++) {
      const dx = (x - 31.5) / 31.5;
      const dy = (y - 31.5) / 31.5;
      const r = Math.hypot(dx, dy);
      const a = Math.max(0, 1 - r);
      const glow = Math.pow(a, 2.6) * opacity;
      rgba.set([255, 255, 255, clampByte(glow * 255)], (y * n + x) * 4);
    }
  }
  const map = texture(rgba, n, n, true);
  map.wrapS = map.wrapT = T.ClampToEdgeWrapping;
  return new T.MeshBasicMaterial({
    color,
    map,
    transparent: true,
    blending: T.AdditiveBlending,
    depthWrite: false,
    side: T.DoubleSide,
    toneMapped: false,
  });
}

export function createPalette() {
  return {
    concrete: wetConcrete(),
    armorWhite: armorPanel([218, 224, 230], 0.52, 0.19, 2),
    armorSlate: armorPanel([74, 84, 96], 0.42, 0.56, 2),
    gunmetal: armorPanel([31, 37, 45], 0.32, 0.82, 2),
    darkSteel: new T.MeshStandardMaterial({ color: 0x1a2028, roughness: 0.36, metalness: 0.85 }),
    yellow: new T.MeshStandardMaterial({ color: 0xf2c122, roughness: 0.32, metalness: 0.28 }),
    hazard: hazardStripe(4, 1),
    hazardTall: hazardStripe(1, 3),
    copper: new T.MeshStandardMaterial({ color: 0xc98a4a, roughness: 0.28, metalness: 0.88 }),
    basalt: basaltRock(),
    cliff: basaltRock(true),
    distantSteel: new T.MeshStandardMaterial({ color: 0x222c38, roughness: 0.72, metalness: 0.45 }),
    // Glossy obsidian Originium crystal exterior with crisp clearcoat highlight.
    obsidian: new T.MeshPhysicalMaterial({
      color: 0x0e1118,
      roughness: 0.12,
      metalness: 0.38,
      clearcoat: 1.0,
      clearcoatRoughness: 0.06,
      emissive: 0x2b0b02,
      emissiveIntensity: 0.35,
    }),
    // Rich molten-amber Originium inner heart (preserves saturated orange under ACES).
    originiumGlow: new T.MeshStandardMaterial({
      color: 0xff6e18,
      emissive: 0xe64a08,
      emissiveIntensity: 1.95,
      roughness: 0.22,
      metalness: 0.12,
    }),
    // Crisp Endfield protocol cyan reactor & holographic accent.
    protocolCyan: new T.MeshStandardMaterial({
      color: 0x62f0ff,
      emissive: 0x10c8f5,
      emissiveIntensity: 2.5,
      roughness: 0.16,
      metalness: 0.1,
    }),
    // Soft gradient volumetric scan cones & skyward beam.
    protocolField: beamGradient(0x30dcff, 0.24),
    scanRingMat: new T.MeshBasicMaterial({
      color: 0x45ebff,
      transparent: true,
      opacity: 0.34,
      blending: T.AdditiveBlending,
      depthWrite: false,
      toneMapped: false,
    }),
    // Pulsing aviation / warning amber beacon.
    beaconAmber: new T.MeshStandardMaterial({
      color: 0xffc84d,
      emissive: 0xff7b14,
      emissiveIntensity: 2.6,
      roughness: 0.25,
    }),
    cyanHalo: glowMaterial(0x2ce2ff, 0.68),
    amberHalo: glowMaterial(0xff7218, 0.72),
  };
}

export type Palette = ReturnType<typeof createPalette>;
