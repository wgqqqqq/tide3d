// L1 Procedural PBR Material & Weathering Pipeline.
// Generates multi-channel RGBA8 DataTextures (BaseColor, Normal, packed ORM, optional Clearcoat)
// using pure typed arrays so the exact same code runs on WebGPU and QuickJS native hosts.
import {
  Color,
  DataTexture,
  LinearFilter,
  LinearMipmapLinearFilter,
  MeshPhysicalMaterial,
  MeshStandardMaterial,
  NoColorSpace,
  RepeatWrapping,
  SRGBColorSpace,
} from '@tide3d/three';
import { defaultForgeCache } from './cache.js';
import {
  clamp01,
  lerp,
  normalizeSeed,
  smoothRange,
  tileFbm2D,
  tileRidged2D,
  tileValueNoise2D,
  tileWorley2D,
} from './seed.js';

function parseColorRgb(color) {
  const c = new Color(color ?? '#355e7d');
  // Store in sRGB 0..1 for intuitive paint blending before writing SRGBColorSpace DataTexture.
  const toSrgb = (v) => (v <= 0.0031308 ? v * 12.92 : 1.055 * Math.pow(v, 1 / 2.4) - 0.055);
  return [clamp01(toSrgb(c.r)), clamp01(toSrgb(c.g)), clamp01(toSrgb(c.b))];
}

function byte(v) {
  const n = Math.round(clamp01(v) * 255);
  return n < 0 ? 0 : n > 255 ? 255 : n;
}

function makeTexture(data, size, { srgb = false, repeat = [1, 1], mipmaps = true } = {}) {
  const tex = new DataTexture(data, size, size);
  tex.colorSpace = srgb ? SRGBColorSpace : NoColorSpace;
  tex.wrapS = RepeatWrapping;
  tex.wrapT = RepeatWrapping;
  tex.repeat.set(repeat[0], repeat[1]);
  tex.generateMipmaps = mipmaps;
  tex.minFilter = mipmaps ? LinearMipmapLinearFilter : LinearFilter;
  tex.magFilter = LinearFilter;
  tex.needsUpdate = true;
  return tex;
}

// Convert scalar heightfield [0..1] into tangent-space normal RGBA8 (seamless wrap).
function heightToNormalRgba(height, size, strength) {
  const out = new Uint8Array(size * size * 4);
  const mask = size - 1;
  const pow2 = (size & mask) === 0;
  const idx = (x, y) => {
    const wx = pow2 ? x & mask : ((x % size) + size) % size;
    const wy = pow2 ? y & mask : ((y % size) + size) % size;
    return wy * size + wx;
  };
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      // Sobel filter for crisp, low-aliasing micro-normals
      const tl = height[idx(x - 1, y - 1)];
      const t = height[idx(x, y - 1)];
      const tr = height[idx(x + 1, y - 1)];
      const l = height[idx(x - 1, y)];
      const r = height[idx(x + 1, y)];
      const bl = height[idx(x - 1, y + 1)];
      const b = height[idx(x, y + 1)];
      const br = height[idx(x + 1, y + 1)];
      const dx = (tr + 2 * r + br - (tl + 2 * l + bl)) * strength;
      const dy = (bl + 2 * b + br - (tl + 2 * t + tr)) * strength;
      const nx = -dx;
      const ny = -dy;
      const nz = 1;
      const invLen = 1 / Math.hypot(nx, ny, nz);
      const o = (y * size + x) * 4;
      out[o] = byte(nx * invLen * 0.5 + 0.5);
      out[o + 1] = byte(ny * invLen * 0.5 + 0.5);
      out[o + 2] = byte(nz * invLen * 0.5 + 0.5);
      out[o + 3] = 255;
    }
  }
  return out;
}

function validateResolution(resolution) {
  const res = Math.round(resolution ?? 256);
  if (!Number.isInteger(res) || res < 32 || res > 1024)
    throw RangeError('Expected procedural material resolution between 32 and 1024');
  return res;
}

/**
 * Synthesize raw PBR channel buffers for painted industrial steel with physically
 * coupled edge wear, paint chipping, primer rings, rust oxidation, vertical rust
 * streaks, dust accumulation, and rain-wetness sheen.
 */
