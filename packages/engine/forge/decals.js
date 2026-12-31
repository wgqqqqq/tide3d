// L1 Procedural Decals, Industrial Stencil Typography & Shared Decal Atlas.
// Pure RGBA8 pixel synthesis (zero DOM / Canvas2D) for full QuickJS + WebGPU parity.
import {
  ClampToEdgeWrapping,
  Color,
  DataTexture,
  LinearFilter,
  LinearMipmapLinearFilter,
  MeshStandardMaterial,
  SRGBColorSpace,
} from '@tide3d/three';
import { defaultForgeCache } from './cache.js';
import { clamp01, normalizeSeed, smoothRange, tileFbm2D } from './seed.js';

// Bold 5x7 industrial stencil bitmap alphabet (7 bits per column, top to bottom).
const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789 /-:+.!?%,[]';
const COLUMNS = [
  '7e0909097e', // A
  '7f49494936', // B
  '3e41414122', // C
  '7f4141221c', // D
  '7f49494941', // E
  '7f09090901', // F
  '3e41495172', // G
  '7f0808087f', // H
  '00417f4100', // I
  '2040413f01', // J
  '7f08142241', // K
  '7f40404040', // L
  '7f020c027f', // M
  '7f0408107f', // N
  '3e4141413e', // O
  '7f09090906', // P
  '3e4151215e', // Q
  '7f09192946', // R
  '2649494932', // S
  '01017f0101', // T
  '3f4040403f', // U
  '1f2040201f', // V
  '7f2018207f', // W
  '6314081463', // X
  '0304780403', // Y
  '6151494543', // Z
  '3e5149453e', // 0
  '00427f4000', // 1
  '4261514946', // 2
  '2241494936', // 3
  '1814127f10', // 4
  '2745454539', // 5
  '3e49494932', // 6
  '0161110907', // 7
  '3649494936', // 8
  '264949493e', // 9
  '0000000000', // space
  '2010080402', // /
  '0808080808', // -
  '0000360000', // :
  '08083e0808', // +
  '0000606000', // .
  '00005f0000', // !
  '0201510906', // ?
  '2313086462', // %
  '0000406000', // ,
  '007f414100', // [
  '0041417f00', // ]
].map((hex) => hex.match(/../g).map((b) => parseInt(b, 16)));

function colorBytes(color) {
  const c = new Color(color ?? '#f2f5f7');
  const toSrgb = (v) => (v <= 0.0031308 ? v * 12.92 : 1.055 * Math.pow(v, 1 / 2.4) - 0.055);
  return [
    Math.round(clamp01(toSrgb(c.r)) * 255),
    Math.round(clamp01(toSrgb(c.g)) * 255),
    Math.round(clamp01(toSrgb(c.b)) * 255),
  ];
}

// Raster canvas helper with top-down Y (flipped cleanly to DataTexture bottom-up on write).
class PixelCanvas {
  constructor(width, height) {
    this.width = width;
    this.height = height;
    this.data = new Uint8Array(width * height * 4);
  }

  plot(x, y, rgb, alpha = 255) {
    const ix = Math.floor(x);
    const iy = Math.floor(y);
    if (ix < 0 || ix >= this.width || iy < 0 || iy >= this.height) return;
    // DataTexture row 0 is bottom (v=0); flip Y so text reads upright.
    const ty = this.height - 1 - iy;
    const o = (ty * this.width + ix) * 4;
    if (alpha >= 255) {
      this.data[o] = rgb[0];
      this.data[o + 1] = rgb[1];
      this.data[o + 2] = rgb[2];
      this.data[o + 3] = 255;
    } else if (alpha > 0) {
      const a = alpha / 255;
      const dstA = this.data[o + 3] / 255;
      const outA = a + dstA * (1 - a);
      if (outA > 0) {
        this.data[o] = Math.round((rgb[0] * a + this.data[o] * dstA * (1 - a)) / outA);
        this.data[o + 1] = Math.round((rgb[1] * a + this.data[o + 1] * dstA * (1 - a)) / outA);
        this.data[o + 2] = Math.round((rgb[2] * a + this.data[o + 2] * dstA * (1 - a)) / outA);
        this.data[o + 3] = Math.round(outA * 255);
      }
    }
  }

  rect(x, y, w, h, rgb, alpha = 255) {
    const x0 = Math.max(0, Math.floor(x));
    const y0 = Math.max(0, Math.floor(y));
    const x1 = Math.min(this.width, Math.ceil(x + w));
    const y1 = Math.min(this.height, Math.ceil(y + h));
    for (let py = y0; py < y1; py++) {
      for (let px = x0; px < x1; px++) {
        this.plot(px, py, rgb, alpha);
      }
    }
  }

