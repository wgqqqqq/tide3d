import * as T from '@tide3d/three';

type Point = [number, number, number];

// Build the hard-edged ship once. Every panel shares either the painted steel
// material or the lamp material, including the corrugated container sides.
class Panels {
  private xyz: number[] = [];
  private rgb: number[] = [];
  private indices: number[] = [];

  face(color: number, points: Point[], gain = 1) {
    const start = this.xyz.length / 3;
    const c = new T.Color(color).multiplyScalar(gain);
    for (const p of points) {
      this.xyz.push(...p);
      this.rgb.push(c.r, c.g, c.b);
    }
    for (let i = 2; i < points.length; i++) this.indices.push(start, start + i - 1, start + i);
  }

  band(color: number, lower: Point[], upper: Point[], gain = 1) {
    for (let i = 0; i < lower.length; i++) {
      const j = (i + 1) % lower.length;
      this.face(color, [lower[i]!, lower[j]!, upper[j]!, upper[i]!], gain);
    }
  }

  box(color: number, x: number, y: number, z: number, w: number, h: number, d: number, gain = 1) {
    const ring = (v: number): Point[] => [
      [x - w / 2, v, z + d / 2],
      [x + w / 2, v, z + d / 2],
      [x + w / 2, v, z - d / 2],
      [x - w / 2, v, z - d / 2],
    ];
    const lo = ring(y - h / 2),
      hi = ring(y + h / 2);
    this.band(color, lo, hi, gain);
    this.face(color, hi, gain);
    this.face(color, lo.reverse(), gain);
  }

  geometry() {
    const g = new T.BufferGeometry();
    g.setAttribute('position', new T.Float32BufferAttribute(this.xyz, 3));
    g.setAttribute('color', new T.Float32BufferAttribute(this.rgb, 3));
    g.setIndex(this.indices);
    g.computeVertexNormals();
    return g;
  }
}

function freighter() {
  const hull = new Panels(),
    lights = new Panels();
  const navy = 0x1c3257,
    white = 0xeef5ff,
    gold = 0xffbf52;
  const deck = (y: number, w: number, l: number): Point[] => [
    [-w, y, l * 0.9],
    [w, y, l * 0.9],
    [w, y, -0.61],
    [0.75 * w, y, -1.06],
    [0, y, -l],
    [-0.75 * w, y, -1.06],
    [-w, y, -0.61],
  ];
  const keel = deck(0.001, 0.32, 1.16),
    stripe = deck(0.086, 0.37, 1.22),
    top = deck(0.265, 0.4, 1.3);
  hull.band(0xe24d2b, keel, stripe);
  hull.band(navy, stripe, top);
  hull.face(0x526588, top);
  hull.face(navy, keel.reverse());
  hull.band(gold, deck(0.24, 0.402, 1.3), deck(0.267, 0.402, 1.3));
  // Forward bollards, two tiers of cargo, a raised wheelhouse and a stack.
  hull.box(white, 0, 0.32, -0.998, 0.38, 0.11, 0.19);
  lights.box(0xffdc81, 0, 0.399, -1.04, 0.085, 0.06, 0.08, 3.5);
  const containers = [0x1cc2c7, 0xff6235, 0xf2b645, 0x2564ea, 0xff9c27, 0xbe334e];
  for (let i = 0; i < 6; i++) {
    const row = i % 3,
      z = row * 0.419 - 0.623,
      y = i < 3 ? 0.38 : 0.615;
    hull.box(containers[i]!, 0, y, z, 0.68, 0.228, 0.402);
    for (const side of [-1, 1]) {
      const x = side * 0.341;
      // Recessed vertical seams, one-sided to avoid interior faces.
      for (const rib of [-0.135, 0, 0.135]) {
        const a = z + rib,
          b = a + side * 0.017;
        hull.face(navy, [
          [x, y - 0.1, a],
          [x, y + 0.1, a],
          [x, y + 0.1, b],
          [x, y - 0.1, b],
        ]);
      }
    }
  }
  hull.box(white, 0, 0.474, 0.733, 0.625, 0.417, 0.478);
  hull.box(navy, 0, 0.751, 0.66, 0.708, 0.175, 0.391);
  lights.box(0xffbb54, 0, 0.756, 0.659, 0.71, 0.1, 0.395, 2.9);
  hull.box(white, 0, 0.866, 0.66, 0.769, 0.068, 0.431);
  hull.box(0xd44431, 0, 0.67, 1.0, 0.19, 0.34, 0.158);
  hull.box(navy, 0, 0.845, 1.0, 0.19, 0.057, 0.158);
  hull.box(navy, 0, 0.99, 0.62, 0.036, 0.21, 0.036);
  lights.box(0xff3441, 0, 1.122, 0.62, 0.065, 0.056, 0.065, 3.9);
  for (const side of [-1, 1]) {
    lights.box(side > 0 ? 0x0cffbd : 0xff2d39, 0.37 * side, 0.92, 0.51, 0.054, 0.051, 0.065, 3.4);
    lights.box(0x7ffaff, 0.21 * side, 0.178, 1.162, 0.139, 0.043, 0.025, 1.9);
  }
  return [hull.geometry(), lights.geometry()] as const;
}