export function bakePaintedSteelMaps({
  color = '#245680',
  paintThickness = 0.72,
  scratches = 0.35,
  edgeWear = 0.55,
  rust = 0.32,
  rustStreaks = 0.45,
  dust = 0.18,
  wetness = 0.35,
  resolution = 256,
  seed = 1001,
  ribEdges = true,
} = {}) {
  const size = validateResolution(resolution);
  const s = normalizeSeed(seed);
  const [baseR, baseG, baseB] = parseColorRgb(color);
  const pxCount = size * size;
  const baseColor = new Uint8Array(pxCount * 4);
  const orm = new Uint8Array(pxCount * 4); // R: AO, G: Roughness, B: Metalness, A: 255
  const coat = new Uint8Array(pxCount * 4); // R: Clearcoat strength, G: Clearcoat roughness, B: 255, A: 255
  const mask = new Uint8Array(pxCount * 4); // R: Wear/Chip, G: Rust, B: Wetness, A: Dust
  const height = new Float32Array(pxCount);

  const pThick = clamp01(paintThickness);
  const scratchAmt = clamp01(scratches);
  const edgeAmt = clamp01(edgeWear);
  const rustAmt = clamp01(rust);
  const streakAmt = clamp01(rustStreaks);
  const dustAmt = clamp01(dust);
  const wetAmt = clamp01(wetness);

  // Structural metal / primer / rust / dust palettes (sRGB 0..1)
  const primerRgb = [0.48, 0.47, 0.44];
  const bareSteelRgb = [0.56, 0.59, 0.62];
  const rustDarkRgb = [0.22, 0.085, 0.045];
  const rustMidRgb = [0.46, 0.185, 0.075];
  const rustBrightRgb = [0.68, 0.29, 0.11];
  const dustRgb = [0.47, 0.44, 0.38];

  for (let y = 0; y < size; y++) {
    const v = y / size; // v=0 bottom, v=1 top in Three DataTexture convention
    // Bottom sill exposure (splashes & standing moisture) + top rail exposure
    const bottomZone = smoothRange(0.24, 0.0, v);
    const topEdge = smoothRange(0.90, 1.0, v);
    const bottomEdge = smoothRange(0.08, 0.0, v);

    for (let x = 0; x < size; x++) {
      const u = x / size;
      const p = y * size + x;
      const o = p * 4;

      // 1. Macro paint fading & subtle oil-canning panel mottling
      const macro = tileFbm2D(u, v, 3, 3, 3, s + 11);
      const med = tileFbm2D(u, v, 8, 8, 3, s + 73);
      const micro = tileValueNoise2D(u, v, 48, 48, s + 199);

      // 2. Structural edge wear: panel borders + subtle rib-crest wear bands
      const uEdge = Math.max(smoothRange(0.06, 0.0, u), smoothRange(0.94, 1.0, u));
      const ribBand = ribEdges ? Math.pow(0.5 + 0.5 * Math.cos(u * Math.PI * 16), 6) * 0.45 : 0;
      const structuralEdge = clamp01(Math.max(topEdge, bottomEdge, uEdge * 0.7) + ribBand);

      // 3. Directional scratches (horizontal scrapes from cranes/forklifts + fine diagonal marks)
      const scratchH = tileRidged2D(u, v, 4, 24, 2, s + 311);
      const scratchD = tileRidged2D(u + v * 0.35, v, 10, 18, 2, s + 419);
      const scratchMask =
        scratchAmt *
        clamp01(
          smoothRange(0.76, 0.94, scratchH) * 0.85 + smoothRange(0.81, 0.96, scratchD) * 0.65,
        );

      // 4. Paint chipping: structural edges + noise + scratches overcome paint thickness
      const wearField =
        edgeAmt * structuralEdge * (0.45 + 0.75 * med) +
        bottomZone * edgeAmt * 0.38 * med +
        scratchMask * 0.92;
      const chipThreshold = 0.28 + pThick * 0.58;
      const chipped = smoothRange(chipThreshold - 0.07, chipThreshold + 0.06, wearField);
      const primerRim =
        smoothRange(chipThreshold - 0.14, chipThreshold - 0.04, wearField) * (1 - chipped);

      // 5. Rust oxidation: grows from chipped metal, bottom moisture zone, and organic patches
      const rustNoise = tileFbm2D(u, v, 6, 6, 3, s + 577);
      const rustPits = tileWorley2D(u, v, 14, 14, s + 641);
      const rustSeedField =
        chipped * 0.92 +
        bottomZone * 0.62 * rustNoise +
        topEdge * 0.42 * rustNoise +
        Math.max(0, rustNoise - 0.42) * 1.45;
      const rustBase = clamp01(
        smoothRange(0.92 - rustAmt * 0.88, 1.08 - rustAmt * 0.78, rustSeedField) *
          (rustAmt > 0.001 ? 1 : 0),
      );

      // Gravity-driven vertical rust streaks dripping down from top seams & fasteners
      const streakCol = tileFbm2D(u, v * 0.25, 22, 3, 2, s + 733);
      const topSource = smoothRange(0.35, 0.98, v);
      const streakGate = smoothRange(0.56, 0.84, streakCol) * topSource;
      const rustStreak = clamp01(streakGate * streakAmt * (0.35 + 0.65 * rustAmt) * 0.85);
      const rustFinal = clamp01(Math.max(rustBase, rustStreak * 0.75));

      // 6. Upward-facing dust & bottom road grime
      const dustNoise = tileFbm2D(u, v, 5, 5, 2, s + 881);
      const dustMask = clamp01(
        dustAmt * (0.28 + 0.45 * topEdge + 0.55 * bottomZone) * (0.45 + 0.8 * dustNoise),
      );

      // 7. Rain streaks & wetness (vertical water runs + low-lying dampness)
      const rainCol = tileFbm2D(u, v * 0.2, 18, 2, 2, s + 997);
      const rainDrops = tileValueNoise2D(u, v, 32, 12, s + 1061);
      const wetRun = smoothRange(0.42, 0.78, rainCol * 0.72 + rainDrops * 0.28);
      const wetMask = clamp01(
        wetAmt * (0.45 + 0.55 * wetRun + 0.25 * bottomZone) * (wetAmt > 0.001 ? 1 : 0),
      );

      // --- Compose PBR Channels ---
      // Painted steel base with subtle sun fade & tonal variation
      const fade = 1 + (macro - 0.5) * 0.16 + (med - 0.5) * 0.07;
      let r = clamp01(baseR * fade);
      let g = clamp01(baseG * fade);
      let b = clamp01(baseB * fade);
      let roughness = clamp01(0.44 - pThick * 0.1 + (med - 0.5) * 0.1 + (micro - 0.5) * 0.06);
      let metalness = 0.14;
      let ao = clamp01(0.95 - 0.12 * (1 - med) - 0.12 * bottomEdge);

      // Primer rim around chipped paint
      if (primerRim > 0.001) {
        r = lerp(r, primerRgb[0], primerRim * 0.85);
        g = lerp(g, primerRgb[1], primerRim * 0.85);
        b = lerp(b, primerRgb[2], primerRim * 0.85);
        roughness = lerp(roughness, 0.68, primerRim);
        metalness = lerp(metalness, 0.08, primerRim);
      }

      // Exposed bare steel inside chips & deep scratches
      const bareMetal = clamp01(chipped * (1 - rustBase * 0.85));
      if (bareMetal > 0.001) {
        const grain = 0.9 + 0.2 * micro;
        r = lerp(r, bareSteelRgb[0] * grain, bareMetal);
        g = lerp(g, bareSteelRgb[1] * grain, bareMetal);
        b = lerp(b, bareSteelRgb[2] * grain, bareMetal);
        roughness = lerp(roughness, 0.3 + 0.14 * (1 - micro), bareMetal);
        metalness = lerp(metalness, 0.88, bareMetal);
      }

      // Rust oxidation (multi-tone iron oxide, matte rough, non-metallic)
      if (rustFinal > 0.001) {
        const tone = clamp01(rustPits * 0.6 + rustNoise * 0.4);
        const rr =
          tone < 0.5
            ? lerp(rustDarkRgb[0], rustMidRgb[0], tone * 2)
            : lerp(rustMidRgb[0], rustBrightRgb[0], (tone - 0.5) * 2);
        const rg =
          tone < 0.5
            ? lerp(rustDarkRgb[1], rustMidRgb[1], tone * 2)
            : lerp(rustMidRgb[1], rustBrightRgb[1], (tone - 0.5) * 2);
        const rb =
          tone < 0.5
            ? lerp(rustDarkRgb[2], rustMidRgb[2], tone * 2)
            : lerp(rustMidRgb[2], rustBrightRgb[2], (tone - 0.5) * 2);
        r = lerp(r, rr, rustFinal);
        g = lerp(g, rg, rustFinal);
        b = lerp(b, rb, rustFinal);
        roughness = lerp(roughness, 0.8 + 0.16 * (1 - rustPits), rustFinal);
        metalness = lerp(metalness, 0.06, rustFinal);
        ao = lerp(ao, ao * 0.78, rustFinal * 0.7);
      }

      // Dust & road grime
      if (dustMask > 0.001) {
        r = lerp(r, dustRgb[0], dustMask * 0.72);
        g = lerp(g, dustRgb[1], dustMask * 0.72);
        b = lerp(b, dustRgb[2], dustMask * 0.72);
        roughness = lerp(roughness, 0.88, dustMask * 0.75);
        metalness = lerp(metalness, 0.04, dustMask * 0.7);
      }

      // Wetness: darkens porous rust/dust/paint slightly, drastically reduces roughness
      if (wetMask > 0.001) {
        const porosity = 0.14 + rustFinal * 0.28 + dustMask * 0.22;
        const darken = 1 - wetMask * porosity;
        r *= darken;
        g *= darken;
        b *= darken;
        roughness = lerp(roughness, 0.09 + 0.08 * rustFinal, wetMask * 0.82);
      }

      // Composite micro-height for tangent-space normal map:
      // paint orange-peel + chipped paint thickness step + pitted rust + scratches
      const paintStep = (1 - chipped) * pThick * 0.35;
      const orangePeel = (micro - 0.5) * 0.06 * (1 - chipped);
      const rustRelief = rustFinal * ((1 - rustPits) * 0.28 - 0.12);
      const scratchGroove = -scratchMask * 0.24;
      height[p] = clamp01(0.5 + paintStep + orangePeel + rustRelief + scratchGroove);

      baseColor[o] = byte(r);
      baseColor[o + 1] = byte(g);
      baseColor[o + 2] = byte(b);
      baseColor[o + 3] = 255;

      orm[o] = byte(ao);
      orm[o + 1] = byte(roughness);
      orm[o + 2] = byte(metalness);
      orm[o + 3] = 255;

      coat[o] = byte(wetMask);
      coat[o + 1] = byte(0.06 + (1 - wetMask) * 0.22 + rustFinal * 0.12);
      coat[o + 2] = 255;
      coat[o + 3] = 255;

      mask[o] = byte(chipped);
      mask[o + 1] = byte(rustFinal);
      mask[o + 2] = byte(wetMask);
      mask[o + 3] = byte(dustMask);
    }
  }

  const normal = heightToNormalRgba(height, size, 1.45);
  return { size, baseColor, normal, orm, coat, mask, height };
}