  frame(x, y, w, h, thickness, rgb, alpha = 255) {
    this.rect(x, y, w, thickness, rgb, alpha);
    this.rect(x, y + h - thickness, w, thickness, rgb, alpha);
    this.rect(x, y, thickness, h, rgb, alpha);
    this.rect(x + w - thickness, y, thickness, h, rgb, alpha);
  }

  text(str, x, y, { scale = 4, letterSpacing = 1, color = '#f4f7fa', bold = true, alpha = 255 } = {}) {
    const rgb = Array.isArray(color) ? color : colorBytes(color);
    const upper = String(str ?? '').toUpperCase();
    const step = (5 + letterSpacing) * scale;
    let cx = x;
    for (let i = 0; i < upper.length; i++) {
      const idx = ALPHABET.indexOf(upper[i]);
      const cols = COLUMNS[idx >= 0 ? idx : ALPHABET.indexOf('?')];
      for (let c = 0; c < 5; c++) {
        const bits = cols[c];
        for (let r = 0; r < 7; r++) {
          if (bits & (1 << r)) {
            this.rect(cx + c * scale, y + r * scale, bold ? scale + 1 : scale, scale, rgb, alpha);
          }
        }
      }
      cx += step;
    }
    return cx - x;
  }

  applyWeathering({ wear = 0.35, rust = 0.2, seed = 701 } = {}) {
    const s = normalizeSeed(seed);
    const wearAmt = clamp01(wear);
    const rustAmt = clamp01(rust);
    if (wearAmt <= 0.001 && rustAmt <= 0.001) return;
    for (let y = 0; y < this.height; y++) {
      const v = y / this.height;
      for (let x = 0; x < this.width; x++) {
        const o = (y * this.width + x) * 4;
        const a = this.data[o + 3];
        if (a === 0) continue;
        const u = x / this.width;
        const chipNoise = tileFbm2D(u, v, 10, 6, 3, s + 13);
        const scratch = tileFbm2D(u, v, 4, 24, 2, s + 89);
        const erode = smoothRange(0.92 - wearAmt * 0.42, 0.99 - wearAmt * 0.28, chipNoise * 0.65 + scratch * 0.35);
        const nextAlpha = Math.round(a * (1 - erode * 0.85));
        this.data[o + 3] = nextAlpha;
        if (nextAlpha > 0 && rustAmt > 0.02) {
          const stain = smoothRange(0.68 - rustAmt * 0.25, 0.88, chipNoise) * rustAmt * 0.55;
          if (stain > 0.01) {
            this.data[o] = Math.round(this.data[o] * (1 - stain) + 128 * stain);
            this.data[o + 1] = Math.round(this.data[o + 1] * (1 - stain) + 56 * stain);
            this.data[o + 2] = Math.round(this.data[o + 2] * (1 - stain) + 26 * stain);
          }
        }
      }
    }
  }
}

function buildDecalTexture(canvas) {
  const tex = new DataTexture(canvas.data, canvas.width, canvas.height);
  tex.colorSpace = SRGBColorSpace;
  tex.wrapS = ClampToEdgeWrapping;
  tex.wrapT = ClampToEdgeWrapping;
  tex.generateMipmaps = true;
  tex.minFilter = LinearMipmapLinearFilter;
  tex.magFilter = LinearFilter;
  tex.needsUpdate = true;
  return tex;
}

