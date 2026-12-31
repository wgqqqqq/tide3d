// L3 P4 Coastal Nature & Environment Assets:
// Procedural Trees & Instanced Groves, Sculpted Coastal Boulders, and Animated Ocean.
import {
  Color,
  Group,
  InstancedBufferAttribute,
  InstancedMesh,
  Matrix4,
  Mesh,
  MeshPhysicalMaterial,
  MeshStandardMaterial,
  PlaneGeometry,
} from '@tide3d/three';
import { defaultForgeCache } from './cache.js';
import { Geometry } from './geometry.js';
import { Materials } from './materials.js';
import { clamp01, createRng, normalizeSeed, tileFbm2D } from './seed.js';

function trackDisposers() {
  const list = [];
  return {
    geo(g) {
      list.push(() => Geometry.release(g));
      return g;
    },
    mat(m) {
      list.push(() => Materials.release(m));
      return m;
    },
    custom(fn) {
      list.push(fn);
    },
    disposeAll() {
      for (let i = list.length - 1; i >= 0; i--) {
        try {
          list[i]();
        } catch {
          // Continue cleanup
        }
      }
      list.length = 0;
    },
  };
}

// Build a sculpted multi-tier procedural tree geometry pair (trunk + foliage canopy).
function buildTreeGeometries(style, height, cache) {
  const trunkH = style === 'pine' ? height * 0.42 : height * 0.52;
  const trunkR = height * (style === 'pine' ? 0.048 : 0.062);

  let trunkBuilder = Geometry.cylinder(trunkR * 0.62, trunkR * 1.18, trunkH, 8).translate(0, trunkH / 2, 0);
  if (style === 'broadleaf') {
    // 3 structural primary boughs branching outward into the crown
    for (let i = 0; i < 3; i++) {
      const ang = (i * Math.PI * 2) / 3 + 0.3;
      trunkBuilder = trunkBuilder.merge(
        Geometry.cylinder(trunkR * 0.34, trunkR * 0.56, height * 0.28, 6)
          .rotateZ(0.55)
          .rotateY(ang)
          .translate(Math.cos(ang) * height * 0.08, trunkH * 0.92, Math.sin(ang) * height * 0.08),
      );
    }
  }
  const trunkGeo = trunkBuilder.boxProjectUV(1.5).build({ cache });

  let foliageBuilder;
  if (style === 'pine') {
    // 4 stacked overlapping tapered evergreen bough whorls
    const tiers = [
      { y: height * 0.34, r: height * 0.32, h: height * 0.3 },
      { y: height * 0.52, r: height * 0.26, h: height * 0.28 },
      { y: height * 0.7, r: height * 0.19, h: height * 0.25 },
      { y: height * 0.87, r: height * 0.11, h: height * 0.24 },
    ];
    foliageBuilder = Geometry.cylinder(0.02, tiers[0].r, tiers[0].h, 9).translate(0, tiers[0].y, 0);
    for (let i = 1; i < tiers.length; i++) {
      const t = tiers[i];
      foliageBuilder = foliageBuilder.merge(
        Geometry.cylinder(0.02, t.r, t.h, 9).rotateY(i * 0.45).translate(0, t.y, 0),
      );
    }
  } else {
    // Sculpted layered broadleaf crown clusters (beveled polyhedral canopy lobes)
    const r = height * 0.3;
    const cy = height * 0.7;
    foliageBuilder = Geometry.box(r * 1.9, r * 1.45, r * 1.8)
      .bevel(r * 0.44)
      .translate(0, cy, 0)
      .merge(
        Geometry.box(r * 1.4, r * 1.1, r * 1.35)
          .bevel(r * 0.36)
          .rotateY(0.6)
          .translate(r * 0.55, cy - r * 0.18, r * 0.35),
      )
      .merge(
        Geometry.box(r * 1.35, r * 1.05, r * 1.4)
          .bevel(r * 0.34)
          .rotateY(-0.5)
          .translate(-r * 0.52, cy - r * 0.14, -r * 0.3),
      )
      .merge(
        Geometry.box(r * 1.2, r * 1.0, r * 1.2)
          .bevel(r * 0.34)
          .translate(0.08 * r, cy + r * 0.42, -0.1 * r),
      );
  }
  const foliageGeo = foliageBuilder.boxProjectUV(2.0).build({ cache });
  return { trunkGeo, foliageGeo };
}