export function bakeGalvanizedSteelMaps({
  color = '#9ca6b0',
  wear = 0.35,
  rust = 0.15,
  wetness = 0.25,
  resolution = 256,
  seed = 2002,
} = {}) {
  const size = validateResolution(resolution);
  const s = normalizeSeed(seed);
  const [baseR, baseG, baseB] = parseColorRgb(color);
  const pxCount = size * size;
  const baseColor = new Uint8Array(pxCount * 4);
  const orm = new Uint8Array(pxCount * 4);
  const coat = new Uint8Array(pxCount * 4);
  const mask = new Uint8Array(pxCount * 4);
  const height = new Float32Array(pxCount);

  const wearAmt = clamp01(wear);
  const rustAmt = clamp01(rust);
  const wetAmt = clamp01(wetness);

  for (let y = 0; y < size; y++) {
    const v = y / size;
    for (let x = 0; x < size; x++) {
      const u = x / size;
      const p = y * size + x;
      const o = p * 4;

      // Zinc spangle crystals + brushed directional grain
      const spangle = tileWorley2D(u, v, 14, 14, s + 17);
      const grain = tileFbm2D(u, v, 6, 28, 2, s + 53);
      const smudge = tileFbm2D(u, v, 4, 4, 3, s + 109);
      const rustNoise = tileFbm2D(u, v, 7, 7, 3, s + 211);
      const rustMask = clamp01(
        smoothRange(0.84 - rustAmt * 0.65, 0.98 - rustAmt * 0.55, rustNoise * 0.7 + smudge * 0.3) *
          (rustAmt > 0.001 ? 1 : 0),
      );

      const crystal = 0.86 + 0.24 * spangle + (grain - 0.5) * 0.1;
      let r = clamp01(baseR * crystal * (1 - wearAmt * 0.14 * smudge));
      let g = clamp01(baseG * crystal * (1 - wearAmt * 0.14 * smudge));
      let b = clamp01(baseB * crystal * (1 - wearAmt * 0.14 * smudge));
      let roughness = clamp01(0.28 + 0.22 * wearAmt * smudge + 0.12 * (1 - spangle));
      let metalness = clamp01(0.92 - 0.14 * wearAmt * smudge);
      let ao = clamp01(0.96 - 0.1 * smudge);

      if (rustMask > 0.001) {
        r = lerp(r, 0.42, rustMask);
        g = lerp(g, 0.18, rustMask);
        b = lerp(b, 0.08, rustMask);
        roughness = lerp(roughness, 0.84, rustMask);
        metalness = lerp(metalness, 0.08, rustMask);
        ao = lerp(ao, 0.76, rustMask * 0.6);
      }

      if (wetAmt > 0.001) {
        const wet = clamp01(wetAmt * (0.5 + 0.5 * smudge));
        roughness = lerp(roughness, 0.1, wet * 0.75);
        r *= 1 - wet * 0.1;
        g *= 1 - wet * 0.1;
        b *= 1 - wet * 0.1;
      }

      height[p] = clamp01(0.5 + (grain - 0.5) * 0.12 + spangle * 0.08 - rustMask * 0.14);

      baseColor[o] = byte(r);
      baseColor[o + 1] = byte(g);
      baseColor[o + 2] = byte(b);
      baseColor[o + 3] = 255;

      orm[o] = byte(ao);
      orm[o + 1] = byte(roughness);
      orm[o + 2] = byte(metalness);
      orm[o + 3] = 255;

      coat[o] = byte(wetAmt);
      coat[o + 1] = byte(0.08);
      coat[o + 2] = 255;
      coat[o + 3] = 255;

      mask[o] = byte(wearAmt * smudge);
      mask[o + 1] = byte(rustMask);
      mask[o + 2] = byte(wetAmt);
      mask[o + 3] = 0;
    }
  }

  const normal = heightToNormalRgba(height, size, 1.0);
  return { size, baseColor, normal, orm, coat, mask, height };
}

