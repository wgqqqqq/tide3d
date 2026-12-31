import * as T from '@tide3d/three';

// The port authority stencil is baked at startup so native and Web share the same lettering.
const font: Record<string, number[]> = {
  T: [31, 4, 4, 4, 4, 4, 4],
  I: [31, 4, 4, 4, 4, 4, 31],
  D: [30, 17, 17, 17, 17, 17, 30],
  E: [31, 16, 16, 30, 16, 16, 31],
  C: [15, 16, 16, 16, 16, 16, 15],
  Y: [17, 17, 10, 4, 4, 4, 4],
  P: [30, 17, 17, 30, 16, 16, 16],
  R: [30, 17, 17, 30, 20, 18, 17],
  O: [14, 17, 17, 17, 17, 17, 14],
  '0': [14, 17, 19, 21, 25, 17, 14],
  '7': [31, 1, 2, 4, 8, 8, 8],
  '-': [0, 0, 0, 31, 0, 0, 0],
};
export function stencil(word: string, ink: number, base: number) {
  const w = 6 * word.length + 3,
    h = 11,
    bytes = new Uint8Array(w * h * 4);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const i = x - 2,
        bit = font[word[Math.floor(i / 6)]]?.[8 - y] ?? 0;
      const c = bit & (32 >> ((i % 6) + 1)) ? ink : base;
      bytes.set([c >> 16, (c >> 8) & 255, c & 255, 255], (x + w * y) * 4);
    }
  const tex = new T.DataTexture(bytes, w, h);
  tex.colorSpace = T.SRGBColorSpace;
  tex.magFilter = T.NearestFilter;
  tex.minFilter = T.LinearFilter;
  tex.needsUpdate = true;
  return new T.MeshBasicMaterial({ map: tex });
}
export function contact() {
  const size = 64,
    b = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y++)
    for (let x = 0; x < size; x++) {
      const dx = (x - 31.5) / 23,
        dz = (y - 31.5) / 23;
      b[(x + y * size) * 4 + 3] = 230 * Math.exp(-(dx ** 6 + dz ** 6));
    }
  const tex = new T.DataTexture(b, size, size);
  tex.magFilter = tex.minFilter = T.LinearFilter;
  tex.needsUpdate = true;
  const shadow = new T.Mesh(
    new T.PlaneGeometry(3.3, 6.35),
    new T.MeshBasicMaterial({ map: tex, transparent: true, depthWrite: false }),
  );
  shadow.name = 'contact-shadow';
  shadow.rotation.x = -Math.PI / 2;
  shadow.position.y = 0.042;
  return shadow;
}