export function createTree(options = {}) {
  const {
    style = 'pine', // 'pine' | 'broadleaf'
    height = 7.5,
    foliageColor = style === 'pine' ? '#244d38' : '#356639',
    barkColor = '#533b2b',
    wetness = 0.25,
    seed = 4101,
    cache = defaultForgeCache,
  } = options;

  const s = normalizeSeed(seed);
  const owned = trackDisposers();
  const root = new Group();
  root.name = `tree:${style}:${s}`;

  const { trunkGeo, foliageGeo } = buildTreeGeometries(style, height, cache);
  owned.geo(trunkGeo);
  owned.geo(foliageGeo);

  const barkMat = owned.mat(
    Materials.woodPlank({ color: barkColor, wear: 0.65, wetness, planks: 4, resolution: 128, seed: s, cache }),
  );
  const foliageMat = new MeshStandardMaterial({
    color: new Color(foliageColor),
    roughness: clamp01(0.84 - wetness * 0.25),
    metalness: 0.02,
  });
  owned.custom(() => foliageMat.dispose());

  const trunk = new Mesh(trunkGeo, barkMat);
  const canopy = new Mesh(foliageGeo, foliageMat);
  trunk.castShadow = trunk.receiveShadow = true;
  canopy.castShadow = canopy.receiveShadow = true;
  root.add(trunk, canopy);

  let disposed = false;
  return {
    root,
    kind: 'tree',
    style,
    height,
    get disposed() {
      return disposed;
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      root.removeFromParent();
      owned.disposeAll();
    },
  };
}

/**
 * Instanced procedural coastal grove (renders dozens/hundreds of trees in 2 draw calls!).
 */
export function createGrove(options = {}) {
  const {
    count = 36,
    style = 'pine',
    area = [60, 18],
    height = 7.2,
    foliageColor = style === 'pine' ? '#244d38' : '#356639',
    wetness = 0.25,
    seed = 4150,
    cache = defaultForgeCache,
  } = options;

  const s = normalizeSeed(seed);
  const rng = createRng(s);
  const owned = trackDisposers();
  const root = new Group();
  root.name = `grove:${style}:${count}`;

  const { trunkGeo, foliageGeo } = buildTreeGeometries(style, height, cache);
  owned.geo(trunkGeo);
  owned.geo(foliageGeo);

  const barkMat = owned.mat(
    Materials.woodPlank({ color: '#533b2b', wear: 0.65, wetness, planks: 4, resolution: 128, seed: s, cache }),
  );
  const foliageMat = new MeshStandardMaterial({
    color: 0xffffff,
    roughness: clamp01(0.84 - wetness * 0.25),
    metalness: 0.02,
  });
  owned.custom(() => foliageMat.dispose());

  const n = Math.max(1, Math.min(2000, Math.round(count)));
  const trunks = new InstancedMesh(trunkGeo, barkMat, n);
  const canopies = new InstancedMesh(foliageGeo, foliageMat, n);
  trunks.castShadow = trunks.receiveShadow = true;
  canopies.castShadow = canopies.receiveShadow = true;
  canopies.instanceColor = new InstancedBufferAttribute(new Float32Array(n * 3), 3);

  const baseColor = new Color(foliageColor);
  const c = new Color();
  const m = new Matrix4();
  const rot = new Matrix4();
  const scl = new Matrix4();

  for (let i = 0; i < n; i++) {
    const x = (rng() - 0.5) * area[0];
    const z = (rng() - 0.5) * area[1];
    const sc = 0.72 + rng() * 0.56;
    const yaw = rng() * Math.PI * 2;
    rot.makeRotationY(yaw);
    scl.makeScale(sc * (0.9 + rng() * 0.2), sc, sc * (0.9 + rng() * 0.2));
    m.multiplyMatrices(rot, scl).setPosition(x, 0, z);
    trunks.setMatrixAt(i, m);
    canopies.setMatrixAt(i, m);
    const shade = 0.8 + rng() * 0.36;
    c.copy(baseColor).multiplyScalar(shade);
    canopies.setColorAt(i, c);
  }
  trunks.instanceMatrix.needsUpdate = true;
  canopies.instanceMatrix.needsUpdate = true;
  canopies.instanceColor.needsUpdate = true;
  root.add(trunks, canopies);
  owned.custom(() => {
    trunks.dispose();
    canopies.dispose();
  });

  let disposed = false;
  return {
    root,
    kind: 'grove',
    count: n,
    get disposed() {
      return disposed;
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      root.removeFromParent();
      owned.disposeAll();
    },
  };
}

