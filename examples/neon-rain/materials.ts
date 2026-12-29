import * as T from '@tide3d/three';

export function seeded(seed: number) {
  return () => (seed = (Math.imul(1664525, seed) + 1013904223) >>> 0) / 4294967296;
}

function image(bytes: Uint8Array, w: number, h: number, srgb = true) {
  const t = new T.DataTexture(bytes, w, h);
  t.minFilter = t.magFilter = T.LinearFilter;
  if (srgb) t.colorSpace = T.SRGBColorSpace;
  t.needsUpdate = true;
  return t;
}

// One tile spans four metres. Rain dimples disturb the normal and the
// roughness of the surface independently of the moving reflection layer.
export function asphalt() {
  const n = 256,
    rnd = seeded(74),
    height = new Float32Array(n * n);
  const base = new Uint8Array(n * n * 4),
    orm = base.slice(),
    normal = base.slice();
  const idx = (x: number, y: number) => (y & 255) * n + (x & 255);
  for (let i = 0; i < n * n; i++) {
    const x = i % 256,
      y = i >>> 8;
    const pool =
      Math.sin(x * 0.098 + Math.sin(y * 0.147) * 2) +
      Math.sin(y * 0.0736 + Math.sin(x * 0.245)) +
      0.5 * Math.cos((x + y) * 0.319) +
      0.28 * Math.sin(x * 0.81 + y * 0.294) +
      0.25 * Math.sin((x + 2 * y) * 1.362) +
      0.58 * rnd() -
      0.14;
    const grit = rnd(),
      wet = pool > 0.3,
      line = (x % 64 === 0 || y % 128 === 0) && grit < 0.85;
    const light = (wet ? 25 : 39) + 31 * grit - (line ? 20 : 0);
    base.set([light, light + 5, light + 10, 255], 4 * i);
    height[i] = grit * (wet ? 0.09 : 0.51) - (line ? 0.31 : 0);
    orm.set([255, (wet ? 37 : 75) + grit * (wet ? 16 : 63), 64 + grit * 35, 255], 4 * i);
  }
  for (let i = 0; i < 65; i++) {
    const x = (rnd() * 256) | 0,
      y = (rnd() * 256) | 0,
      r = rnd() * 5 + 3;
    for (let a = -9; a <= 9; a++)
      for (let b = -9; b <= 9; b++) {
        const d = Math.sqrt(a * a + b * b);
        if (d < r) height[idx(x + a, y + b)] += 0.18 * Math.cos(3 * d) * (1 - d / r);
      }
  }
  for (let y = 0; y < n; y++)
    for (let x = 0; x < n; x++) {
      const dx = height[idx(x - 1, y)] - height[idx(x + 1, y)];
      const dy = height[idx(x, y - 1)] - height[idx(x, y + 1)];
      const s = 126 / Math.sqrt(1 + dx * dx + dy * dy);
      normal.set([128 + s * dx, 128 + s * dy, 128 + s, 255], 4 * idx(x, y));
    }
  const map = image(base, n, n),
    roughnessMap = image(orm, n, n, false),
    normalMap = image(normal, n, n, false);
  for (const t of [map, roughnessMap, normalMap]) {
    t.wrapS = t.wrapT = T.RepeatWrapping;
    t.repeat.set(2.5, 24);
  }
  return new T.MeshStandardMaterial({
    map,
    normalMap,
    normalScale: new T.Vector2(0.5, 0.5),
    roughnessMap,
    metalnessMap: roughnessMap,
    roughness: 1,
    metalness: 0.8,
  });
}

