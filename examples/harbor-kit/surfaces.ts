import * as T from '@tide3d/three';

// Tileable relief and weathering. All maps use the same height field, so specular
// breakup follows wheel ruts, individual stones and large patches of pooled water.
function tile(data: Uint8Array, n: number, x = 1, y = 1) {
  const tex = new T.DataTexture(data, n, n);
  tex.wrapS = tex.wrapT = T.RepeatWrapping;
  tex.generateMipmaps = false;
  tex.minFilter = T.LinearFilter;
  tex.magFilter = T.LinearFilter;
  tex.repeat.set(x, y);
  tex.needsUpdate = true;
  return tex;
}
function hash(i: number) {
  i = Math.imul(i ^ (i >>> 16), 0x45d9f3b);
  i = Math.imul(i ^ (i >>> 16), 0x45d9f3b);
  return ((i ^ (i >>> 16)) >>> 0) / 4294967296;
}
function value(x: number, y: number, w: number, h = w) {
  const i = Math.floor(x),
    j = Math.floor(y),
    u = x - i,
    v = y - j;
  const f = u * u * (3 - 2 * u),
    g = v * v * (3 - 2 * v);
  const k = (a: number, b: number) => hash((a & (w - 1)) + 317 * (b & (h - 1)) + 503);
  return (
    ((1 - f) * k(i, j) + f * k(i + 1, j)) * (1 - g) +
    ((1 - f) * k(i, j + 1) + f * k(i + 1, j + 1)) * g
  );
}
export function pavement(repeatX = 2, repeatY = 84) {
  const n = 512,
    N = n * n,
    b = new Uint8Array(N * 4),
    normal = b.slice(),
    rough = b.slice(),
    heights = new Float32Array(N);
  for (let i = 0; i < N; i++) {
    const x = i % n,
      y = i >> 9,
      u = x / n,
      v = y / n;
    const grit = hash(i + 20);
    const a =
      value(u * 4, v * 4, 4) * 0.46 +
      value(u * 16, v * 8, 16, 8) * 0.29 +
      value(u * 32, v * 32, 32) * 0.15 +
      value(u * 128, v * 128, 128) * 0.1;
    const rut = (Math.cos((u * 4 + 0.006 * Math.sin(v * 6.283)) * Math.PI * 2) + 1) / 2;
    const wet = Math.min(1, Math.max(0, (a - 0.428) * 9 + rut * 0.22));
    const t = (0.5 - grit) * 20 + 60 - 28 * wet - 7 * rut + hash(y) * 3;
    heights[i] = (grit - 0.5) * (0.57 - wet * 0.42) + 0.24 * a;
    b.set([t, t + 1, t + 3, 255], i * 4);
    rough.set([255, 186 - 94 * wet + 19 * grit, 55 + wet * 64, 255], i * 4);
  }
  for (let i = 0; i < N; i++) {
    const x = i % n,
      y = i >> 9;
    const dx = heights[i] - heights[((x + 1) % n) + y * n],
      dy = heights[i] - heights[x + ((y + 1) % n) * n];
    normal.set([128 + 118 * dx, 128 + 118 * dy, 255, 255], i * 4);
  }
  const map = tile(b, n, repeatX, repeatY),
    orm = tile(rough, n, repeatX, repeatY);
  map.colorSpace = T.SRGBColorSpace;
  return new T.MeshStandardMaterial({
    map,
    normalMap: tile(normal, n, repeatX, repeatY),
    normalScale: new T.Vector2(0.37, 0.37),
    roughnessMap: orm,
    metalnessMap: orm,
    metalness: 0.69,
    roughness: 0.93,
  });
}
export function weathering() {
  const n = 256,
    b = new Uint8Array(n * n * 4);
  for (let i = 0; i < n * n; i++) {
    const u = (i % n) / n,
      v = Math.floor(i / n) / n;
    const edge = Math.min(u, v, 1 - u, 1 - v);
    const r = value(u * 32, v * 4, 32, 4),
      streak = value(u * 128, v * 4, 128, 4);
    const rust = (edge < 0.053 && r > 0.45) || (v < 0.35 && r > 0.72 && streak > 0.64);
    const t = 135 + 41 * streak + 24 * hash(i) + 50 * r - 46 * Math.exp(-edge * 20);
    b.set(rust ? [t * 0.78, t * 0.55, t * 0.43, 255] : [t, t, t, 255], 4 * i);
  }
  const tex = tile(b, n);
  tex.colorSpace = T.SRGBColorSpace;
  return tex;
}

// A soft, broken fan of water behind each rear tyre. Its width and depth grow
// with wheel speed, and the texture follows distance, so pausing stops the spray.
export function spray(scene: T.Scene) {
  const n = 96,
    bytes = new Uint8Array(4 * n * n);
  for (let i = 0; i < n * n; i++) {
    const u = (i % n) / n,
      v = Math.floor(i / n) / n;
    const r = ((u - 0.5) ** 2 + (v - 0.5) ** 2) * 4;
    const alpha = Math.max(0, 1 - r) ** 2 * (0.42 * hash(i) + 0.58 * value(u * 9, v * 9, 16));
    bytes.set([213, 229, 245, alpha * 255], 4 * i);
  }
  const tex = tile(bytes, n);
  const parts = Array.from({ length: 14 }, (_, i) => {
    const m = new T.MeshBasicMaterial({
      map: tex,
      transparent: true,
      depthWrite: false,
      side: T.DoubleSide,
    });
    const quad = new T.Mesh(new T.PlaneGeometry(1, 1), m);
    scene.add(quad);
    return { quad, m, side: i % 2 ? 1 : -1, start: hash(i + 455), spread: hash(i + 4562) };
  });
  return (x: number, d: number, speed: number, yaw: number, quality: boolean) => {
    const v = Math.max(0, (speed - 6) / 29);
    for (const { quad, m, side, start, spread } of parts) {
      quad.visible = quality && v > 0;
      if (!quad.visible) continue;
      const t = (start + d * 0.19) % 1;
      const dist = 1.62 + t * 3.24 * v;
      quad.position.set(
        x + side * (0.9 + t * spread * 0.73) - yaw * dist,
        0.095 + t * (0.15 + 0.15 * spread),
        -d + dist,
      );
      quad.rotation.set(-0.68, 0, (spread - 0.5) * 0.27);
      quad.scale.set(0.38 + 1.13 * t, 0.23 + 1.21 * t, 1);
      m.opacity = v * 0.151 * Math.sin(t * Math.PI);
    }
  };
}