/**
 * Sculpted coastal boulder / shoreline rock built via bevelled polyhedron displacement + Rust `Materials.rock`.
 */
export function createRock(options = {}) {
  const {
    radius = 1.8,
    squashY = 0.65,
    moss = 0.25,
    wetness = 0.55,
    resolution = 128,
    seed = 4201,
    cache = defaultForgeCache,
  } = options;

  const s = normalizeSeed(seed);
  const owned = trackDisposers();
  const baseGeo = Geometry.box(radius * 2, radius * 2 * squashY, radius * 1.85)
    .bevel(radius * 0.45)
    .build();

  // Deterministic rock vertex displacement for organic coastal basalt silhouette
  const pos = baseGeo.attributes.position;
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i),
      y = pos.getY(i),
      z = pos.getZ(i);
    const u = (x / (radius * 2) + 0.5) & 1 ? 0.5 : (x / (radius * 2) + 0.5);
    const v = z / (radius * 2) + 0.5;
    const n = tileFbm2D(Math.abs(u) % 1, Math.abs(v) % 1, 3, 3, 2, s + 7);
    const scale = 0.8 + 0.36 * n;
    pos.setXYZ(i, x * scale, (y + radius * squashY * 0.6) * scale, z * scale);
  }
  pos.needsUpdate = true;
  baseGeo.computeVertexNormals();
  baseGeo.computeBoundingBox();
  baseGeo.computeBoundingSphere();
  owned.custom(() => baseGeo.dispose());

  const mat = owned.mat(
    Materials.rock({ color: '#565a5e', moss, wetness, resolution, seed: s, cache }),
  );
  const mesh = new Mesh(baseGeo, mat);
  mesh.name = `rock:${s}`;
  mesh.castShadow = mesh.receiveShadow = true;

  let disposed = false;
  return {
    root: mesh,
    kind: 'rock',
    get disposed() {
      return disposed;
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      mesh.removeFromParent();
      owned.disposeAll();
    },
  };
}

/**
 * Animated procedural coastal ocean surface with multi-wave swell displacement.
 */
export function createOcean(options = {}) {
  const {
    width = 600,
    depth = 320,
    segmentsX = 40,
    segmentsZ = 24,
    color = '#0b253a',
    waveHeight = 0.28,
    seed = 4301,
  } = options;

  const s = normalizeSeed(seed);
  const geo = new PlaneGeometry(width, depth, segmentsX, segmentsZ);
  geo.rotateX(-Math.PI / 2);
  const pos = geo.attributes.position;
  const baseXZ = new Float32Array(pos.count * 2);
  for (let i = 0; i < pos.count; i++) {
    baseXZ[i * 2] = pos.getX(i);
    baseXZ[i * 2 + 1] = pos.getZ(i);
  }

  const mat = new MeshPhysicalMaterial({
    color: new Color(color),
    roughness: 0.14,
    metalness: 0.18,
    clearcoat: 0.95,
    clearcoatRoughness: 0.08,
  });
  const mesh = new Mesh(geo, mat);
  mesh.name = `ocean:${s}`;
  mesh.receiveShadow = true;

  const update = (timeSeconds = 0) => {
    for (let i = 0; i < pos.count; i++) {
      const x = baseXZ[i * 2];
      const z = baseXZ[i * 2 + 1];
      const y =
        waveHeight *
        (0.55 * Math.sin(x * 0.065 + timeSeconds * 1.15) +
          0.3 * Math.cos(z * 0.095 - timeSeconds * 0.85) +
          0.15 * Math.sin((x + z) * 0.14 + timeSeconds * 1.65));
      pos.setY(i, y);
    }
    pos.needsUpdate = true;
    geo.computeVertexNormals();
  };
  update(0);

  let disposed = false;
  return {
    root: mesh,
    kind: 'ocean',
    update,
    get disposed() {
      return disposed;
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      mesh.removeFromParent();
      geo.dispose();
      mat.dispose();
    },
  };
}