export function bakeWeatheredConcreteMaps({
  color = '#6e7378',
  cracks = 0.25,
  grime = 0.35,
  wetness = 0.4,
  resolution = 256,
  seed = 3003,
} = {}) {
  const size = validateResolution(resolution);
  const s = normalizeSeed(seed);
  const [baseR, baseG, baseB] = parseColorRgb(color);
  const pxCount = size * size;
  const baseColor = new Uint8Array(pxCount * 4);
  const orm = new Uint8Array(pxCount * 4);
  const coat = new Uint8Array(pxCount * 4);
  const mask = new Uint8Array(pxCount * 4);
  const height = new Float32Array(pxCount);

  const crackAmt = clamp01(cracks);
  const grimeAmt = clamp01(grime);
  const wetAmt = clamp01(wetness);

  for (let y = 0; y < size; y++) {
    const v = y / size;
    for (let x = 0; x < size; x++) {
      const u = x / size;
      const p = y * size + x;
      const o = p * 4;

      const macro = tileFbm2D(u, v, 3, 3, 3, s + 19);
      const aggregate = tileFbm2D(u, v, 20, 20, 3, s + 97);
      const pores = tileWorley2D(u, v, 18, 18, s + 163);
      const crackRidge = tileRidged2D(u, v, 5, 5, 2, s + 271);
      const crackMask = crackAmt * smoothRange(0.86, 0.96, crackRidge);

      // Expansion joint grid lines along edges
      const joint =
        Math.min(u, 1 - u) < 0.012 || Math.min(v, 1 - v) < 0.012 ? 0.75 : 0;

      // Wetness puddles accumulate in low macro depressions
      const puddle = clamp01(
        smoothRange(0.58 - wetAmt * 0.42, 0.74 - wetAmt * 0.36, 1 - macro) *
          (wetAmt > 0.001 ? 1 : 0),
      );
      const damp = clamp01(Math.max(puddle, wetAmt * 0.45));

      const shade = 0.85 + 0.24 * macro + (aggregate - 0.5) * 0.12 - grimeAmt * 0.22 * (1 - macro);
      let r = clamp01(baseR * shade * (1 - crackMask * 0.55) * (1 - joint * 0.5));
      let g = clamp01(baseG * shade * (1 - crackMask * 0.55) * (1 - joint * 0.5));
      let b = clamp01(baseB * shade * (1 - crackMask * 0.55) * (1 - joint * 0.5));
      let roughness = clamp01(0.84 + 0.12 * (1 - pores) - 0.08 * macro);
      let ao = clamp01(0.95 - crackMask * 0.5 - joint * 0.45 - 0.1 * (1 - pores));

      if (damp > 0.001) {
        r *= 1 - damp * 0.34;
        g *= 1 - damp * 0.34;
        b *= 1 - damp * 0.34;
        roughness = lerp(roughness, 0.08, puddle * 0.92 + damp * 0.22);
      }

      height[p] = clamp01(
        lerp(0.5 + (aggregate - 0.5) * 0.22 - crackMask * 0.35 - joint * 0.28, 0.48, puddle * 0.8),
      );

      baseColor[o] = byte(r);
      baseColor[o + 1] = byte(g);
      baseColor[o + 2] = byte(b);
      baseColor[o + 3] = 255;

      orm[o] = byte(ao);
      orm[o + 1] = byte(roughness);
      orm[o + 2] = 0; // Dielectric concrete
      orm[o + 3] = 255;

      coat[o] = byte(puddle);
      coat[o + 1] = byte(0.04 + (1 - puddle) * 0.25);
      coat[o + 2] = 255;
      coat[o + 3] = 255;

      mask[o] = byte(crackMask);
      mask[o + 1] = byte(grimeAmt * (1 - macro));
      mask[o + 2] = byte(puddle);
      mask[o + 3] = 0;
    }
  }

  const normal = heightToNormalRgba(height, size, 1.35);
  return { size, baseColor, normal, orm, coat, mask, height };
}