function paintSideStencil(canvas, ox, oy, w, h, {
  logo = 'TIDE SHIPPING',
  serial = 'TIDU 482915',
  isoCode = '45G1',
  color = '#f2f5f8',
  accentColor = '#e8a23b',
  wear = 0.35,
  rust = 0.2,
  seed = 701,
} = {}) {
  const fg = colorBytes(color);
  const accent = colorBytes(accentColor);

  // Subtle emblem chevron / maritime stripe on left
  const padX = Math.round(w * 0.03);
  const barH = Math.max(2, Math.round(h * 0.055));
  const emblemX = ox + padX;
  const emblemW = Math.round(w * 0.052);
  canvas.rect(emblemX, oy + Math.round(h * 0.22), emblemW, Math.round(h * 0.54), accent, 240);
  canvas.rect(emblemX + emblemW + Math.max(3, Math.round(w * 0.012)), oy + Math.round(h * 0.22), Math.max(2, Math.round(w * 0.014)), Math.round(h * 0.54), fg, 235);

  // Main shipping company stencil logo — dynamically fitted within [0.13*w .. 0.65*w]
  const logoStr = String(logo || '').trim();
  if (logoStr) {
    const logoX = ox + Math.round(w * 0.13);
    const maxLogoW = Math.round(w * 0.51);
    const scaleByWidth = Math.floor(maxLogoW / Math.max(1, logoStr.length * 6));
    const scaleByHeight = Math.floor((h * 0.42) / 7);
    const scale = Math.max(1, Math.min(scaleByWidth, scaleByHeight));
    const logoY = oy + Math.round(h * 0.26);
    const drawnW = canvas.text(logoStr, logoX, logoY, {
      scale,
      color: fg,
      bold: scale >= 2,
    });
    // Crisp maritime underline stripe matched to actual text width
    canvas.rect(logoX, logoY + scale * 8 + Math.max(2, Math.round(h * 0.03)), Math.min(maxLogoW, drawnW), barH, accent, 228);
  }

  // Right-side ISO owner/serial code block — dynamically fitted within [0.68*w .. 0.97*w]
  const serialStr = String(serial || '').trim();
  if (serialStr) {
    const boxX = ox + Math.round(w * 0.675);
    const boxW = Math.round(w * 0.295);
    const innerPad = Math.max(4, Math.round(w * 0.014));
    const availW = boxW - innerPad * 2;
    const sScaleByW = Math.floor(availW / Math.max(1, serialStr.length * 6));
    const sScaleByH = Math.floor((h * 0.22) / 7);
    const sScale = Math.max(1, Math.min(sScaleByW, sScaleByH));
    const boxY = oy + Math.round(h * 0.18);
    const lineGap = Math.max(3, sScale * 3);
    const boxH = innerPad * 2 + sScale * 14 + lineGap;
    const border = Math.max(1, Math.round(h / 56));
    canvas.frame(boxX, boxY, boxW, boxH, border, fg, 215);
    canvas.text(serialStr, boxX + innerPad, boxY + innerPad, {
      scale: sScale,
      color: fg,
      bold: sScale >= 2,
    });
    canvas.text(isoCode, boxX + innerPad, boxY + innerPad + sScale * 7 + lineGap, {
      scale: sScale,
      color: fg,
      bold: false,
    });
  }

  // Weathering applied across the painted canvas
  if (ox === 0 && oy === 0 && w === canvas.width && h === canvas.height) {
    canvas.applyWeathering({ wear, rust, seed });
  }
}

export function createSideDecalMaterial(options = {}) {
  const {
    logo = 'TIDE SHIPPING',
    serial = 'TIDU 482915',
    isoCode = '45G1',
    color = '#f2f5f8',
    accentColor = '#e8a23b',
    wear = 0.35,
    rust = 0.2,
    seed = 701,
    width = 512,
    height = 128,
    cache = defaultForgeCache,
  } = options;

  const recipe = {
    kind: 'side-decal',
    logo,
    serial,
    isoCode,
    color,
    accentColor,
    wear,
    rust,
    seed,
    width,
    height,
  };

  const create = () => {
    const canvas = new PixelCanvas(width, height);
    paintSideStencil(canvas, 0, 0, width, height, {
      logo,
      serial,
      isoCode,
      color,
      accentColor,
      wear,
      rust,
      seed,
    });
    const map = buildDecalTexture(canvas);
    const material = new MeshStandardMaterial({
      color: 0xffffff,
      map,
      transparent: false,
      alphaTest: 0.22,
      roughness: 0.62,
      metalness: 0.08,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -2,
    });
    material.userData.forge = {
      preset: 'side-decal',
      recipe,
      textureBytes: canvas.data.byteLength,
      textures: [map],
    };
    return {
      material,
      map,
      dispose() {
        map.dispose();
        material.dispose();
      },
    };
  };

  if (!cache) {
    const built = create();
    built.material.userData.forge.dispose = built.dispose;
    return built.material;
  }

  const lease = cache.acquire('material', recipe, create, {
    bytes: width * height * 4,
    recipe,
  });
  const mat = lease.value.material;
  if (!mat.userData.forge.leases) mat.userData.forge.leases = [];
  mat.userData.forge.leases.push(lease);
  mat.userData.forge.release = () => {
    if (mat.userData.forge.leases.length) mat.userData.forge.leases.pop().release();
  };
  mat.userData.forge.cached = lease.cached;
  return mat;
}

