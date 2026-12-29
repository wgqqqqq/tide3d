import {
  BoxGeometry,
  Color,
  ConeGeometry,
  Float32BufferAttribute,
  InstancedMesh,
  Matrix4,
  Mesh,
  MeshBasicMaterial,
  MeshStandardMaterial,
  PlaneGeometry,
} from '@tide3d/three';

function random(seed) {
  return () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296;
}
function number(n, max) {
  if (!Number.isInteger(n) || n < 1 || n > max)
    throw RangeError('Expected an integer from 1 to ' + max);
}
function vector(v, size) {
  return Array.isArray(v) && v.length === size && v.every(Number.isFinite);
}
function dimensions(center, size, n, height = 1) {
  if (
    !vector(center, 3) ||
    !vector(size, n) ||
    size.some((x) => x <= 0) ||
    !Number.isFinite(height) ||
    height <= 0
  )
    throw RangeError('Expected a finite center and positive dimensions');
}
const lerp = (a, b, t) => a + (b - a) * t;
const dark = (color) => new MeshStandardMaterial({ color, roughness: 0.91 });
const matrix = (x, y, z, w, h, d) => new Matrix4().makeScale(w, h, d).setPosition(x, y, z);
const wrap = (v) => v - Math.floor(v);

export class ProceduralWorld {
  #root;
  #seed;
  #owned = [];
  #patches = new WeakMap();
  constructor(root, { seed = 1 } = {}) {
    if (!root?.isObject3D) throw TypeError('Expected an Object3D root');
    if (!Number.isInteger(seed) || seed < 0 || seed > 0xffffffff)
      throw RangeError('Expected an unsigned 32-bit seed');
    this.#root = root;
    this.#seed = seed;
  }
  #live() {
    if (!this.#root) throw Error('ProceduralWorld has been disposed');
  }
  #add(mesh) {
    this.#owned.push(mesh);
    this.#root.add(mesh);
    return mesh;
  }
  #batch(shape, material, transforms) {
    const mesh = new InstancedMesh(shape, material, transforms.length);
    for (let i = 0; i < transforms.length; i++) mesh.setMatrixAt(i, transforms[i]);
    this.#add(mesh);
  }

  terrain({
    center = [0, 0, 0],
    size = [32, 32],
    height = 4,
    segments = 32,
    island = false,
    colors = [0x4c7352, 0x9bbb6a],
  } = {}) {
    this.#live();
    dimensions(center, size, 2, height);
    number(segments, 256);
    if (segments < 2) throw RangeError('Terrain needs at least 2 segments');
    const [cx, cy, cz] = center,
      [w, d] = size,
      n = segments;
    // Domain separation keeps vegetation density independent from terrain and weather.
    const seed =
      this.#seed ^
      Math.imul(Math.round(cx * 100), 73856093) ^
      Math.imul(Math.round(cz * 100), 19349663);
    const rng = random(seed);
    const waves = Array.from({ length: 5 }, (_, i) => [
      rng() * 6.28,
      rng() * 6.28,
      4 * 1.89 ** i,
      0.24 * 0.57 ** i,
    ]);
    const geo = new PlaneGeometry(w, d, n, n).rotateX(-Math.PI / 2);
    const p = geo.attributes.position,
      rgb = [],
      low = new Color(colors[0]),
      high = new Color(colors[1]);
    for (let i = 0; i < p.count; i++) {
      const x = (i % (n + 1)) / n - 0.5,
        z = Math.floor(i / (n + 1)) / n - 0.5;
      let h = 0.5;
      for (const [u, v, f, a] of waves) h += a * Math.cos(x * f + u) * Math.sin(z * f + v);
      h = Math.min(1, Math.max(0, h));
      if (island) h *= Math.max(0, 1 - 4 * (x * x + z * z));
      p.setXYZ(i, x * w, h * height, z * d);
      const color = low
        .clone()
        .lerp(high, h)
        .multiplyScalar(0.9 + 0.2 * rng());
      rgb.push(color.r, color.g, color.b);
    }
    geo.computeVertexNormals();
    geo.setAttribute('color', new Float32BufferAttribute(rgb, 3));
    const mesh = this.#add(
      new Mesh(geo, new MeshStandardMaterial({ vertexColors: true, roughness: 0.98 })),
    );
    mesh.position.set(cx, cy, cz);
    mesh.receiveShadow = true;
    const patch = {
      mesh,
      heightAt(x, z) {
        const u = (0.5 + (x - cx) / w) * n,
          v = (0.5 + (z - cz) / d) * n;
        if (!(u >= 0 && v >= 0 && u <= n && v <= n)) throw RangeError('Outside terrain patch');
        const ix = Math.min(n - 1, Math.floor(u)),
          iz = Math.min(n - 1, Math.floor(v));
        const i = iz * (n + 1) + ix,
          a = u - ix,
          b = v - iz;
        // PlaneGeometry splits each cell along its +X to +Z diagonal.
        const x1 = p.getY(i + 1),
          z1 = p.getY(i + n + 1);
        if (a + b <= 1) return cy + (1 - a - b) * p.getY(i) + a * x1 + b * z1;
        return cy + (a + b - 1) * p.getY(i + n + 2) + (1 - b) * x1 + (1 - a) * z1;
      },
    };
    this.#patches.set(patch, { cx, cz, w, d, seed });
    return patch;
  }
  #patch(terrain) {
    this.#live();
    const patch = this.#patches.get(terrain);
    if (!patch) throw TypeError('Expected terrain from this ProceduralWorld');
    return patch;
  }
  grove(
    terrain,
    { count = 80, height = 2, style = 'pine', color = 0x285744, minimumY = -Infinity } = {},
  ) {
    const { cx, cz, w, d, seed } = this.#patch(terrain);
    number(count, 16384);
    if (
      !Number.isFinite(height) ||
      height <= 0 ||
      (!Number.isFinite(minimumY) && minimumY !== -Infinity) ||
      !['pine', 'cactus'].includes(style)
    )
      throw RangeError('Invalid grove');
    const rng = random(seed ^ 0x810ae470);
    const trunks = [],
      leaves = [];
    let placed = 0;
    for (let i = 0; i < count; i++) {
      const x = cx + (rng() - 0.5) * w,
        z = cz + (rng() - 0.5) * d,
        h = height * (0.45 + 0.7 * rng()),
        y = terrain.heightAt(x, z);
      if (y < minimumY) continue;
      placed++;
      if (style === 'pine') {
        trunks.push(matrix(x, y + 0.2 * h, z, 0.09 * h, 0.55 * h, 0.09 * h));
        leaves.push(
          matrix(x, y + 0.48 * h, z, 0.52 * h, 0.6 * h, 0.52 * h),
          matrix(x, y + 0.76 * h, z, 0.32 * h, 0.56 * h, 0.32 * h),
        );
      } else {
        trunks.push(matrix(x, y + 0.45 * h, z, 0.14 * h, 1.1 * h, 0.14 * h));
        for (const side of [-1, 1]) {
          const base = y + h * lerp(0.24, 0.46, rng());
          trunks.push(
            matrix(x + side * 0.105 * h, base, z, 0.24 * h, 0.09 * h, 0.09 * h),
            matrix(x + side * 0.19 * h, base + 0.145 * h, z, 0.09 * h, 0.36 * h, 0.09 * h),
          );
        }
      }
    }
    if (trunks.length)
      this.#batch(new BoxGeometry(), dark(style === 'pine' ? 0x613d32 : color), trunks);
    if (leaves.length) this.#batch(new ConeGeometry(0.5, 1, 7), dark(color), leaves);
    return placed;
  }
  district(
    terrain,
    { rows = 3, columns = 5, height = 4, color = 0x53637c, light = 0xffc164 } = {},
  ) {
    const { cx, cz, w, d, seed } = this.#patch(terrain);
    number(rows, 64);
    number(columns, 64);
    if (!Number.isFinite(height) || height <= 0) throw RangeError('Invalid district height');
    const rng = random(seed ^ 0x43df66);
    const walls = [],
      roofs = [],
      lights = [];
    for (let row = 0; row < rows; row++)
      for (let col = 0; col < columns; col++) {
        const x = cx + ((col + 0.5) / columns - 0.5) * w,
          z = cz + ((row + 0.5) / rows - 0.5) * d;
        const y = terrain.heightAt(x, z),
          h = height * (0.24 + 0.76 * rng()),
          a = (w / columns) * (0.45 + 0.37 * rng()),
          b = (d / rows) * (0.48 + 0.3 * rng());
        walls.push(matrix(x, y + 0.35 * h, z, a, 1.3 * h, b));
        roofs.push(
          matrix(x, y + 1.01 * h, z, a * 1.06, 0.06 * h, b * 1.06),
          matrix(x, y + 1.06 * h, z, a * 0.58, 0.12 * h, b * 0.5),
        );
        for (let j = 0; j < 3; j++)
          lights.push(matrix(x, y + h * (0.45 + 0.21 * j), z, a * 1.01, 0.045 * h, b * 1.01));
      }
    this.#batch(new BoxGeometry(), dark(color), walls);
    this.#batch(new BoxGeometry(), dark(0x233047), roofs);
    this.#batch(
      new BoxGeometry(),
      new MeshBasicMaterial({ color: new Color(light).multiplyScalar(2) }),
      lights,
    );
    return walls.length;
  }
  weather({
    type = 'rain',
    count = 640,
    center = [0, 0, 0],
    size = [32, 12, 32],
    color = type === 'rain' ? 0x9fcaff : 0xffc980,
  } = {}) {
    this.#live();
    number(count, 8192);
    dimensions(center, size, 3);
    if (!['rain', 'dust'].includes(type)) throw RangeError('Invalid weather type');
    const [w, h, d] = size,
      rain = type === 'rain',
      rng = random(this.#seed ^ 0x6bc316e5);
    const mesh = this.#add(
      new InstancedMesh(
        new BoxGeometry(),
        new MeshBasicMaterial({
          color,
          transparent: true,
          depthWrite: false,
          opacity: rain ? 0.49 : 0.62,
        }),
        count,
      ),
    );
    mesh.frustumCulled = false;
    mesh.position.fromArray(center);
    mesh.visible = false;
    const phase = new Float32Array(count * 4),
      m = new Matrix4();
    for (let i = 0; i < count; i++) {
      const r = 0.6 + rng() * 0.9;
      if (rain) {
        m.makeScale(0.014 * r, 0.49 * r, 0.014 * r);
        m.elements[4] = -0.36 * m.elements[5];
      } else m.makeScale(0.19 * r, 0.035 * r, 0.03 * r);
      mesh.setMatrixAt(i, m);
      phase[i * 4] = rng();
      phase[i * 4 + 1] = rng();
      phase[i * 4 + 2] = rng();
      phase[i * 4 + 3] = 0.78 + 0.42 * rng();
    }
    return {
      mesh,
      update: (tick, active = true) => {
        this.#live();
        if (!Number.isSafeInteger(tick) || tick < 0)
          throw RangeError('Expected a nonnegative tick');
        mesh.visible = active;
        if (!active) return;
        const a = mesh.instanceMatrix.array;
        for (let i = 0; i < count; i++) {
          const u = phase[i * 4],
            v = phase[i * 4 + 1],
            t = (tick / 60) * phase[i * 4 + 3];
          const f = wrap(v + (t * 15) / h);
          a[16 * i + 12] = rain
            ? (u - 0.5) * w + 0.36 * (f - 0.5) * h
            : (wrap(u + (t * 11) / w) - 0.5) * w;
          a[16 * i + 13] = rain
            ? (1 - f) * h
            : h * (v * 0.83 + 0.1 + 0.06 * Math.sin(7 * t + u * 12));
          a[16 * i + 14] = (phase[4 * i + 2] - 0.5) * d;
        }
        mesh.instanceMatrix.needsUpdate = true;
      },
    };
  }
  dispose() {
    for (const m of this.#owned) {
      m.removeFromParent();
      m.geometry.dispose();
      m.material.dispose();
      if (m.isInstancedMesh) m.dispose();
    }
    this.#owned.length = 0;
    this.#root = null;
  }
}