export function bakeWoodPlankMaps({
  color = '#7a5a3a',
  wear = 0.4,
  wetness = 0.15,
  planks = 6,
  resolution = 256,
  seed = 4004,
} = {}) {
  const size = validateResolution(resolution);
  const s = normalizeSeed(seed);
  const [baseR, baseG, baseB] = parseColorRgb(color);
  const pxCount = size * size;
  const baseColor = new Uint8Array(pxCount * 4);
  const orm = new Uint8Array(pxCount * 4);
  const coat = new Uint8Array(pxCount * 4);
  const mask = new Uint8Array(pxCount * 4);
  const height = new Float32Array(pxCount);

  const wearAmt = clamp01(wear);
  const wetAmt = clamp01(wetness);
  const plankCount = Math.max(2, Math.round(planks));

  for (let y = 0; y < size; y++) {
    const v = y / size;
    const plankIdx = Math.floor(v * plankCount);
    const plankFrac = v * plankCount - plankIdx;
    const seam = plankFrac < 0.045 || plankFrac > 0.955 ? 1 : 0;
    const plankShift = tileValueNoise2D(plankIdx / plankCount, 0.25, plankCount, 1, s + 31);

    for (let x = 0; x < size; x++) {
      const u = x / size;
      const p = y * size + x;
      const o = p * 4;

      // Elongated wood grain along U
      const fiber = tileFbm2D(u + plankShift, v * 3.5, 4, 24, 3, s + 67);
      const rings = 0.5 + 0.5 * Math.sin((v * 22 + fiber * 3.2) * Math.PI);
      const scuff = tileFbm2D(u, v, 6, 6, 2, s + 131);

      const tone = (0.78 + 0.28 * plankShift) * (0.85 + 0.22 * rings) * (1 - wearAmt * 0.18 * scuff);
      let r = clamp01(baseR * tone * (1 - seam * 0.65));
      let g = clamp01(baseG * tone * (1 - seam * 0.65));
      let b = clamp01(baseB * tone * (1 - seam * 0.65));
      let roughness = clamp01(0.76 + 0.14 * (1 - rings) - wetAmt * 0.35);
      const ao = clamp01(0.94 - seam * 0.55 - 0.1 * (1 - fiber));

      if (wetAmt > 0.001) {
        r *= 1 - wetAmt * 0.22;
        g *= 1 - wetAmt * 0.22;
        b *= 1 - wetAmt * 0.22;
      }

      height[p] = clamp01(0.5 + (fiber - 0.5) * 0.16 - seam * 0.38);

      baseColor[o] = byte(r);
      baseColor[o + 1] = byte(g);
      baseColor[o + 2] = byte(b);
      baseColor[o + 3] = 255;

      orm[o] = byte(ao);
      orm[o + 1] = byte(roughness);
      orm[o + 2] = 0;
      orm[o + 3] = 255;

      coat[o] = byte(wetAmt * 0.5);
      coat[o + 1] = byte(0.2);
      coat[o + 2] = 255;
      coat[o + 3] = 255;

      mask[o] = byte(wearAmt * scuff);
      mask[o + 1] = 0;
      mask[o + 2] = byte(wetAmt);
      mask[o + 3] = 0;
    }
  }

  const normal = heightToNormalRgba(height, size, 1.15);
  return { size, baseColor, normal, orm, coat, mask, height };
}

export function bakeRubberMaps({
  color = '#1a1d21',
  wear = 0.25,
  dust = 0.15,
  resolution = 128,
  seed = 5005,
} = {}) {
  const size = validateResolution(resolution);
  const s = normalizeSeed(seed);
  const [baseR, baseG, baseB] = parseColorRgb(color);
  const pxCount = size * size;
  const baseColor = new Uint8Array(pxCount * 4);
  const orm = new Uint8Array(pxCount * 4);
  const coat = new Uint8Array(pxCount * 4);
  const mask = new Uint8Array(pxCount * 4);
  const height = new Float32Array(pxCount);

  for (let y = 0; y < size; y++) {
    const v = y / size;
    for (let x = 0; x < size; x++) {
      const u = x / size;
      const p = y * size + x;
      const o = p * 4;
      const grain = tileFbm2D(u, v, 16, 16, 2, s + 29);
      const d = clamp01(dust * grain);
      baseColor[o] = byte(lerp(baseR * (0.9 + 0.2 * grain), 0.36, d));
      baseColor[o + 1] = byte(lerp(baseG * (0.9 + 0.2 * grain), 0.34, d));
      baseColor[o + 2] = byte(lerp(baseB * (0.9 + 0.2 * grain), 0.31, d));
      baseColor[o + 3] = 255;
      orm[o] = byte(0.95 - 0.08 * grain);
      orm[o + 1] = byte(0.76 + 0.14 * wear + 0.08 * grain);
      orm[o + 2] = 0;
      orm[o + 3] = 255;
      coat[o] = 0;
      coat[o + 1] = 255;
      coat[o + 2] = 255;
      coat[o + 3] = 255;
      height[p] = 0.5 + (grain - 0.5) * 0.1;
    }
  }
  const normal = heightToNormalRgba(height, size, 0.7);
  return { size, baseColor, normal, orm, coat, mask, height };
}