/** The pose packet contains rigid transforms in three.js column-major order.
 * All counts are conservative sphere/frustum tests, before depth occlusion.
 * Each visible boat submits the same geometry, including in the reflection.
 */
export class Freighters {
  private readonly hull: T.InstancedMesh;
  private readonly lamps: T.InstancedMesh;
  private readonly clip = new T.Matrix4();
  private readonly frustum = new T.Frustum();
  private readonly colors = [0xfff2ec, 0xadf6ff, 0xffcc8b, 0xb4c3ff].map((c) => new T.Color(c));
  reflected = 0;
  submitted = 0;

  constructor(scene: T.Scene, capacity: number) {
    const [ship, lamps] = freighter();
    const n = Math.max(1, capacity);
    this.hull = new T.InstancedMesh(
      ship,
      new T.MeshStandardMaterial({
        vertexColors: true,
        metalness: 0.26,
        roughness: 0.46,
      }),
      n,
    );
    this.lamps = new T.InstancedMesh(lamps, new T.MeshBasicMaterial({ vertexColors: true }), n);
    this.hull.name = 'freighters';
    this.lamps.name = 'navigation lights';
    this.hull.instanceMatrix.setUsage(T.DynamicDrawUsage);
    this.lamps.instanceMatrix = this.hull.instanceMatrix;
    this.hull.instanceColor = new T.InstancedBufferAttribute(new Float32Array(n * 3), 3).setUsage(
      T.DynamicDrawUsage,
    );
    for (const batch of [this.hull, this.lamps]) {
      batch.frustumCulled = false;
      batch.count = 0;
      batch.visible = false;
      scene.add(batch);
    }
  }

  update(poses: Float32Array, camera: T.PerspectiveCamera): number {
    const { hull, lamps } = this;
    const matrices = hull.instanceMatrix,
      colors = hull.instanceColor!;
    if (poses.length % 16 || poses.length > matrices.array.length)
      throw RangeError('Invalid fleet matrix count');
    camera.updateMatrixWorld();
    this.frustum.setFromProjectionMatrix(
      this.clip.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse),
    );
    let main = 0,
      reflection = 0,
      count = 0,
      run = -1;
    const planes = this.frustum.planes;
    // HarborPass mirrors the unrolled camera at y=0. Testing a mirrored sphere
    // against the original planes also covers boats visible only in the water.
    for (let i = 0; i < poses.length; i += 16) {
      const x = poses[i + 12]!,
        y = poses[i + 13]! + 0.575,
        z = poses[i + 14]!;
      let above = true,
        below = true;
      for (let p = 0; p < 6; p++) {
        const plane = planes[p]!,
          n = plane.normal;
        const d = n.x * x + n.z * z + plane.constant + 1.5,
          dy = n.y * y;
        if (d + dy < 0) above = false;
        if (d - dy < 0) below = false;
        if (!above && !below) break;
      }
      if (above) main++;
      if (below) reflection++;
      if (above || below) {
        if (run < 0) run = i;
        hull.setColorAt(count++, this.colors[(i >> 4) & 3]!);
      } else if (run >= 0) {
        matrices.array.set(poses.subarray(run, i), count * 16 - (i - run));
        run = -1;
      }
    }
    if (run >= 0) matrices.array.set(poses.subarray(run), count * 16 - (poses.length - run));
    hull.count = lamps.count = this.submitted = count;
    this.reflected = reflection;
    hull.visible = lamps.visible = count > 0;
    if (count) {
      matrices.needsUpdate = true;
      colors.needsUpdate = true;
    }
    return main;
  }

  dispose() {
    for (const batch of [this.hull, this.lamps]) {
      batch.removeFromParent();
      batch.geometry.dispose();
      if (!Array.isArray(batch.material)) batch.material.dispose();
      batch.dispose();
    }
  }
}