export function createDoorSpecsDecalMaterial(options = {}) {
  const {
    serial = 'TIDU 482915',
    isoCode = '45G1',
    maxGross = '30,480 KG',
    tare = '3,750 KG',
    color = '#f0f4f7',
    warningColor = '#e9b936',
    wear = 0.3,
    rust = 0.2,
    seed = 709,
    width = 256,
    height = 256,
    cache = defaultForgeCache,
  } = options;

  const recipe = {
    kind: 'door-specs-decal',
    serial,
    isoCode,
    maxGross,
    tare,
    color,
    warningColor,
    wear,
    rust,
    seed,
    width,
    height,
  };

  const create = () => {
    const canvas = new PixelCanvas(width, height);
    const fg = colorBytes(color);
    const warn = colorBytes(warningColor);
    const dark = [22, 24, 28];

    // ISO code & serial number
    canvas.text(serial, 14, 18, { scale: 3, color: fg, bold: true });
    canvas.text(isoCode, 14, 48, { scale: 3, color: fg, bold: false });
    canvas.rect(14, 78, width - 28, 3, fg, 210);

    // Weight table
    canvas.text('MAX.GR ' + maxGross, 14, 92, { scale: 2, color: fg, bold: false });
    canvas.text('TARE   ' + tare, 14, 116, { scale: 2, color: fg, bold: false });
    canvas.text('CU.CAP 67.7 M3', 14, 140, { scale: 2, color: fg, bold: false });

    // High-visibility caution bar near bottom
    canvas.rect(14, 178, width - 28, 28, warn, 240);
    for (let sx = 14; sx < width - 24; sx += 24) {
      canvas.rect(sx, 178, 10, 28, dark, 235);
    }
    canvas.frame(14, 178, width - 28, 28, 2, dark, 245);

    canvas.applyWeathering({ wear, rust, seed });
    const map = buildDecalTexture(canvas);
    const material = new MeshStandardMaterial({
      color: 0xffffff,
      map,
      transparent: false,
      alphaTest: 0.22,
      roughness: 0.65,
      metalness: 0.08,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -2,
    });
    material.userData.forge = {
      preset: 'door-specs-decal',
      recipe,
      textureBytes: canvas.data.byteLength,
      textures: [map],
    };
    return {
      material,
      map,
      dispose() {
        map.dispose();
        material.dispose();
      },
    };
  };

  if (!cache) {
    const built = create();
    built.material.userData.forge.dispose = built.dispose;
    return built.material;
  }

  const lease = cache.acquire('material', recipe, create, {
    bytes: width * height * 4,
    recipe,
  });
  const mat = lease.value.material;
  if (!mat.userData.forge.leases) mat.userData.forge.leases = [];
  mat.userData.forge.leases.push(lease);
  mat.userData.forge.release = () => {
    if (mat.userData.forge.leases.length) mat.userData.forge.leases.pop().release();
  };
  mat.userData.forge.cached = lease.cached;
  return mat;
}

/**
 * Shared DecalAtlas packing multiple stencil variants into ONE RGBA8 DataTexture
 * so instanced yards reuse a single GPU texture across hundreds/thousands of assets.
 */
export class DecalAtlas {
  #texture;
  #material;
  #entries;
  #disposed = false;

  constructor({
    entries = [],
    tileWidth = 256,
    tileHeight = 64,
    columns = 2,
    wear = 0.35,
    rust = 0.2,
    seed = 777,
  } = {}) {
    if (!entries.length) throw RangeError('DecalAtlas requires at least one entry');
    const cols = Math.max(1, Math.round(columns));
    const rows = Math.ceil(entries.length / cols);
    const width = cols * tileWidth;
    const height = rows * tileHeight;
    const canvas = new PixelCanvas(width, height);
    this.#entries = entries.map((entry, idx) => {
      const col = idx % cols;
      const row = Math.floor(idx / cols);
      const ox = col * tileWidth;
      const oy = row * tileHeight;
      paintSideStencil(canvas, ox, oy, tileWidth, tileHeight, entry);
      // Remember DataTexture flips Y (row 0 in canvas is top -> v near 1).
      const u0 = ox / width;
      const u1 = (ox + tileWidth) / width;
      const v1 = 1 - oy / height;
      const v0 = 1 - (oy + tileHeight) / height;
      return { ...entry, index: idx, uvRect: [u0, v0, u1, v1] };
    });
    canvas.applyWeathering({ wear, rust, seed });
    this.#texture = buildDecalTexture(canvas);
    this.#material = new MeshStandardMaterial({
      color: 0xffffff,
      map: this.#texture,
      transparent: false,
      alphaTest: 0.22,
      roughness: 0.62,
      metalness: 0.08,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -2,
    });
    this.textureBytes = canvas.data.byteLength;
    this.width = width;
    this.height = height;
  }

  get texture() {
    return this.#texture;
  }

  get material() {
    return this.#material;
  }

  get count() {
    return this.#entries.length;
  }

  uvRect(index) {
    return this.#entries[index % this.#entries.length].uvRect;
  }

  dispose() {
    if (this.#disposed) return;
    this.#disposed = true;
    this.#texture.dispose();
    this.#material.dispose();
  }
}

export const Decals = Object.freeze({
  sideStencil: createSideDecalMaterial,
  doorSpecs: createDoorSpecsDecalMaterial,
  atlas(options) {
    return new DecalAtlas(options);
  },
});