export function bakeAsphaltMaps({
  color = '#2c3035',
  wear = 0.4,
  cracks = 0.3,
  wetness = 0.55,
  resolution = 256,
  seed = 6006,
} = {}) {
  const size = validateResolution(resolution);
  const s = normalizeSeed(seed);
  const [baseR, baseG, baseB] = parseColorRgb(color);
  const pxCount = size * size;
  const baseColor = new Uint8Array(pxCount * 4);
  const orm = new Uint8Array(pxCount * 4);
  const coat = new Uint8Array(pxCount * 4);
  const height = new Float32Array(pxCount);
  const wearAmt = clamp01(wear);
  const crackAmt = clamp01(cracks);
  const wetAmt = clamp01(wetness);

  for (let y = 0; y < size; y++) {
    const v = y / size;
    for (let x = 0; x < size; x++) {
      const u = x / size;
      const p = y * size + x;
      const o = p * 4;
      const macro = tileFbm2D(u, v, 3, 3, 3, s + 13);
      const gravel = tileValueNoise2D(u, v, 64, 64, s + 71);
      const agg = tileFbm2D(u, v, 24, 24, 2, s + 139);
      const crackR = tileRidged2D(u, v, 5, 5, 2, s + 233);
      const crack = crackAmt * smoothRange(0.87, 0.96, crackR);
      const trackL = smoothRange(0.14, 0, Math.abs(u - 0.28));
      const trackR = smoothRange(0.14, 0, Math.abs(u - 0.72));
      const tracks = Math.min(1, trackL + trackR) * wearAmt;
      const puddle =
        wetAmt > 0.001
          ? clamp01(smoothRange(0.62 - wetAmt * 0.44, 0.78 - wetAmt * 0.38, (1 - macro) * 0.75 + tracks * 0.35))
          : 0;
      const damp = clamp01(Math.max(puddle, wetAmt * 0.4));
      const shade = 0.82 + 0.24 * agg + (gravel - 0.5) * 0.22 - tracks * 0.14;
      let r = clamp01(baseR * shade * (1 - crack * 0.65));
      let g = clamp01(baseG * shade * (1 - crack * 0.65));
      let b = clamp01(baseB * shade * (1 - crack * 0.65));
      let roughness = clamp01(0.86 - tracks * 0.18 + (gravel - 0.5) * 0.1);
      const ao = clamp01(0.94 - crack * 0.55 - (1 - agg) * 0.12);
      if (damp > 0.001) {
        const darken = 1 - damp * 0.36;
        r *= darken;
        g *= darken;
        b *= darken;
        roughness = lerp(roughness, 0.07, puddle * 0.92 + damp * 0.2);
      }
      height[p] = clamp01(lerp(0.5 + (gravel - 0.5) * 0.28 + (agg - 0.5) * 0.14 - crack * 0.35, 0.48, puddle * 0.85));
      baseColor[o] = byte(r);
      baseColor[o + 1] = byte(g);
      baseColor[o + 2] = byte(b);
      baseColor[o + 3] = 255;
      orm[o] = byte(ao);
      orm[o + 1] = byte(roughness);
      orm[o + 2] = 0;
      orm[o + 3] = 255;
      coat[o] = byte(puddle);
      coat[o + 1] = byte(0.05 + (1 - puddle) * 0.24);
      coat[o + 2] = 255;
      coat[o + 3] = 255;
    }
  }
  const normal = heightToNormalRgba(height, size, 1.4);
  return { size, baseColor, normal, orm, coat, height };
}

export function bakeRockMaps({
  color = '#585c5e',
  moss = 0.22,
  wetness = 0.45,
  resolution = 256,
  seed = 7007,
} = {}) {
  const size = validateResolution(resolution);
  const s = normalizeSeed(seed);
  const [baseR, baseG, baseB] = parseColorRgb(color);
  const pxCount = size * size;
  const baseColor = new Uint8Array(pxCount * 4);
  const orm = new Uint8Array(pxCount * 4);
  const coat = new Uint8Array(pxCount * 4);
  const height = new Float32Array(pxCount);
  const mossAmt = clamp01(moss);
  const wetAmt = clamp01(wetness);

  for (let y = 0; y < size; y++) {
    const v = y / size;
    for (let x = 0; x < size; x++) {
      const u = x / size;
      const p = y * size + x;
      const o = p * 4;
      const strata = tileFbm2D(u, v * 2.5, 4, 8, 3, s + 17);
      const fracture = tileWorley2D(u, v, 8, 8, s + 89);
      const micro = tileFbm2D(u, v, 24, 24, 2, s + 173);
      const crevice = smoothRange(0.28, 0.02, fracture);
      const mossMask = clamp01(mossAmt * smoothRange(0.42, 0.78, strata) * smoothRange(0.35, 0.85, v));
      const tideWet = clamp01(wetAmt * (smoothRange(0.55, 0, v) * 0.85 + 0.25));
      const shade = 0.72 + 0.36 * strata + (micro - 0.5) * 0.18 - crevice * 0.35;
      let r = clamp01(lerp(baseR * shade, 0.18, mossMask));
      let g = clamp01(lerp(baseG * shade, 0.31, mossMask));
      let b = clamp01(lerp(baseB * shade, 0.16, mossMask));
      let roughness = clamp01(0.84 + 0.12 * (1 - strata) - tideWet * 0.55);
      const ao = clamp01(0.96 - crevice * 0.45 - (1 - strata) * 0.14);
      if (tideWet > 0.001) {
        const darken = 1 - tideWet * 0.34;
        r *= darken;
        g *= darken;
        b *= darken;
        roughness = lerp(roughness, 0.12, tideWet * 0.78);
      }
      height[p] = clamp01(0.5 + (strata - 0.5) * 0.32 - crevice * 0.32 + (micro - 0.5) * 0.12);
      baseColor[o] = byte(r);
      baseColor[o + 1] = byte(g);
      baseColor[o + 2] = byte(b);
      baseColor[o + 3] = 255;
      orm[o] = byte(ao);
      orm[o + 1] = byte(roughness);
      orm[o + 2] = 0;
      orm[o + 3] = 255;
      coat[o] = byte(tideWet * 0.85);
      coat[o + 1] = byte(0.08 + (1 - tideWet) * 0.22);
      coat[o + 2] = 255;
      coat[o + 3] = 255;
    }
  }
  const normal = heightToNormalRgba(height, size, 1.6);
  return { size, baseColor, normal, orm, coat, height };
}

const BAKERS = {
  paintedSteel: bakePaintedSteelMaps,
  galvanizedSteel: bakeGalvanizedSteelMaps,
  weatheredConcrete: bakeWeatheredConcreteMaps,
  woodPlank: bakeWoodPlankMaps,
  rubber: bakeRubberMaps,
  asphalt: bakeAsphaltMaps,
  rock: bakeRockMaps,
};

export const MATERIAL_PRESET_IDS = Object.freeze({
  paintedSteel: 0,
  galvanizedSteel: 1,
  weatheredConcrete: 2,
  woodPlank: 3,
  rubber: 4,
  asphalt: 5,
  rock: 6,
});