// Hand-drawn strokes on a 16×16 grid. No dependence on a host font rasterizer.
const glyphs: Record<string, number[][]> = {
  雨: [
    [1, 2, 15, 2],
    [8, 2, 8, 14],
    [2, 15, 2, 5, 14, 5, 14, 15, 12, 15],
    [4, 7, 6, 8.5],
    [10, 7, 12, 8.5],
    [4, 11, 6, 12.5],
    [10, 11, 12, 12.5],
  ],
  巷: [
    [1, 3, 15, 3],
    [5, 1, 5, 6],
    [11, 1, 11, 6],
    [1, 6, 15, 6],
    [6, 6, 1, 11],
    [10, 6, 15, 11],
    [5, 9, 11, 9, 11, 11.5, 5, 11.5],
    [5, 9, 5, 14, 12, 14, 13, 13],
  ],
  夜: [
    [7, 1, 9, 3],
    [1, 3.5, 15, 3.5],
    [6, 4, 1, 10],
    [4, 7, 4, 15],
    [10, 4, 6.5, 9],
    [9, 6, 14, 6, 12, 10, 9, 13, 6.5, 15],
    [10.5, 8, 11.5, 9],
    [8, 8, 10, 11, 15, 15],
  ],
  市: [
    [7, 1, 9, 3],
    [1, 4, 15, 4],
    [8, 4, 8, 15],
    [3, 13, 3, 7, 13, 7, 13, 13, 11, 13],
  ],
  月: [
    [1, 15, 4, 11, 4, 2, 13, 2, 13, 15, 10, 15],
    [4, 6, 13, 6],
    [4, 10, 13, 10],
  ],
  光: [
    [8, 1, 8, 7],
    [2, 2, 5, 5],
    [14, 2, 11, 5],
    [1, 7, 15, 7],
    [6, 7, 5, 12, 1, 15],
    [10, 7, 10, 14, 14, 14, 15, 11],
  ],
  北: [
    [6, 1, 6, 15],
    [1, 5, 6, 5],
    [1, 13, 6, 10],
    [10, 1, 10, 14, 14, 14, 15, 11],
    [10, 8, 15, 4],
  ],
  口: [[3, 14, 3, 2, 13, 2, 13, 14, 3, 14]],
  中: [
    [2, 10, 2, 4, 14, 4, 14, 10, 2, 10],
    [8, 1, 8, 15],
  ],
  心: [
    [3, 6, 1, 12],
    [6, 5, 6, 14, 11, 14, 12, 11],
    [7, 1, 10, 4],
    [12, 6, 15, 10],
  ],
};
export function neonBoard(copy: string, color: number) {
  const w = 96,
    h = w * copy.length,
    pixels = new Uint8Array(w * h * 4),
    ink = new Uint8Array(w * h);
  const c = [color >> 16, (color >> 8) & 255, color & 255];
  function stroke(x0: number, y0: number, x1: number, y1: number) {
    const ax = x1 - x0,
      ay = y1 - y0;
    for (
      let y = Math.max(0, Math.floor(Math.min(y0, y1) - 19));
      y < Math.min(h, Math.max(y0, y1) + 19);
      y++
    ) {
      for (
        let x = Math.max(0, Math.floor(Math.min(x0, x1) - 19));
        x < Math.min(w, Math.max(x0, x1) + 19);
        x++
      ) {
        const u = x - x0,
          v = y - y0,
          t = Math.max(0, Math.min(1, (ax * u + ay * v) / (ax * ax + ay * ay)));
        const d = Math.sqrt((u - t * ax) ** 2 + (v - t * ay) ** 2);
        const k = y * w + x;
        ink[k] = Math.max(
          ink[k],
          Math.max(0, Math.min(255, (4 - d) * 180)),
          190 / (1 + d * d * 0.05),
        );
      }
    }
  }
  for (let row = 0; row < copy.length; row++)
    for (const line of glyphs[copy[row]]) {
      for (let i = 2; i < line.length; i += 2)
        stroke(
          8 + line[i - 2] * 5,
          row * w + 8 + line[i - 1] * 5,
          8 + line[i] * 5,
          row * w + 8 + line[i + 1] * 5,
        );
    }
  for (let i = 0; i < w * h; i++) {
    const l = ink[i] / 255,
      bright = Math.max(0, l - 0.75) * 380,
      k = ((h - 1 - ((i / w) | 0)) * w + (i % w)) * 4;
    for (let j = 0; j < 3; j++)
      pixels[k + j] = Math.min(255, 10 + (0.12 + l * 1.6) * c[j] + bright);
    pixels[k + 3] = 255;
  }
  return new T.MeshBasicMaterial({ map: image(pixels, w, h), toneMapped: false });
}

export function glow() {
  const n = 64,
    rgba = new Uint8Array(n * n * 4);
  for (let i = 0; i < n * n; i++) {
    const x = ((i % n) - 31.5) / 32,
      y = (((i / n) | 0) - 31.5) / 32;
    const a = Math.max(0, 1 - Math.sqrt(x * x + y * y));
    rgba.set([255, 255, 255, a * a * a * 180], 4 * i);
  }
  return new T.MeshBasicMaterial({
    map: image(rgba, n, n),
    transparent: true,
    blending: T.AdditiveBlending,
    depthWrite: false,
    toneMapped: false,
  });
}
