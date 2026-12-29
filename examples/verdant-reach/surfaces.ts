import * as T from '@tide3d/three';

export const tau = Math.PI * 2;
export function random(seed: number) {
  return () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296;
}

// Periodic octaves with different grain directions for rock and bark. Keep
// colour in sRGB, height derivatives and roughness in linear UV space.
function weathered(bark: boolean) {
  const n = 128,
    random01 = random(bark ? 1802 : 547);
  const h = new Float32Array(n * n);
  const pigment = new Uint8Array(n * n * 4),
    rough = new Uint8Array(pigment.length),
    normals = new Uint8Array(pigment.length);
  for (let octave = 0; octave < 6; octave++) {
    const columns = 4 << octave,
      rows = bark ? Math.max(2, columns >> 3) : columns;
    const value = Float32Array.from({ length: rows * columns }, random01);
    const at = (x: number, y: number) => value[(y % rows) * columns + (x % columns)];
    for (let y = 0; y < n; y++)
      for (let x = 0; x < n; x++) {
        const u = (columns * x) / n,
          v = (rows * y) / n,
          i = Math.floor(u),
          j = Math.floor(v);
        const a = u - i,
          b = v - j;
        const sample =
          (1 - b) * ((1 - a) * at(i, j) + a * at(i + 1, j)) +
          b * ((1 - a) * at(i, j + 1) + a * at(i + 1, j + 1));
        h[y * n + x] += (sample - 0.5) * Math.pow(0.67, octave);
      }
  }
  const heights = (x: number, y: number) => h[((y + n) % n) * n + ((x + n) % n)];
  const byte = (x: number) => Math.min(255, Math.max(0, x));
  for (let y = 0; y < n; y++)
    for (let x = 0; x < n; x++) {
      const i = (x + y * n) * 4,
        a = heights(x, y);
      const lichen = bark ? 0 : Math.min(1, Math.max(0, (a - 0.08) * 6));
      const vein = bark ? Math.cos((64 * Math.PI * x) / n + a * 4) : 0;
      const t = byte(177 + 77 * a + 16 * vein + 27 * random01());
      pigment.set(
        [t * (1 - lichen * 0.36), t * (1 - lichen * 0.16), t * (1 - lichen * 0.62), 255],
        i,
      );
      rough.set([255, byte(212 + 52 * a + 28 * random01()), 0, 255], i);
      const dx = (heights(x - 1, y) - heights(x + 1, y)) * 1.3 + 0.25 * vein;
      const dy = (heights(x, y - 1) - heights(x, y + 1)) * 1.3;
      const norm = 127 / Math.hypot(dx, dy, 1);
      normals.set([128 + dx * norm, 128 + dy * norm, 128 + norm, 255], i);
    }
  const tile = (pixels: Uint8Array) => {
    const image = new T.DataTexture(pixels, n, n);
    image.wrapS = image.wrapT = T.RepeatWrapping;
    image.minFilter = image.magFilter = T.LinearFilter;
    image.needsUpdate = true;
    return image;
  };
  const map = tile(pigment);
  map.colorSpace = T.SRGBColorSpace;
  return new T.MeshStandardMaterial({ map, roughnessMap: tile(rough), normalMap: tile(normals) });
}

export function materials() {
  return {
    stone: weathered(false),
    bark: weathered(true),
    leaves: new T.MeshStandardMaterial({ roughness: 0.86, side: T.DoubleSide }),
    bronze: new T.MeshStandardMaterial({ color: 0xe6a953, roughness: 0.26, metalness: 0.83 }),
    gold: new T.MeshStandardMaterial({ color: 0xffba49, emissive: 0xff9031, emissiveIntensity: 3 }),
    jade: new T.MeshStandardMaterial({
      color: 0x53ffd9,
      emissive: 0x17e2b4,
      emissiveIntensity: 1.74,
    }),
    boulder: new T.DodecahedronGeometry(1, 0),
    trunk: new T.CylinderGeometry(0.66, 1, 1, 8),
  };
}
export type Materials = ReturnType<typeof materials>;

// Buffer the transforms once at generation time. A chunk owns its batches,
// while geometry, textures and materials are shared by the streamed forest.
export class Batch {
  private transforms: T.Matrix4[] = [];
  private tints: T.Color[] = [];
  private temp = new T.Object3D();
  constructor(
    private geometry: T.BufferGeometry,
    private material: T.Material,
    private casts = true,
  ) {}
  add(
    color: number,
    x: number,
    y: number,
    z: number,
    w: number,
    h: number,
    d: number,
    rx = 0,
    ry = 0,
    rz = 0,
  ) {
    this.temp.position.set(x, y, z);
    this.temp.scale.set(w, h, d);
    this.temp.rotation.set(rx, ry, rz, 'YXZ');
    this.temp.updateMatrix();
    this.transforms.push(this.temp.matrix.clone());
    this.tints.push(new T.Color(color));
  }
  attach(group: T.Object3D) {
    const size = this.transforms.length;
    if (!size) return;
    const mesh = new T.InstancedMesh(this.geometry, this.material, size);
    this.transforms.forEach((m, i) => {
      mesh.setMatrixAt(i, m);
      mesh.setColorAt(i, this.tints[i]);
    });
    mesh.instanceMatrix.needsUpdate = mesh.instanceColor!.needsUpdate = true;
    mesh.castShadow = this.casts;
    mesh.receiveShadow = true;
    group.add(mesh);
  }
}