export function packMaterialPresetParams(preset, opts = {}) {
  if (preset === 'paintedSteel') {
    const [r, g, b] = parseColorRgb(opts.color ?? '#245680');
    return {
      resolution: validateResolution(opts.resolution ?? 256),
      seed: normalizeSeed(opts.seed ?? 1001),
      params: new Float32Array([
        r,
        g,
        b,
        opts.paintThickness ?? 0.72,
        opts.scratches ?? 0.35,
        opts.edgeWear ?? 0.55,
        opts.rust ?? 0.32,
        opts.rustStreaks ?? 0.45,
        opts.dust ?? 0.18,
        opts.wetness ?? 0.35,
        opts.ribEdges === false ? 0 : 1,
      ]),
    };
  }
  if (preset === 'galvanizedSteel') {
    const [r, g, b] = parseColorRgb(opts.color ?? '#9ca6b0');
    return {
      resolution: validateResolution(opts.resolution ?? 256),
      seed: normalizeSeed(opts.seed ?? 2002),
      params: new Float32Array([r, g, b, opts.wear ?? 0.35, opts.rust ?? 0.15, opts.wetness ?? 0.25]),
    };
  }
  if (preset === 'weatheredConcrete') {
    const [r, g, b] = parseColorRgb(opts.color ?? '#6e7378');
    return {
      resolution: validateResolution(opts.resolution ?? 256),
      seed: normalizeSeed(opts.seed ?? 3003),
      params: new Float32Array([r, g, b, opts.cracks ?? 0.25, opts.grime ?? 0.35, opts.wetness ?? 0.4]),
    };
  }
  if (preset === 'woodPlank') {
    const [r, g, b] = parseColorRgb(opts.color ?? '#7a5a3a');
    return {
      resolution: validateResolution(opts.resolution ?? 256),
      seed: normalizeSeed(opts.seed ?? 4004),
      params: new Float32Array([r, g, b, opts.wear ?? 0.4, opts.wetness ?? 0.15, opts.planks ?? 6]),
    };
  }
  if (preset === 'rubber') {
    const [r, g, b] = parseColorRgb(opts.color ?? '#1a1d21');
    return {
      resolution: validateResolution(opts.resolution ?? 128),
      seed: normalizeSeed(opts.seed ?? 5005),
      params: new Float32Array([r, g, b, opts.wear ?? 0.25, opts.dust ?? 0.15]),
    };
  }
  if (preset === 'asphalt') {
    const [r, g, b] = parseColorRgb(opts.color ?? '#2c3035');
    return {
      resolution: validateResolution(opts.resolution ?? 256),
      seed: normalizeSeed(opts.seed ?? 6006),
      params: new Float32Array([r, g, b, opts.wear ?? 0.4, opts.cracks ?? 0.3, opts.wetness ?? 0.55]),
    };
  }
  if (preset === 'rock') {
    const [r, g, b] = parseColorRgb(opts.color ?? '#585c5e');
    return {
      resolution: validateResolution(opts.resolution ?? 256),
      seed: normalizeSeed(opts.seed ?? 7007),
      params: new Float32Array([r, g, b, opts.moss ?? 0.22, opts.wetness ?? 0.45]),
    };
  }
  throw Error('Unknown Forge material preset: ' + preset);
}

function tryRustBake(preset, opts) {
  const hostFactory = globalThis.__tideHost?.createSimulation;
  if (typeof hostFactory !== 'function') return null;
  const presetId = MATERIAL_PRESET_IDS[preset];
  if (presetId === undefined) return null;
  const sim = hostFactory();
  try {
    if (typeof sim?.bakeForgeMaterial !== 'function') return null;
    const { resolution, seed, params } = packMaterialPresetParams(preset, opts);
    const packet = sim.bakeForgeMaterial(presetId, resolution, seed, params);
    const plane = resolution * resolution * 4;
    if (!packet || packet.length !== plane * 4) return null;
    return {
      size: resolution,
      backend: 'rust',
      baseColor: packet.slice(0, plane),
      normal: packet.slice(plane, plane * 2),
      orm: packet.slice(plane * 2, plane * 3),
      coat: packet.slice(plane * 3, plane * 4),
    };
  } finally {
    sim?.free?.();
  }
}

function bakePresetMaps(preset, opts = {}) {
  const baker = BAKERS[preset];
  if (!baker) throw Error('Unknown Forge material preset: ' + preset);
  const mode = opts.backend ?? 'auto';
  if (mode !== 'js') {
    const rustMaps = tryRustBake(preset, opts);
    if (rustMaps) return rustMaps;
    if (mode === 'rust') throw Error('TIDE_MISSING_FORGE_RUST: rebuild the Tide3D host with bakeForgeMaterial');
  }
  return { ...baker(opts), backend: 'js' };
}

