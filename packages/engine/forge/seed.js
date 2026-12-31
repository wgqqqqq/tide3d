// Deterministic PRNG, canonical parameter hashing, and seamless tileable 2D noise.
// Pure typed-array math with zero DOM or host-specific dependencies.

export function hashString(input) {
  let h = 0x811c9dc5;
  const s = String(input);
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

export function normalizeSeed(seed = 1) {
  if (typeof seed === 'string') return hashString(seed);
  if (typeof seed === 'number' && Number.isFinite(seed)) return (Math.floor(seed) >>> 0);
  throw TypeError('Expected a finite numeric or string seed');
}

export function canonicalize(value) {
  if (value === null || value === undefined) return null;
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) return String(value);
    // Avoid -0 and floating noise in cache keys.
    return Math.round(value * 1e6) / 1e6;
  }
  if (typeof value === 'boolean' || typeof value === 'string') return value;
  if (ArrayBuffer.isView(value)) return Array.from(value, canonicalize);
  if (Array.isArray(value)) return value.map(canonicalize);
  if (typeof value === 'object') {
    const out = {};
    for (const key of Object.keys(value).sort()) {
      const v = value[key];
      if (v !== undefined && typeof v !== 'function') out[key] = canonicalize(v);
    }
    return out;
  }
  return String(value);
}

export function hashParams(value) {
  const json = JSON.stringify(canonicalize(value));
  const h1 = hashString(json);
  const h2 = hashString('forge:' + json.length + ':' + json);
  return h1.toString(16).padStart(8, '0') + h2.toString(16).padStart(8, '0');
}

export function createRng(seed = 1) {
  let state = normalizeSeed(seed) || 0x9e3779b9;
  const next = () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  next.seed = state;
  next.range = (min, max) => min + (max - min) * next();
  next.int = (min, max) => Math.floor(min + (max - min + 1) * next());
  next.chance = (p) => next() < p;
  next.pick = (items) => items[Math.floor(next() * items.length)];
  next.fork = (salt) => createRng((state ^ hashString(salt)) >>> 0);
  return next;
}

// Fast 2D integer hash returning [0, 1).
export function hash2i(x, y, seed) {
  let h = (Math.imul(x | 0, 374761393) + Math.imul(y | 0, 668265263) + Math.imul(seed | 0, 2246822519)) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) * 2.3283064365386963e-10;
}

// Seamless tileable 2D value noise in [0, 1].
export function tileValueNoise2D(u, v, periodX, periodY, seed) {
  const px = periodX > 1 ? periodX | 0 : 1;
  const py = periodY > 1 ? periodY | 0 : 1;
  const fx = u * px;
  const fy = v * py;
  const x0 = fx | 0;
  const y0 = fy | 0;
  const rx = fx - x0;
  const ry = fy - y0;
  const tx = rx * rx * (3 - 2 * rx);
  const ty = ry * ry * (3 - 2 * ry);
  let ix0 = x0 % px;
  if (ix0 < 0) ix0 += px;
  let iy0 = y0 % py;
  if (iy0 < 0) iy0 += py;
  const ix1 = ix0 + 1 < px ? ix0 + 1 : 0;
  const iy1 = iy0 + 1 < py ? iy0 + 1 : 0;
  const v00 = hash2i(ix0, iy0, seed);
  const v10 = hash2i(ix1, iy0, seed);
  const v01 = hash2i(ix0, iy1, seed);
  const v11 = hash2i(ix1, iy1, seed);
  const a = v00 + (v10 - v00) * tx;
  const b = v01 + (v11 - v01) * tx;
  return a + (b - a) * ty;
}

// Seamless tileable fractional Brownian motion in [0, 1].
export function tileFbm2D(u, v, baseFreqX, baseFreqY, octaves, seed, gain = 0.5) {
  let sum = 0;
  let amp = 1;
  let norm = 0;
  let fx = baseFreqX > 1 ? baseFreqX | 0 : 1;
  let fy = baseFreqY > 1 ? baseFreqY | 0 : 1;
  for (let o = 0; o < octaves; o++) {
    sum += amp * tileValueNoise2D(u, v, fx, fy, (seed + Math.imul(o, 1013904223)) >>> 0);
    norm += amp;
    amp *= gain;
    fx <<= 1;
    fy <<= 1;
  }
  return norm > 0 ? sum / norm : 0;
}

// Seamless tileable ridged noise (good for rust flakes, cracks, scratches) in [0, 1].
export function tileRidged2D(u, v, baseFreqX, baseFreqY, octaves, seed) {
  let sum = 0;
  let amp = 1;
  let norm = 0;
  let fx = baseFreqX > 1 ? baseFreqX | 0 : 1;
  let fy = baseFreqY > 1 ? baseFreqY | 0 : 1;
  for (let o = 0; o < octaves; o++) {
    const n = tileValueNoise2D(u, v, fx, fy, (seed + Math.imul(o, 1664525)) >>> 0);
    const r = 1 - Math.abs(n * 2 - 1);
    sum += amp * r * r;
    norm += amp;
    amp *= 0.5;
    fx <<= 1;
    fy <<= 1;
  }
  return norm > 0 ? sum / norm : 0;
}

// Seamless tileable 2D cellular distance (Worley F1) in [0, 1].
export function tileWorley2D(u, v, cellsX, cellsY, seed) {
  const cx = cellsX > 1 ? cellsX | 0 : 1;
  const cy = cellsY > 1 ? cellsY | 0 : 1;
  const fx = u * cx;
  const fy = v * cy;
  const ix = Math.floor(fx);
  const iy = Math.floor(fy);
  const seed2 = (seed ^ 0x5bd1e995) >>> 0;
  let bestSq = 4;
  for (let dy = -1; dy <= 1; dy++) {
    let gy = (iy + dy) % cy;
    if (gy < 0) gy += cy;
    for (let dx = -1; dx <= 1; dx++) {
      let gx = (ix + dx) % cx;
      if (gx < 0) gx += cx;
      const ddx = ix + dx + hash2i(gx, gy, seed) - fx;
      const ddy = iy + dy + hash2i(gx, gy, seed2) - fy;
      const d2 = ddx * ddx + ddy * ddy;
      if (d2 < bestSq) bestSq = d2;
    }
  }
  const dist = Math.sqrt(bestSq);
  return dist < 1 ? dist : 1;
}

export function clamp01(x) {
  return x < 0 ? 0 : x > 1 ? 1 : x;
}

export function lerp(a, b, t) {
  return a + (b - a) * t;
}

export function smoothRange(edge0, edge1, x) {
  const t = clamp01((x - edge0) / (edge1 - edge0 || 1e-6));
  return t * t * (3 - 2 * t);
}