function buildMaterialFromPreset(preset, options = {}) {
  const {
    cache = defaultForgeCache,
    repeat = [1, 1],
    physical = preset === 'paintedSteel' ||
      preset === 'weatheredConcrete' ||
      preset === 'asphalt' ||
      preset === 'rock',
    normalScale = 0.85,
    aoIntensity = 0.85,
    side,
    backend = 'auto',
    ...recipeParams
  } = options;

  if (!BAKERS[preset]) throw Error('Unknown Forge material preset: ' + preset);

  const recipe = {
    preset,
    repeat,
    physical: Boolean(physical),
    normalScale,
    aoIntensity,
    side: side ?? 0,
    ...recipeParams,
  };

  const cacheKey = cache ? cache.key('material', recipe) : null;

  const create = () => {
    const bakedHit = cache?.getBakedPacket?.(cacheKey);
    const maps = bakedHit
      ? {
          size: bakedHit.resolution,
          backend: 'baked',
          baseColor: bakedHit.packet.slice(0, bakedHit.resolution * bakedHit.resolution * 4),
          normal: bakedHit.packet.slice(
            bakedHit.resolution * bakedHit.resolution * 4,
            bakedHit.resolution * bakedHit.resolution * 8,
          ),
          orm: bakedHit.packet.slice(
            bakedHit.resolution * bakedHit.resolution * 8,
            bakedHit.resolution * bakedHit.resolution * 12,
          ),
          coat: bakedHit.packet.slice(
            bakedHit.resolution * bakedHit.resolution * 12,
            bakedHit.resolution * bakedHit.resolution * 16,
          ),
        }
      : bakePresetMaps(preset, { ...recipeParams, backend });
    const mapTex = makeTexture(maps.baseColor, maps.size, { srgb: true, repeat });
    const normalTex = makeTexture(maps.normal, maps.size, { srgb: false, repeat });
    const ormTex = makeTexture(maps.orm, maps.size, { srgb: false, repeat });
    ormTex.channel = 0;

    const useWetClearcoat = Boolean(physical && (recipeParams.wetness ?? 0) > 0.05);
    const coatTex = useWetClearcoat
      ? makeTexture(maps.coat, maps.size, { srgb: false, repeat })
      : null;

    if (bakedHit?.bc7Planes) {
      mapTex.userData = {
        ...mapTex.userData,
        tideCompressed: {
          codec: 'bc7',
          blocks: bakedHit.bc7Planes[0],
          width: maps.size,
          height: maps.size,
          srgb: true,
        },
      };
      normalTex.userData = {
        ...normalTex.userData,
        tideCompressed: {
          codec: 'bc7',
          blocks: bakedHit.bc7Planes[1],
          width: maps.size,
          height: maps.size,
          srgb: false,
        },
      };
      ormTex.userData = {
        ...ormTex.userData,
        tideCompressed: {
          codec: 'bc7',
          blocks: bakedHit.bc7Planes[2],
          width: maps.size,
          height: maps.size,
          srgb: false,
        },
      };
      if (coatTex) {
        coatTex.userData = {
          ...coatTex.userData,
          tideCompressed: {
            codec: 'bc7',
            blocks: bakedHit.bc7Planes[3],
            width: maps.size,
            height: maps.size,
            srgb: false,
          },
        };
      }
    }

    const matParams = {
      color: 0xffffff,
      map: mapTex,
      normalMap: normalTex,
      roughness: 1,
      roughnessMap: ormTex,
      metalness: 1,
      metalnessMap: ormTex,
      aoMap: ormTex,
      aoMapIntensity: aoIntensity,
    };
    if (side !== undefined) matParams.side = side;

    let material;
    if (useWetClearcoat) {
      material = new MeshPhysicalMaterial({
        ...matParams,
        clearcoat: clamp01((recipeParams.wetness ?? 0.35) * 0.9),
        clearcoatRoughness: 0.25,
        clearcoatMap: coatTex,
        clearcoatRoughnessMap: coatTex,
      });
    } else {
      material = new MeshStandardMaterial(matParams);
    }
    material.normalScale.set(normalScale, normalScale);

    const textures = [mapTex, normalTex, ormTex, ...(coatTex ? [coatTex] : [])];
    const textureBytes = textures.reduce((acc, t) => acc + (t.image?.data?.byteLength ?? 0), 0);
    material.userData.forge = {
      preset,
      backend: maps.backend,
      recipe,
      resolution: maps.size,
      textureBytes,
      channels: ['baseColor', 'normal', 'ao', 'roughness', 'metalness', ...(coatTex ? ['clearcoat'] : [])],
      textures,
    };
    return { material, textures, textureBytes };
  };

  if (!cache) {
    const built = create();
    built.material.userData.forge.dispose = () => {
      for (const t of built.textures) t.dispose();
      built.material.dispose();
    };
    return built.material;
  }

  let textureBytes = 0;
  const lease = cache.acquire(
    'material',
    recipe,
    () => {
      const built = create();
      textureBytes = built.textureBytes;
      return built;
    },
    {
      bytes:
        validateResolution(recipeParams.resolution) ** 2 *
        4 *
        (physical && (recipeParams.wetness ?? 0) > 0.05 ? 4 : 3),
      recipe,
      dispose: undefined,
    },
  );
  // Replace default dispose cleanly on first creation
  const entryMat = lease.value.material;
  if (!lease.cached) {
    const entryTextures = lease.value.textures;
    // Ensure ForgeCache.dispose() cleans up textures + material
    lease.value.dispose = () => {
      for (const t of entryTextures) t.dispose();
      entryMat.dispose();
    };
    entryMat.userData.forge.cached = false;
    entryMat.userData.forge.leases = [];
  } else {
    entryMat.userData.forge.cached = true;
  }
  entryMat.userData.forge.leases.push(lease);
  entryMat.userData.forge.release = () => {
    const list = entryMat.userData.forge.leases;
    if (list?.length) list.pop().release();
  };
  if (textureBytes) entryMat.userData.forge.textureBytes = textureBytes;
  return entryMat;
}

export const Materials = Object.freeze({
  paintedSteel(options = {}) {
    return buildMaterialFromPreset('paintedSteel', options);
  },

  galvanizedSteel(options = {}) {
    return buildMaterialFromPreset('galvanizedSteel', options);
  },

  weatheredConcrete(options = {}) {
    return buildMaterialFromPreset('weatheredConcrete', options);
  },

  woodPlank(options = {}) {
    return buildMaterialFromPreset('woodPlank', options);
  },

  rubber(options = {}) {
    return buildMaterialFromPreset('rubber', options);
  },

  asphalt(options = {}) {
    return buildMaterialFromPreset('asphalt', options);
  },

  rock(options = {}) {
    return buildMaterialFromPreset('rock', options);
  },

  bakeMaps(preset, options = {}) {
    return bakePresetMaps(preset, options);
  },

  release(material) {
    const info = material?.userData?.forge;
    if (info?.release) info.release();
    else if (info?.dispose) info.dispose();
    else material?.dispose?.();
  },
});
